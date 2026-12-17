import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import { workflowsDirectory } from './paths.ts';
import { downloadBytes } from './download.ts';
import { extractTarGz } from './python.ts';
import type { ReportPreparation } from './preparation-progress.ts';

import { gitReleases, release, tag, version } from './git-release.ts';
export { gitReleases };

export type GitInstallation = { executable: string; env: NodeJS.ProcessEnv };

// The Unix archives can report //libexec/git-core by default. Always resolve
// the whole distribution relative to its current location, even on a cache hit.
export function gitInstallation(directory: string, windows = process.platform === 'win32'): GitInstallation {
  const prefix = windows ? join(directory, 'ucrt64') : directory;
  const executable = join(directory, windows ? 'cmd/git.exe' : 'bin/git');
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(SystemRoot|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR)$/i.test(key)) env[key] = value;
  }
  const bin = join(prefix, 'bin');
  const path = windows ? [dirname(executable), bin, join(directory, 'usr/bin'), join(process.env.SystemRoot || 'C:\\Windows', 'System32')]
    : [bin, '/usr/bin', '/bin'];
  Object.assign(env, { PATH: path.join(delimiter), LANG: 'C', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
    GIT_EXEC_PATH: join(prefix, 'libexec/git-core'), GIT_TEMPLATE_DIR: join(prefix, 'share/git-core/templates'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null', GIT_ATTR_NOSYSTEM: '1',
    GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1' });
  return { executable, env };
}

const execute = promisify(execFile);
async function probe(directory: string, digest: string): Promise<GitInstallation> {
  const git = gitInstallation(directory);
  const metadata = JSON.parse(await readFile(join(directory, 'distribution.json'), 'utf8'));
  if (metadata.digest !== digest) throw new Error('Git 安装版本不匹配');
  await Promise.all([access(git.env.GIT_EXEC_PATH!), access(git.env.GIT_TEMPLATE_DIR!), access(join(directory, 'LICENSE.txt'))]);
  const { stdout } = await execute(git.executable, ['--version'], { env: git.env, windowsHide: true, timeout: 10000 });
  if (!['git version ' + version, 'git version ' + version + '.windows.1'].includes(stdout.trim())) throw new Error('Git 版本不匹配');
  return git;
}

type Options = { installedOnly?: boolean; signal?: AbortSignal; preparing?: () => void; report?: ReportPreparation };
type Services = { root?: string; download?: typeof downloadBytes };

export async function ensureGit({ signal, installedOnly, preparing, report }: Options = {},
  { root = join(workflowsDirectory, 'data', 'git'), download = downloadBytes }: Services = {}): Promise<GitInstallation> {
  const platform = process.platform + '-' + process.arch;
  const asset = gitReleases[platform];
  if (!asset) throw new Error('不支持当前 Git 平台：' + platform);
  const [flavor, digest] = asset;
  const directory = resolve(root, platform, tag);
  const installed = () => probe(directory, digest).catch(() => undefined);
  signal?.throwIfAborted();
  const cached = await installed();
  if (cached) return cached;
  if (installedOnly) throw new Error('Git 未准备好，无法读取历史版本');
  preparing?.();
  report?.({ tool: 'git', state: 'running', message: '准备 Git 运行环境' });
  const windows = process.platform === 'win32';
  const url = release + '/dugite-native-v' + version + '-43cd244-' + flavor + '.tar.gz';
  let unlock: (() => Promise<void>) | undefined, temporary: string | undefined, compromised: Error | undefined;
  try {
    await mkdir(dirname(directory), { recursive: true });
    while (!unlock) {
      signal?.throwIfAborted();
      try {
        unlock = await lockfile.lock(directory, { realpath: false, stale: 30000, update: 5000,
          onCompromised(error) { compromised = error; } });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
        await delay(250, undefined, { signal });
      }
    }
    const shared = await installed();
    if (shared) {
      report?.({ tool: 'git', state: 'completed', message: 'Git 已准备' });
      return shared;
    }
    async function fetchVerified(source: string, checksum: string, message: string) {
      const bytes = await download(source, { signal, idleTimeoutMs: 60000, maxBytes: 150 * 1024 * 1024,
        progress: bytes => report?.({ tool: 'git', state: 'running', message, bytes }) });
      if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw new Error('Git 下载文件 SHA-256 校验失败');
      return bytes;
    }
    const archive = await fetchVerified(url, digest, '下载 Git');
    temporary = await mkdtemp(directory + '.tmp-');
    report?.({ tool: 'git', state: 'running', message: '解压并检查 Git' });
    await extractTarGz(archive, temporary, { stripTopDirectory: '' });
    if (!windows) {
      const license = await fetchVerified('https://raw.githubusercontent.com/git/git/v' + version + '/COPYING',
        '5b2198d1645f767585e8a88ac0499b04472164c0d2da22e75ecf97ef443ab32e', '获取 Git 许可文件');
      await writeFile(join(temporary, 'LICENSE.txt'), license);
    }
    await writeFile(join(temporary, 'distribution.json'), JSON.stringify({ url, digest,
      build: 'https://github.com/desktop/dugite-native/tree/' + tag,
      source: windows ? 'https://github.com/git-for-windows/git/tree/v' + version + '.windows.1'
        : 'https://github.com/git/git/tree/v' + version }, null, 2) + '\n');
    await probe(temporary, digest);
    signal?.throwIfAborted();
    if (compromised) throw compromised;
    const old = directory + '.old-' + randomUUID();
    const moved = await rename(directory, old).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; });
    try { await rename(temporary, directory); }
    catch (error) { if (moved) await rename(old, directory); throw error; }
    if (moved) await rm(old, { recursive: true, force: true, maxRetries: 3 });
    const result = await probe(directory, digest);
    report?.({ tool: 'git', state: 'completed', message: 'Git 已准备' });
    return result;
  } catch (error) {
    if (!signal?.aborted) report?.({ tool: 'git', state: 'failed', message: (error as Error).message });
    throw error;
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
    await unlock?.();
  }
}
