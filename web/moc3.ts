import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { coreCandidates } from './cubism-core.ts';
import { knownCores } from './software-scan.ts';
import type { IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import { managedPythonExecutable, pythonReleases } from '../.agents/skills/live2d-maker/shared/python.ts';

const bridge = fileURLToPath(new URL('./moc3-core.py', import.meta.url));
// Dense keyform tables can be much larger than the meshes returned by Core.
const maxMocMiB = 256;
const maxReplyBytes = 64 * 1024 * 1024;

export async function readMoc(request: AsyncIterable<Uint8Array> & Pick<IncomingMessage, 'headers'>) {
  if (request.headers['content-type'] !== 'application/octet-stream') throw Error('需要 MOC3 二进制文件');
  const limit = maxMocMiB * 1024 * 1024;
  const declared = Number(request.headers['content-length']);
  if (declared > limit) throw Error(`对照文件超过 ${maxMocMiB} MiB`);
  const header = Buffer.alloc(4);
  const chunks: Uint8Array[] = [header];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.byteLength;
    if (size > limit) throw Error(`对照文件超过 ${maxMocMiB} MiB`);
    chunks.push(chunk);
  }
  if (Number.isFinite(declared) && size !== declared) throw Error('MOC3 数据不完整');
  header.writeUInt32LE(size);
  const packet = Buffer.concat(chunks, size + 4);
  if (size < 64 || packet.toString('latin1', 4, 8) !== 'MOC3') throw Error('无效的 MOC3 文件');
  return packet;
}

export type CoreBridgeOptions = {
  platform?: NodeJS.Platform;
  arch?: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
};

function isRegularFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function coreBridgeCommand(
  path: string,
  {
    platform = process.platform,
    arch = process.arch,
    root,
    env: baseEnv = process.env,
  }: CoreBridgeOptions = {},
) {
  const target = `${platform}-${arch}`;
  const managed = pythonReleases[target] && managedPythonExecutable({ root, platform: target });
  const python = managed && isRegularFile(managed) ? managed : platform === 'win32' ? 'python' : 'python3';
  const env = Object.fromEntries(Object.entries(baseEnv).filter(([key, value]) =>
    value !== undefined && /^(PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR)$/i.test(key)));
  return { python, args: ['-I', '-X', 'utf8', bridge, '--core', path], env };
}

async function probe(path: string) {
  const { python, args, env } = coreBridgeCommand(path);
  try {
    await promisify(execFile)(python, [...args, '--check'], { windowsHide: true, env, timeout: 4000 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('请安装 Python 3 或使用工作台托管的 Python');
    return false;
  }
  return true;
}

// Only probe a selected installation or a known location. A full scan never
// loads arbitrary libraries. Revalidate on replacement and on server restart.
export function createCoreLocator(check = probe, discover: () => AsyncIterable<string> = knownCores) {
  let verified: { path: string; stamp: string } | undefined;
  async function valid(path: string) {
    const file = await stat(path).catch(() => undefined);
    if (!file?.isFile() || !file.size) return false;
    const stamp = [file.dev, file.ino, file.size, file.ctimeMs, file.mtimeMs].join(':');
    if (verified?.path === path && verified.stamp === stamp) return true;
    if (!await check(path)) return false;
    verified = { path, stamp };
    return true;
  }
  async function selected(path: string) {
    if (!isAbsolute(path)) throw Error('Cubism Core 需要绝对路径');
    for await (const file of coreCandidates(path)) if (await valid(file)) return file;
    throw Error('未找到可加载且支持 csmHasMocConsistency 的 Cubism Core，请选择本机 VTube Studio、Cubism Editor 或 Native SDK 目录');
  }
  async function find(saved?: string) {
    if (saved && isAbsolute(saved)) {
      for await (const file of coreCandidates(saved)) if (await valid(file)) return file;
    }
    for await (const file of discover()) if (file !== saved && await valid(file)) return file;
  }
  return { selected, find };
}

class Core {
  private child: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (data: Buffer) => void; reject: (error: Error) => void };
  private timer?: NodeJS.Timeout;
  private remove: () => void;

  constructor(path: string, remove: () => void) {
    this.remove = remove;
    const { python, args, env } = coreBridgeCommand(path);
    const child = this.child = spawn(python, args, { windowsHide: true, env });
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
      if (expected > maxReplyBytes || (expected && size > expected)) return this.close(Error('Core 返回数据异常'));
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

  async open(request: IncomingMessage, locate: () => Promise<string | undefined>) {
    const bytes = await readMoc(request);
    const path = await locate();
    if (!path) throw Error('未找到可用的 Cubism Core，请重新点击「MOC3 对照」选择安装目录');
    if (this.cores.size >= 4) throw Error('请先关闭其他 MOC3 对照');
    const session = randomUUID();
    const core = new Core(path, () => this.cores.delete(session));
    this.cores.set(session, core);
    try {
      const data = await core.exchange(bytes);
      return { session, model: JSON.parse(data.toString('utf8')) };
    } catch (error) {
      core.close();
      throw error;
    }
  }

  frame(session: string, params: unknown, parts: unknown = {}) {
    const core = this.cores.get(session);
    if (!core) throw Error('MOC3 对照已结束，请重新打开文件夹');
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.values(params).some(value => !Number.isFinite(value))) throw Error('模型参数需要有限数值');
    if (!parts || typeof parts !== 'object' || Array.isArray(parts) ||
      Object.values(parts).some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw Error('部件透明度应在 0 到 1 之间');
    return core.exchange(JSON.stringify({ params, parts }) + '\n');
  }

  close(session: string) { this.cores.get(session)?.close(); }
  dispose() { for (const core of this.cores.values()) core.close(); }
}
