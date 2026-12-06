import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, copyFile, link, mkdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, resolve, sep, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import lockfile from 'proper-lockfile';
import { downloadBytes } from './download.ts';
import { workflowsDirectory } from './paths.ts';
import type { PreparationProgress, ReportPreparation } from './preparation-progress.ts';

const execFileAsync = promisify(execFile);
const gunzipAsync = promisify(gunzip);

export const pythonRelease = '20261201';
export const pythonVersion = '3.12.16';
export const pythonPackages = ['pillow==13.0.0', 'numpy==2.5.5'] as const;

export type PythonAsset = {
  target: string;
  binary: string;
  alias: string;
  bytes: number;
  digest: string;
  url: string;
};

function releaseUrl(target: string): string {
  const filename = `cpython-${pythonVersion}+${pythonRelease}-${target}-install_only_stripped.tar.gz`;
  return `https://github.com/astral-sh/python-build-standalone/releases/download/${pythonRelease}/${encodeURIComponent(filename)}`;
}

// Verified against astral-sh/python-build-standalone release 20261201 SHA256SUMS.
export const pythonReleases: Readonly<Record<string, PythonAsset>> = {
  'darwin-arm64': {
    target: 'aarch64-apple-darwin',
    binary: 'bin/python3',
    alias: 'bin/python',
    bytes: 25272624,
    digest: '36a3944fac60849b70a557f7b3ae6bbe71ffd8776a903b836e9517067de83f65',
    url: releaseUrl('aarch64-apple-darwin'),
  },
  'darwin-x64': {
    target: 'x86_64-apple-darwin',
    binary: 'bin/python3',
    alias: 'bin/python',
    bytes: 25006269,
    digest: '67787e702e1deee0e5b718668371b122ae3df669298890c47a5a1b03874b1607',
    url: releaseUrl('x86_64-apple-darwin'),
  },
  'win32-x64': {
    target: 'x86_64-pc-windows-msvc',
    binary: 'python.exe',
    alias: 'python3.exe',
    bytes: 22379892,
    digest: '952f83b16f7e8023bac5e1c48dba9e4c1b9a14d63341eb5433c05869093acb97',
    url: releaseUrl('x86_64-pc-windows-msvc'),
  },
  'linux-x64': {
    target: 'x86_64-unknown-linux-gnu',
    binary: 'bin/python3',
    alias: 'bin/python',
    bytes: 34760539,
    digest: '9c494efad4224aa6f6ed2e0083ff26abd2a743c6698451fd99758974b453a617',
    url: releaseUrl('x86_64-unknown-linux-gnu'),
  },
  'linux-arm64': {
    target: 'aarch64-unknown-linux-gnu',
    binary: 'bin/python3',
    alias: 'bin/python',
    bytes: 29468926,
    digest: '75e8448caee1ad84d8ed3b923e7f48046da746b5f944acc9ff0834b5d27d4f67',
    url: releaseUrl('aarch64-unknown-linux-gnu'),
  },
};

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const probeScript = 'import sys, PIL, numpy; assert sys.version_info >= (3, 12)';

export type PythonProbe = (executable: string, options: { signal?: AbortSignal; env: NodeJS.ProcessEnv }) => Promise<boolean>;
export type PythonCommandRunner = (executable: string, args: readonly string[], options: {
  signal?: AbortSignal;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}) => Promise<void>;

export type PythonInstallOptions = {
  signal?: AbortSignal;
  installedOnly?: boolean;
  preparing?: () => void;
  report?: ReportPreparation;
};

export type PythonInstallServices = {
  root?: string;
  platform?: string;
  asset?: PythonAsset;
  download?: typeof downloadBytes;
  probe?: PythonProbe;
  run?: PythonCommandRunner;
  packages?: readonly string[];
};

const defaultRoot = () => join(workflowsDirectory, 'data', 'python');
const currentPlatform = () => `${process.platform}-${process.arch}`;

function cleanPythonProcessEnv(baseEnv: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const isWin32 = platform === 'win32';
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (isWin32 ? /^python(home|path)$/i.test(key) : key === 'PYTHONHOME' || key === 'PYTHONPATH') continue;
    result[key] = value;
  }
  result.PYTHONUTF8 = '1';
  result.PYTHONIOENCODING = 'utf-8';
  result.PYTHONNOUSERSITE = '1';
  return result;
}

function pipInstallEnvironment(baseEnv: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env = cleanPythonProcessEnv(baseEnv, platform);
  const blocked = /^(VIRTUAL_ENV|PIP_REQUIRE_VIRTUALENV|PIP_TARGET|PIP_PREFIX|PIP_USER)$/i;
  for (const key of Object.keys(env)) {
    if (blocked.test(key)) delete env[key];
  }
  env.PIP_DISABLE_PIP_VERSION_CHECK = '1';
  env.PIP_NO_INPUT = '1';
  env.PIP_NO_CACHE_DIR = '1';
  return env;
}

export function managedPythonEnvironment(
  pythonExecutable: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const isWin32 = platform === 'win32';
  const result = cleanPythonProcessEnv(baseEnv, platform);
  const pathSep = isWin32 ? ';' : ':';
  const pythonDir = (isWin32 ? win32 : posix).dirname(pythonExecutable);
  const pathKeys = isWin32 ? Object.keys(result).filter(key => /^path$/i.test(key)) : ['PATH'];
  const inherited = pathKeys.flatMap(key => (result[key] ?? '').split(pathSep)).filter(Boolean);
  for (const key of pathKeys) delete result[key];
  const seen = new Set<string>([isWin32 ? pythonDir.toLowerCase() : pythonDir]);
  const merged = [pythonDir];
  for (const entry of inherited) {
    const normalized = isWin32 ? entry.toLowerCase() : entry;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    merged.push(entry);
  }
  result.PATH = merged.join(pathSep);
  return result;
}

export function managedPythonExecutable({
  root = defaultRoot(),
  platform = currentPlatform(),
  asset = pythonReleases[platform],
}: Pick<PythonInstallServices, 'root' | 'platform' | 'asset'> = {}): string {
  if (!asset) throw new Error(`当前平台 ${platform} 暂不支持托管 Python 3.12。`);
  return join(root, platform, asset.binary);
}

const defaultProbe: PythonProbe = async (executable, { signal, env }) => {
  try {
    await execFileAsync(executable, ['-c', probeScript], {
      env,
      signal,
      timeout: 10_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    return true;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    return false;
  }
};

const defaultRunner: PythonCommandRunner = async (executable, args, { signal, env, timeoutMs }) => {
  try {
    await execFileAsync(executable, [...args], {
      env,
      signal,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    const io = error as { stderr?: string; stdout?: string; message?: string };
    const detail = (io.stderr || io.stdout || io.message || String(error)).trim().slice(-2000);
    throw new Error(`Python 依赖安装失败：${detail}`, { cause: error });
  }
};

const probeMemo = new WeakMap<PythonProbe, Map<string, string>>();

function probeCacheFor(probe: PythonProbe): Map<string, string> {
  let cache = probeMemo.get(probe);
  if (!cache) {
    cache = new Map<string, string>();
    probeMemo.set(probe, cache);
  }
  return cache;
}

async function isReadyExecutable(
  executable: string,
  probe: PythonProbe,
  { signal, isWin32 }: { signal?: AbortSignal; isWin32: boolean },
): Promise<boolean> {
  const cache = probeCacheFor(probe);
  const info = await stat(executable).catch(() => undefined);
  if (!info?.isFile()) {
    cache.delete(executable);
    return false;
  }
  const accessible = await access(executable, isWin32 ? constants.F_OK : constants.X_OK).then(() => true, () => false);
  if (!accessible) {
    cache.delete(executable);
    return false;
  }
  const stamp = `${info.mtimeMs}:${info.size}`;
  if (cache.get(executable) === stamp) return true;
  const ok = await probe(executable, { signal, env: cleanPythonProcessEnv(process.env, isWin32 ? 'win32' : process.platform) });
  if (ok) cache.set(executable, stamp);
  else cache.delete(executable);
  return ok;
}

async function ensureCommandAliases(directory: string, asset: PythonAsset, isWin32: boolean): Promise<void> {
  const primary = join(directory, asset.binary);
  const alias = join(directory, asset.alias);
  if (!isWin32 && !await stat(primary).then(info => info.isFile(), () => false)) {
    const versioned = join(dirname(primary), 'python3.12');
    if (await stat(versioned).then(info => info.isFile(), () => false)) {
      await rm(primary, { force: true });
      await symlink('python3.12', primary);
    }
  }
  if (!await stat(primary).then(info => info.isFile(), () => false)) {
    throw new Error(`托管 Python 缺少可执行文件：${asset.binary}`);
  }
  if (!await stat(alias).then(info => info.isFile(), () => false)) {
    await rm(alias, { force: true });
    try {
      if (isWin32) await copyFile(primary, alias);
      else await symlink(basename(primary), alias);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

// ---- Pure-JS .tar.gz extraction (USTAR + PAX + GNU long names) ------------

function parseTarString(block: Uint8Array, start: number, length: number): string {
  let end = start;
  const limit = start + length;
  while (end < limit && block[end] !== 0) end++;
  return Buffer.from(block.subarray(start, end)).toString('utf8');
}

function parseTarNumber(block: Uint8Array, start: number, length: number): number {
  const slice = block.subarray(start, start + length);
  if ((slice[0]! & 0x80) !== 0) {
    const negative = (slice[0]! & 0x40) !== 0;
    let value = BigInt(negative ? slice[0]! - 256 : slice[0]! & 0x7f);
    for (let i = 1; i < slice.length; i++) value = (value << 8n) | BigInt(slice[i]!);
    return Number(value);
  }
  const text = parseTarString(block, start, length).trim();
  if (!text) return 0;
  const parsed = Number.parseInt(text, 8);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`无效的 tar 数值字段：${text}`);
  return parsed;
}

function verifyTarChecksum(block: Uint8Array): void {
  const expected = parseTarNumber(block, 148, 8);
  let unsignedSum = 0;
  let signedSum = 0;
  for (let i = 0; i < 512; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : block[i]!;
    unsignedSum += byte;
    signedSum += byte >= 128 ? byte - 256 : byte;
  }
  if (expected !== unsignedSum && expected !== signedSum) {
    throw new Error('tar 归档头校验和无效。');
  }
}

function parsePaxRecords(payload: Uint8Array): Record<string, string> {
  const records: Record<string, string> = {};
  const buffer = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(buffer.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isSafeInteger(length) || length <= space - offset + 1 || offset + length > buffer.length) {
      throw new Error('无效的 PAX 扩展头长度。');
    }
    const line = buffer.subarray(space + 1, offset + length - 1).toString('utf8');
    const equals = line.indexOf('=');
    if (equals > 0) records[line.slice(0, equals)] = line.slice(equals + 1);
    offset += length;
  }
  return records;
}

function normalizeArchivePath(raw: string, stripTopDirectory?: string): string | undefined {
  let normalized = raw.replaceAll('\\', '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/+$/, '');
  if (!normalized || normalized === '.') return undefined;
  if (stripTopDirectory) {
    if (normalized === stripTopDirectory) return undefined;
    if (normalized.startsWith(`${stripTopDirectory}/`)) normalized = normalized.slice(stripTopDirectory.length + 1);
  }
  if (!normalized || normalized === '.') return undefined;
  if (normalized.includes('\0') || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`tar 归档包含非法路径：${raw}`);
  }
  const parts = normalized.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error(`tar 归档包含越界路径：${raw}`);
  }
  return parts.join('/');
}

function resolveContained(rootResolved: string, relativePosixPath: string): string {
  const target = resolve(rootResolved, ...relativePosixPath.split('/'));
  if (target !== rootResolved && !target.startsWith(rootResolved + sep)) {
    throw new Error(`tar 归档路径越界：${relativePosixPath}`);
  }
  return target;
}

function validateSymlinkTarget(rootResolved: string, linkFile: string, linkTarget: string): void {
  if (!linkTarget || linkTarget.includes('\0') || linkTarget.startsWith('/') || /^[a-zA-Z]:/.test(linkTarget) || isAbsolute(linkTarget)) {
    throw new Error(`tar 归档包含非法符号链接目标：${linkTarget}`);
  }
  const resolved = resolve(dirname(linkFile), linkTarget);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + sep)) {
    throw new Error(`tar 归档符号链接目标越界：${linkTarget}`);
  }
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let i = 0; i < block.length; i++) if (block[i] !== 0) return false;
  return true;
}

export async function extractTarGz(
  archive: Uint8Array,
  destination: string,
  { stripTopDirectory = 'python', platform = process.platform }: { stripTopDirectory?: string; platform?: NodeJS.Platform } = {},
): Promise<void> {
  const tar = await gunzipAsync(archive);
  await mkdir(destination, { recursive: true });
  const rootResolved = resolve(destination);
  const isWin32 = platform === 'win32';
  const deferredHardlinks: Array<{ target: string; dest: string }> = [];
  const deferredWinSymlinks: Array<{ target: string; dest: string }> = [];
  let globalPax: Record<string, string> = {};
  let nextPax: Record<string, string> | undefined;
  let nextLongName: string | undefined;
  let nextLongLink: string | undefined;

  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (isZeroBlock(header)) break;
    verifyTarChecksum(header);

    const rawName = parseTarString(header, 0, 100);
    const mode = parseTarNumber(header, 100, 8);
    const rawSize = parseTarNumber(header, 124, 12);
    const typeByte = header[156]!;
    const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    const rawLinkName = parseTarString(header, 157, 100);
    const magic = parseTarString(header, 257, 6);
    const prefix = magic.startsWith('ustar') ? parseTarString(header, 345, 155) : '';

    const activePax = nextPax ? { ...globalPax, ...nextPax } : globalPax;
    const isMeta = typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L' || typeFlag === 'K';
    const size = !isMeta && activePax.size !== undefined ? Number(activePax.size) : rawSize;
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > tar.length) {
      throw new Error('tar 归档条目大小越界。');
    }
    const payload = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === 'x') {
      nextPax = { ...(nextPax ?? {}), ...parsePaxRecords(payload) };
      continue;
    }
    if (typeFlag === 'g') {
      globalPax = { ...globalPax, ...parsePaxRecords(payload) };
      continue;
    }
    if (typeFlag === 'L') {
      nextLongName = Buffer.from(payload).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeFlag === 'K') {
      nextLongLink = Buffer.from(payload).toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const combinedName = activePax.path ?? nextLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    const combinedLink = activePax.linkpath ?? nextLongLink ?? rawLinkName;
    nextPax = undefined;
    nextLongName = undefined;
    nextLongLink = undefined;

    const relPath = normalizeArchivePath(combinedName, stripTopDirectory);
    if (!relPath) continue;
    const dest = resolveContained(rootResolved, relPath);

    if (typeFlag === '5') {
      await mkdir(dest, { recursive: true });
    } else if (typeFlag === '0') {
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, payload);
      if (!isWin32 && process.platform !== 'win32') {
        const appliedMode = ((mode & 0o777) || 0o644) | 0o600;
        await chmod(dest, appliedMode);
      }
    } else if (typeFlag === '2') {
      validateSymlinkTarget(rootResolved, dest, combinedLink);
      await mkdir(dirname(dest), { recursive: true });
      if (isWin32) {
        deferredWinSymlinks.push({ target: resolve(dirname(dest), combinedLink), dest });
      } else {
        await rm(dest, { force: true });
        await symlink(combinedLink, dest);
      }
    } else if (typeFlag === '1') {
      const relTarget = normalizeArchivePath(combinedLink, stripTopDirectory);
      if (!relTarget) throw new Error(`tar 归档硬链接目标无效：${combinedLink}`);
      const target = resolveContained(rootResolved, relTarget);
      deferredHardlinks.push({ target, dest });
    }
  }

  for (const { target, dest } of deferredHardlinks) {
    await mkdir(dirname(dest), { recursive: true });
    await rm(dest, { force: true });
    try { await link(target, dest); }
    catch { await copyFile(target, dest); }
  }

  let remainingWinSymlinks = deferredWinSymlinks;
  for (let pass = 0; pass < 4 && remainingWinSymlinks.length > 0; pass++) {
    const next: typeof remainingWinSymlinks = [];
    let resolvedAny = false;
    for (const entry of remainingWinSymlinks) {
      const info = await stat(entry.target).catch(() => undefined);
      if (info?.isFile()) {
        await mkdir(dirname(entry.dest), { recursive: true });
        await copyFile(entry.target, entry.dest);
        resolvedAny = true;
      } else {
        next.push(entry);
      }
    }
    remainingWinSymlinks = next;
    if (!resolvedAny) break;
  }
}

async function renameWithRetry(from: string, to: string, signal?: AbortSignal): Promise<void> {
  const transient = new Set(['EPERM', 'EACCES', 'EBUSY']);
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !transient.has(code) || attempt >= 5) throw error;
      await delay(200 * attempt, undefined, { signal });
    }
  }
}

export async function installedManagedPython(services: PythonInstallServices = {}): Promise<string | undefined> {
  const platform = services.platform ?? currentPlatform();
  const asset = services.asset ?? pythonReleases[platform];
  if (!asset) return undefined;
  const root = services.root ?? defaultRoot();
  const executable = join(root, platform, asset.binary);
  const probe = services.probe ?? defaultProbe;
  const ready = await isReadyExecutable(executable, probe, { isWin32: platform.startsWith('win32') });
  return ready ? executable : undefined;
}

export async function ensurePython(
  { signal, installedOnly, preparing, report }: PythonInstallOptions = {},
  {
    root = defaultRoot(),
    platform = currentPlatform(),
    asset = pythonReleases[platform],
    download = downloadBytes,
    probe = defaultProbe,
    run = defaultRunner,
    packages = pythonPackages,
  }: PythonInstallServices = {}): Promise<string> {
  const emit = (state: PreparationProgress['state'], message: string, bytes?: PreparationProgress['bytes']) =>
    report?.({ tool: 'python', state, message, bytes });
  const isWin32 = platform.startsWith('win32');
  let unlock: (() => Promise<void>) | undefined, waiting = false, compromised: Error | undefined;
  const directory = join(root, platform), pending = directory + '.tmp';
  try {
    if (!asset) throw new Error(`当前平台 ${platform} 暂不支持自动准备 Python 3.12。`);
    const executable = join(directory, asset.binary);
    if (installedOnly) {
      if (await isReadyExecutable(executable, probe, { signal, isWin32 })) return executable;
      throw new Error('托管 Python 3.12 未安装或缺少 Pillow / numpy。');
    }
    const alias = join(directory, asset.alias);
    if (await stat(alias).then(info => info.isFile(), () => false) && await isReadyExecutable(executable, probe, { signal, isWin32 })) {
      return executable;
    }
    await mkdir(root, { recursive: true });
    while (!unlock) {
      signal?.throwIfAborted();
      try {
        unlock = await lockfile.lock(directory, {
          realpath: false,
          stale: 30_000,
          update: 5000,
          onCompromised(error) { compromised = error; },
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
        if (!waiting) { preparing?.(); emit('running', '等待其他任务准备 Python 3.12'); waiting = true; }
        await delay(250, undefined, { signal });
      }
    }
    await rm(pending, { recursive: true, force: true, maxRetries: 3 });
    if (await isReadyExecutable(executable, probe, { signal, isWin32 })) {
      await ensureCommandAliases(directory, asset, isWin32);
      if (waiting) emit('completed', `Python ${pythonVersion} 已准备`);
      return executable;
    }
    if (!waiting) preparing?.();
    const reportDownload = (received: number) => emit('running', `下载 Python ${pythonVersion}`, { received, total: asset.bytes });
    reportDownload(0);
    const timeout = AbortSignal.timeout(300_000);
    const archive = await download(asset.url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      maxBytes: asset.bytes,
      progress: ({ received }) => reportDownload(received),
    });
    if (sha256(archive) !== asset.digest) throw new Error('Python 下载文件的 SHA-256 与发布版本不符。');
    signal?.throwIfAborted();

    emit('running', `解压 Python ${pythonVersion}`);
    await extractTarGz(archive, pending, {
      stripTopDirectory: 'python',
      platform: isWin32 ? 'win32' : 'linux',
    });
    await ensureCommandAliases(pending, asset, isWin32);
    signal?.throwIfAborted();

    const pendingExecutable = join(pending, asset.binary);
    if (packages.length) {
      emit('running', '安装 Python 依赖（Pillow、numpy）');
      await run(
        pendingExecutable,
        ['-m', 'pip', 'install', '--no-input', '--disable-pip-version-check', '--only-binary=:all:', ...packages],
        { signal, env: pipInstallEnvironment(process.env, isWin32 ? 'win32' : process.platform), timeoutMs: 300_000 },
      );
    }
    signal?.throwIfAborted();

    emit('running', '校验 Python 3.12 运行环境');
    if (!await isReadyExecutable(pendingExecutable, probe, { signal, isWin32 })) {
      throw new Error('托管 Python 3.12 安装后未通过运行检查（需 Python >= 3.12、Pillow 和 numpy）。');
    }
    if (compromised) throw compromised;
    signal?.throwIfAborted();

    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    await renameWithRetry(pending, directory, signal);
    probeCacheFor(probe).delete(pendingExecutable);
    probeCacheFor(probe).delete(executable);
    if (!await isReadyExecutable(executable, probe, { signal, isWin32 })) {
      throw new Error('托管 Python 3.12 切换目录后未通过运行检查。');
    }
    emit('completed', `Python ${pythonVersion} 已准备`);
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
