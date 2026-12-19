import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import { managedPythonExecutable, pythonReleases } from '../.agents/skills/live2d-maker/shared/python.ts';

const bridge = fileURLToPath(new URL('./moc3-core.py', import.meta.url));
const maxBytes = 64 * 1024 * 1024;

async function readMoc(request: IncomingMessage) {
  if (request.headers['content-type'] !== 'application/octet-stream') throw Error('需要 MOC3 二进制文件');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Error('对照文件超过 64 MiB');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (size < 64 || bytes.toString('latin1', 0, 4) !== 'MOC3') throw Error('无效的 MOC3 文件');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(size);
  return Buffer.concat([header, bytes]);
}

class Core {
  private child: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (data: Buffer) => void; reject: (error: Error) => void };
  private timer?: NodeJS.Timeout;
  private remove: () => void;

  constructor(remove: () => void) {
    this.remove = remove;
    const managed = pythonReleases[process.platform + '-' + process.arch] && managedPythonExecutable();
    const python = managed && existsSync(managed) ? managed : process.platform === 'win32' ? 'python' : 'python3';
    // The native process needs no account credentials or workbench configuration.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR|ProgramFiles\(x86\)|ASTRA_CUBISM_CORE)$/i.test(key)));
    const child = this.child = spawn(python, ['-I', '-X', 'utf8', bridge], { windowsHide: true, env });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-1200); });
    child.once('error', err => this.close(err));
    child.stdin.on('error', err => this.close(err));
    child.once('close', () => this.close(Error(stderr.trim() || 'Cubism Core 已退出')));
    let size = 0;
    const chunks: Buffer[] = [];
    let expected = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (!expected && size >= 4) {
        expected = (chunks[0].length >= 4 ? chunks[0] : Buffer.concat(chunks)).readUInt32LE() + 4;
      }
      if (expected > maxBytes || (expected && size > expected)) return this.close(Error('Core 返回数据异常'));
      if (!expected || size < expected) return;
      const result = Buffer.concat(chunks).subarray(4);
      chunks.length = size = expected = 0;
      clearTimeout(this.timer);
      this.pending?.resolve(result);
      this.pending = undefined;
      this.timer = setTimeout(() => this.close(), 15 * 60_000).unref();
    });
  }

  exchange(data: Buffer | string) {
    if (this.pending) throw Error('上一帧尚未完成');
    clearTimeout(this.timer);
    return new Promise<Buffer>((resolve, reject) => {
      this.pending = { resolve, reject };
      this.timer = setTimeout(() => this.close(Error('Core 响应超时')), 20_000).unref();
      this.child.stdin.write(data);
    });
  }

  close(reason = Error('已结束 MOC3 对照')) {
    clearTimeout(this.timer);
    this.pending?.reject(reason);
    this.pending = undefined;
    this.remove();
    if (this.child.exitCode === null && !this.child.killed) this.child.kill();
  }
}

export class Moc3Sessions {
  private cores = new Map<string, Core>();

  async open(request: IncomingMessage) {
    const bytes = await readMoc(request);
    if (this.cores.size >= 4) throw Error('请先关闭其他 MOC3 对照');
    const session = randomUUID();
    const core = new Core(() => this.cores.delete(session));
    this.cores.set(session, core);
    try {
      const data = await core.exchange(bytes);
      return { session, model: JSON.parse(data.toString('utf8')) };
    } catch (error) {
      core.close();
      throw error;
    }
  }

  frame(session: string, params: unknown) {
    const core = this.cores.get(session);
    if (!core) throw Error('MOC3 对照已结束，请重新打开文件夹');
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.values(params).some(value => !Number.isFinite(value))) throw Error('模型参数需要有限数值');
    return core.exchange(JSON.stringify(params) + '\n');
  }

  close(session: string) { this.cores.get(session)?.close(); }
  dispose() { for (const core of this.cores.values()) core.close(); }
}
