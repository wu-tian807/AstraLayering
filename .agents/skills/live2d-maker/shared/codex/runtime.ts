import { createHash } from 'node:crypto';
import { createRequire, findPackageJSON } from 'node:module';
import { readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import { workflowsDirectory } from '../paths.ts';

const platforms: Record<string, string> = { 'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin', 'darwin-arm64': 'aarch64-apple-darwin', 'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc' };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const sdkPackage = '@openai/codex-sdk';
async function packageVersion(path: string): Promise<string> {
  return JSON.parse(await readFile(path, 'utf8')).version;
}

async function platformBinary(version: string): Promise<string> {
  const platform = `${process.platform}-${process.arch}`, triple = platforms[platform];
  if (!triple) throw new Error(`未支持的 SDK 平台：${platform}`);
  const sdkRequire = createRequire(import.meta.resolve(sdkPackage));
  const manifest = sdkRequire.resolve(`@openai/codex-${platform}/package.json`);
  const installed = await packageVersion(manifest);
  if (installed !== `${version}-${platform}`) {
    throw new Error(`Codex 平台包需要 ${version}-${platform}，已安装 ${installed}。请在 skill 目录运行 pnpm install --frozen-lockfile。`);
  }
  return join(dirname(manifest), 'vendor', triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
}

// The short path is stable across retries and unique to the installation and build.
const buildWorkspace = (root: string) => join(tmpdir(), 'al-' + sha256(Buffer.from(resolve(root))).slice(0, 10));

// Only retire this installation's old platform cache after checking the replacement.
// A busy builder (including an older per-fingerprint lock) gets another chance next run.
export async function retireCodexBuilds(directory: string, progress: (message: string) => void) {
  const releasePlatform = await lockfile.lock(directory, { stale: 30_000 }).catch(() => undefined);
  if (!releasePlatform) return;
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{20}$/.test(entry.name)) continue;
      const previous = join(directory, entry.name);
      const release = await lockfile.lock(previous, { realpath: false, stale: 30_000 }).catch(() => undefined);
      if (!release) continue;
      try {
        await rm(buildWorkspace(previous), { recursive: true, force: true, maxRetries: 3 });
        await rm(previous, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) { progress(`Codex 旧缓存暂未清理（${previous}）：${String(error)}`); }
      finally { await release(); }
    }
  } finally { await releasePlatform(); }
}

async function resolveOfficialCodex() {
  const manifest = JSON.parse(await readFile(join(workflowsDirectory, 'package.json'), 'utf8'));
  const version = manifest.dependencies?.[sdkPackage];
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
    throw new Error(`${sdkPackage} 必须在 package.json 中固定为具体版本。`);
  }
  const sdkManifest = findPackageJSON(sdkPackage, import.meta.url);
  const installed = sdkManifest ? await packageVersion(sdkManifest) : '未安装';
  if (installed !== version) {
    throw new Error(`Codex SDK 需要 ${version}，已安装版本：${installed}。请在 skill 目录运行 pnpm install --frozen-lockfile。`);
  }
  const binary = await platformBinary(version);
  const { stdout } = await promisify(execFile)(binary, ['--version'], { timeout: 15_000, maxBuffer: 65536 });
  if (stdout.trim() !== `codex-cli ${version}`) throw new Error(`Codex 需要 ${version}，实际为 ${stdout.trim()}`);
  return binary;
}

let checked: Promise<string> | undefined;
export async function ensureOfficialCodex(progress: (message: string) => void = console.warn): Promise<string> {
  return checked ??= resolveOfficialCodex().then(async binary => {
    const directory = join(workflowsDirectory, 'data', 'codex', `${process.platform}-${process.arch}`);
    await retireCodexBuilds(directory, progress).catch(error => progress(`Codex 旧缓存清理失败：${String(error)}`));
    return binary;
  }).catch(error => { checked = undefined; throw error; });
}
