import { execFile } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { LaunchOptions } from 'playwright';
import type { ReportPreparation } from './preparation-progress.ts';
import { workflowsDirectory } from './paths.ts';

const require = createRequire(import.meta.url);
const platform = `${process.platform}-${process.arch}`;
export const playwrightVersion: string = require('../package.json').dependencies.playwright;
export const chromiumBinary = (target = platform) =>
  target === 'win32-x64' ? 'chrome-headless-shell.exe' : target === 'linux-arm64' ? 'headless_shell' : 'chrome-headless-shell';
export const chromiumFiles = (target = platform) => [chromiumBinary(target), 'icudtl.dat'];
const chromiumRoot = join(workflowsDirectory, 'data', 'chromium');
export const previewArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
export const hardwarePreviewArgs = process.platform === 'darwin'
  ? ['--use-angle=metal', '--ignore-gpu-blocklist']
  : undefined;

async function installChromium(staging: string, signal?: AbortSignal) {
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
  await promisify(execFile)(process.execPath, [cli, 'install', '--only-shell', 'chromium'], {
    signal, windowsHide: true, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: staging },
  });
}

type Services = { root?: string; install?: typeof installChromium };
const directory = (root: string) => join(root, platform, playwrightVersion);
const complete = (path: string) => chromiumFiles().every(name => existsSync(join(path, name)));

// Full builds and cache misses in Portable use the same relocatable shell.
// Playwright's .links contains absolute build paths, so keep only the payload.
export async function ensureChromium({ root = chromiumRoot, install = installChromium }: Services = {}, signal?: AbortSignal) {
  const target = directory(root);
  const executable = join(target, chromiumBinary());
  if (complete(target)) return executable;
  const { default: lockfile } = await import('proper-lockfile');
  await mkdir(dirname(target), { recursive: true });
  let release;
  while (!release) {
    signal?.throwIfAborted();
    try {
      release = await lockfile.lock(target, { realpath: false, stale: 30_000 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ELOCKED') throw error;
      await delay(250, undefined, { signal });
    }
  }
  try {
    if (complete(target)) return executable;
    const staging = await mkdtemp(join(dirname(target), '.install-'));
    try {
      await install(staging, signal);
      signal?.throwIfAborted();
      const matches = globSync(`chromium_headless_shell-*/*/${chromiumBinary()}`, { cwd: staging });
      if (matches.length !== 1) throw new Error('Playwright 未提供唯一的 Chromium 无头浏览器');
      const payload = dirname(join(staging, matches[0]));
      if (!complete(payload)) throw new Error('Chromium 资源不完整');
      await rm(target, { recursive: true, force: true });
      await rename(payload, target);
      return executable;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  } finally {
    await release();
  }
}

// Linux Actions has seen the headless shell crash in libdbus before Playwright
// connects. Only the launch is repeatable. Never replay a page or test.
export async function launchChromium(options: LaunchOptions = {}, signal?: AbortSignal) {
  const { chromium } = await import('playwright');
  signal?.throwIfAborted();
  try {
    return await chromium.launch(options);
  } catch (error) {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'Linux' ||
        !(error instanceof Error) || !/Received signal 11\b/.test(error.message) ||
        !/#\d+ .*\blibdbus-1\.so\b/.test(error.message)) throw error;
    signal?.throwIfAborted();
    console.warn('::warning::Chromium crashed in libdbus during startup. Retrying launch once.');
    console.warn(error);
    return chromium.launch(options);
  }
}

export async function launchPreviewBrowser({ signal, args, bundledOnly = false }: {
  signal?: AbortSignal; args?: string[]; bundledOnly?: boolean;
} = {}, services: Services = {}) {
  signal?.throwIfAborted();
  const target = directory(services.root ?? chromiumRoot);
  if (complete(target)) return launchChromium({ args, executablePath: join(target, chromiumBinary()) }, signal);
  if (bundledOnly) throw new Error(`缺少随包 Chromium：${target}`);
  // The installed Playwright version resolves its matching shell, including
  // PLAYWRIGHT_BROWSERS_PATH. Tool calls must never install or repair anything.
  return launchChromium({ args }, signal);
}

export async function preparePreviewBrowser({ signal, preparing, report }: {
  signal?: AbortSignal; preparing?: () => void; report?: ReportPreparation;
} = {}, services: Services = {}) {
  const options = { signal, args: previewArgs };
  const browser = await launchPreviewBrowser(options, services).catch(async error => {
    // Only a cache miss can be repaired by downloading a browser.
    if (!(error instanceof Error && error.message.includes("Executable doesn't exist at"))) throw error;
    preparing?.();
    report?.({ tool: 'chromium', state: 'running', message: '下载 Chromium 到项目目录' });
    await ensureChromium(services, signal);
    return launchPreviewBrowser({ ...options, bundledOnly: true }, services);
  });
  await browser.close();
}
