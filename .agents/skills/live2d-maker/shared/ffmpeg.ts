import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { delimiter, dirname, join, resolve, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import { downloadBytes } from './download.ts';
import { MissingDependencyError } from './missing-dependency.ts';
import { workflowsDirectory } from './paths.ts';
import type { PreparationProgress, ReportPreparation } from './preparation-progress.ts';

export type FFmpegInstallation = { executable: string; version: string };
export type FFmpegCheck = (path: string) => Promise<FFmpegInstallation>;

// Pinned static LGPL-2.1-or-later FFmpeg 9.0.2 builds (no --enable-gpl or --enable-nonfree).
// Corresponding upstream sources and LICENSES.txt are published on the same release tag.
const releaseTag = '9.0.2-3';
const releaseBaseUrl = `https://github.com/gunnaringe/ffmpeg-lgpl/releases/download/${releaseTag}`;
const licenseAsset = {
  file: 'LICENSES.txt',
  url: `${releaseBaseUrl}/LICENSES.txt`,
  bytes: 54890,
  digest: '534e84cf26a952ee8a31a0475440974452838df47e258b3fd4fe296b29d1d559',
};

export type FFmpegAsset = {
  file: string;
  binary: string;
  url: string;
  bytes: number;
  digest: string;
  license?: { file: string; url: string; bytes: number; digest: string };
};

export const ffmpegReleases: Readonly<Record<string, FFmpegAsset>> = {
  'darwin-arm64': {
    file: 'ffmpeg-darwin-arm64', binary: 'ffmpeg',
    url: `${releaseBaseUrl}/ffmpeg-darwin-arm64`, bytes: 21629296,
    digest: '51104cf67913e9fd125fbe78896c2dd0ba783a94d4ac1d82c1629d20fe612f60',
    license: licenseAsset,
  },
  'darwin-x64': {
    file: 'ffmpeg-darwin-amd64', binary: 'ffmpeg',
    url: `${releaseBaseUrl}/ffmpeg-darwin-amd64`, bytes: 25806864,
    digest: 'c52d9aa9b172d929e416f8c98d075435fab6b11e407625df7dc31abda10cf746',
    license: licenseAsset,
  },
  'win32-x64': {
    file: 'ffmpeg-windows-amd64.exe', binary: 'ffmpeg.exe',
    url: `${releaseBaseUrl}/ffmpeg-windows-amd64.exe`, bytes: 29406720,
    digest: '796043682e256ca0eba14de46120483b5710e87346371a8ad20db37b4b4e0060',
    license: licenseAsset,
  },
  'linux-x64': {
    file: 'ffmpeg-linux-amd64', binary: 'ffmpeg',
    url: `${releaseBaseUrl}/ffmpeg-linux-amd64`, bytes: 29637032,
    digest: '144d85a8b2a816419a4c679ad1d4d16d5e0878d4ee37545dd2fcc1991c3883d6',
    license: licenseAsset,
  },
  'linux-arm64': {
    file: 'ffmpeg-linux-arm64', binary: 'ffmpeg',
    url: `${releaseBaseUrl}/ffmpeg-linux-arm64`, bytes: 24255664,
    digest: '534d0e303a4784ad810daa21cce4aa459e423760d87b9a71c918ba7b858c05fe',
    license: licenseAsset,
  },
};

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export type FFmpegInstallOptions = {
  signal?: AbortSignal;
  installedOnly?: boolean;
  preparing?: () => void;
  report?: ReportPreparation;
};

export type FFmpegInstallServices = {
  root?: string;
  platform?: string;
  asset?: FFmpegAsset;
  download?: typeof downloadBytes;
  probe?: FFmpegCheck;
  replace?: typeof rename;
};

type ProbedEntry = { mtimeMs: number; size: number; digest?: string; installation: FFmpegInstallation };
const probedCache = new WeakMap<FFmpegCheck, Map<string, ProbedEntry>>();

function cacheFor(probe: FFmpegCheck): Map<string, ProbedEntry> {
  let map = probedCache.get(probe);
  if (!map) { map = new Map(); probedCache.set(probe, map); }
  return map;
}

// Probe the selected file without opening a video or starting a model.
export async function checkFFmpeg(requested: string, env: NodeJS.ProcessEnv = process.env): Promise<FFmpegInstallation> {
  if (!requested?.trim()) throw new Error('请指定 FFmpeg 可执行文件路径。');
  const executable = resolve(requested);
  try {
    if (!(await stat(executable)).isFile()) throw new Error('不是文件');
    await access(executable, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    const { stdout } = await promisify(execFile)(executable, ['-version'], {
      env, timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true,
    });
    const version = stdout.split(/\r?\n/)[0];
    if (!/^ffmpeg version\s+\S+/i.test(version)) throw new Error('版本检查未返回 FFmpeg 版本');
    return { executable, version };
  } catch (error) { throw new Error(`指定的 FFmpeg 不存在、不可执行或版本检查失败：${executable}`, { cause: error }); }
}

// A stale managed binary can pass -version while lacking the pinned release's options.
async function probeInstalledFFmpeg(directory: string, binary: string, probe: FFmpegCheck, asset?: FFmpegAsset): Promise<string | undefined> {
  const executable = resolve(join(directory, binary));
  const info = await stat(executable).catch(() => undefined);
  if (!info?.isFile() || (asset && info.size !== asset.bytes)) return;
  const cache = cacheFor(probe), cached = cache.get(executable);
  if (cached && cached.digest === asset?.digest && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.installation.executable;
  }
  if (asset) {
    const bytes = await readFile(executable).catch(() => undefined);
    if (!bytes || sha256(bytes) !== asset.digest) return;
  }
  const installation = await probe(executable).catch(() => undefined);
  if (!installation) { cache.delete(executable); return; }
  cache.set(executable, { mtimeMs: info.mtimeMs, size: info.size, digest: asset?.digest, installation });
  return installation.executable;
}

async function renameDirectory(from: string, to: string, replace: typeof rename = rename): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { await replace(from, to); return; }
    catch (error) {
      // Windows Defender / antivirus can briefly lock a freshly written binary right after probing.
      if (!['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') || attempt >= 5) throw error;
      await delay(200 * attempt);
    }
  }
}

export async function ensureFFmpeg({ signal, installedOnly, preparing, report }: FFmpegInstallOptions = {}, {
  root = join(workflowsDirectory, 'data', 'ffmpeg'),
  platform = `${process.platform}-${process.arch}`,
  asset = ffmpegReleases[platform],
  download = downloadBytes,
  probe = checkFFmpeg,
  replace = rename,
}: FFmpegInstallServices = {}): Promise<string> {
  const emit = (state: PreparationProgress['state'], message: string, bytes?: PreparationProgress['bytes']) =>
    report?.({ tool: 'ffmpeg', state, message, bytes });
  const binary = asset?.binary ?? (platform.startsWith('win32-') ? 'ffmpeg.exe' : 'ffmpeg');
  const directory = join(root, platform), pending = directory + '.tmp';
  let unlock: (() => Promise<void>) | undefined, waiting = false, compromised: Error | undefined;
  try {
    const existing = await probeInstalledFFmpeg(directory, binary, probe, asset);
    if (existing) return existing;
    if (installedOnly) throw new Error('FFmpeg 未安装或不可用。');
    if (!asset) throw new Error(`当前平台 ${platform} 暂不支持自动准备 FFmpeg。`);
    await mkdir(root, { recursive: true });
    while (!unlock) {
      signal?.throwIfAborted();
      try {
        unlock = await lockfile.lock(directory, {
          realpath: false, stale: 30_000, update: 5000,
          onCompromised(error) { compromised = error; },
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
        if (!waiting) { preparing?.(); emit('running', '等待其他任务准备 FFmpeg'); waiting = true; }
        await delay(250, undefined, { signal });
      }
    }
    await rm(pending, { recursive: true, force: true, maxRetries: 3 });
    const installed = await probeInstalledFFmpeg(directory, binary, probe, asset);
    if (installed) {
      if (waiting) emit('completed', 'FFmpeg 已准备');
      return installed;
    }
    if (!waiting) preparing?.();
    const fetchVerified = async (label: string, url: string, total: number, digest: string) => {
      const reportDownload = (received: number) => emit('running', `下载 ${label}`, { received, total });
      reportDownload(0);
      const timeout = AbortSignal.timeout(300_000);
      const payload = await download(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        maxBytes: total,
        progress: ({ received }) => reportDownload(received),
      });
      if (sha256(payload) !== digest) throw new Error(`${label} 下载文件的 SHA-256 与发布版本不符。`);
      return payload;
    };
    const executableBytes = await fetchVerified('FFmpeg', asset.url, asset.bytes, asset.digest);
    const licenseBytes = asset.license && await fetchVerified('FFmpeg 许可声明', asset.license.url, asset.license.bytes, asset.license.digest);
    signal?.throwIfAborted();
    emit('running', '校验 FFmpeg 可执行文件');
    await mkdir(pending, { recursive: true });
    const stagedExecutable = join(pending, asset.binary);
    await writeFile(stagedExecutable, executableBytes, { mode: 0o755 });
    if (asset.license && licenseBytes) await writeFile(join(pending, asset.license.file), licenseBytes, { mode: 0o644 });
    const staged = await probe(stagedExecutable);
    if (compromised) throw compromised;
    signal?.throwIfAborted();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    await renameDirectory(pending, directory, replace);
    const executable = resolve(join(directory, asset.binary));
    const info = await stat(executable).catch(() => undefined);
    if (info?.isFile()) {
      cacheFor(probe).set(executable, {
        mtimeMs: info.mtimeMs, size: info.size, digest: asset.digest,
        installation: { executable, version: staged.version },
      });
    }
    emit('completed', 'FFmpeg 已准备');
    return executable;
  } catch (error) {
    if (!signal?.aborted) emit('failed', (error as Error).message);
    throw error;
  } finally {
    if (unlock) {
      try { if (!compromised) await rm(pending, { recursive: true, force: true, maxRetries: 3 }); }
      finally { await unlock(); }
    }
  }
}

export function ffmpegCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const command = env.ASTRA_STUDIO_FFMPEG || (platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const paths = platform === 'win32' ? win32 : { join, isAbsolute: (value: string) => value.startsWith('/') };
  if (/[\\/]/.test(command) || paths.isAbsolute(command)) return [command];
  const path = Object.entries(env).find(([key]) => platform === 'win32' ? /^path$/i.test(key) : key === 'PATH')?.[1] ?? '';
  return path.split(platform === 'win32' ? ';' : delimiter).filter(Boolean).map(directory => paths.join(directory, command));
}

const hostPlatform = `${process.platform}-${process.arch}`;
const managedDirectory = join(workflowsDirectory, 'data', 'ffmpeg', hostPlatform);
const managedAsset = ffmpegReleases[hostPlatform];
export const managedFFmpegExecutable = join(managedDirectory, managedAsset?.binary ?? (process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));

// Tool calls only resolve installed binaries. The project copy takes precedence.
export async function installedManagedFFmpeg(): Promise<string | undefined> {
  return (managedAsset && await probeInstalledFFmpeg(managedDirectory, managedAsset.binary, checkFFmpeg, managedAsset)) || undefined;
}

export async function installedFFmpeg(env: NodeJS.ProcessEnv = process.env) {
  return (await installedManagedFFmpeg()) ?? ffmpegPath(env);
}

export async function ffmpegPath(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  for (const candidate of ffmpegCandidates(env)) {
    if (await stat(candidate).then(info => info.isFile(), () => false)) return (await checkFFmpeg(candidate, env)).executable;
  }
  throw new MissingDependencyError('找不到可用的 FFmpeg。',
    '请重新启动任务准备 FFmpeg，或检查 ASTRA_STUDIO_FFMPEG 和 PATH。');
}

// Only the nine-axis invocation receives this environment. Never modify the
// parent process or persist it in section outputs.
export function ffmpegEnvironment(executable: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const result = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const keys = process.platform === 'win32' ? Object.keys(result).filter(key => /^path$/i.test(key)) : ['PATH'];
  const inherited = keys.map(key => result[key]).find(value => value !== undefined) ?? '';
  for (const key of keys) delete result[key];
  const directory = dirname(executable);
  result.PATH = [directory, ...inherited.split(delimiter).filter(path => path && path !== directory)].join(delimiter);
  result.ASTRA_STUDIO_FFMPEG = executable;
  return result;
}
