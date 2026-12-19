import { execFile, fork, type ChildProcess } from 'node:child_process';
import { access, constants, opendir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { coreApp, coreCandidates, coreFolder, coreLocations, coreName, steamInstalls } from './cubism-core.ts';

const execFileAsync = promisify(execFile);

// Discovery finds executable files; saving settings validates the chosen program.
export type Software = 'krita' | 'cubism-core';
export type ScanCandidate = { path: string; version?: string };
export type SoftwareScanState = {
  running: boolean;
  scanned: number;
  current: string;
  found: string[];
  candidates?: ScanCandidate[];
  startedAt?: string;
  finishedAt?: string;
  stopped?: boolean;
  error?: string;
};
export type ScanPlan = { known: string[]; roots: string[]; depth: number; native?: boolean };
export type ScanMessage =
  | { scanned: number; current: string }
  | { found: string; version?: string }
  | { error: string };
type PlanEnvironment = { platform?: NodeJS.Platform; home?: string; env?: NodeJS.ProcessEnv };

export type ScanProbes = {
  spotlight?: () => Promise<string[]>;
  windowsRegistry?: () => Promise<string[]>;
  linuxDesktop?: () => Promise<string[]>;
  probeVersion?: (software: Software, executablePath: string, platform: NodeJS.Platform) => Promise<string | undefined>;
};

export type ScanOptions = {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
  nativeProbes?: boolean;
  probes?: ScanProbes;
  concurrency?: number;
  versionConcurrency?: number;
};

const SKIPPED_POSIX_PATHS = new Set([
  '/proc', '/sys', '/dev', '/run', '/snap', '/System', '/private/var/vm',
  '/usr/share', '/usr/include', '/var/cache', '/var/log',
  '/private/var/cache', '/private/var/log', '/private/var/folders', '/private/tmp', '/cores',
]);
const SKIPPED_DIR_NAMES = new Set([
  '.git', 'node_modules', '$recycle.bin', 'system volume information',
  'programdata', 'system32', 'caches', 'cache', 'temp', 'tmp',
  '.cache', 'venv', '.venv', '.run', 'demos',
]);
const MACOS_BUNDLE_RE = /\.(app|framework|bundle|photoslibrary|xcodeproj|xcarchive|kext|plugin)$/i;
const MACOS_KRITA_APP_RE = /krita.*\.app$/i;
const INSTALL_DIR_RE = /krita|bin|app|program|tool|soft|portable|opt|usr|local|contents|macos/i;

export const softwareName = (software: Software, name: string, platform = process.platform) => software === 'cubism-core'
  ? coreName(name, platform) : platform === 'win32'
  ? name.toLowerCase() === software + '.exe'
  : name === software || /^krita.*\.appimage$/i.test(name);

export function defaultPlan(software: Software, { platform = process.platform, home = homedir(), env = process.env }: PlanEnvironment = {}): ScanPlan {
  const isWindows = platform === 'win32', path = isWindows ? win32 : posix;
  if (software === 'cubism-core') {
    const { steam, editors } = coreLocations(platform, home, env);
    const roots = isWindows ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(letter => letter + ':\\') : ['/'];
    return { known: [...steam.map(root => path.join(root, 'steamapps/common/VTube Studio')), ...editors], roots, depth: 14, native: true };
  }
  const searchPath = env.PATH ?? (isWindows ? Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] : '') ?? '';
  const known = [...searchPath.split(path.delimiter).filter(Boolean), path.join(home, 'Downloads'), path.join(home, 'Desktop')];
  if (isWindows) {
    const drive = env.SystemDrive ?? 'C:';
    const programs = env.ProgramFiles ?? path.join(drive + '\\', 'Program Files');
    const programs86 = env['ProgramFiles(x86)'] ?? path.join(drive + '\\', 'Program Files (x86)');
    const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const choco = env.ChocolateyInstall ?? path.join(env.ProgramData ?? path.join(drive + '\\', 'ProgramData'), 'chocolatey');
    known.push(
      path.join(programs, 'Krita (x64)', 'bin'),
      path.join(programs, 'Krita', 'bin'),
      path.join(programs86, 'Krita', 'bin'),
      path.join(local, 'Programs', 'Krita (x64)', 'bin'),
      path.join(local, 'Programs', 'Krita', 'bin'),
      path.join(local, 'Microsoft', 'WinGet', 'Links'),
      path.join(home, 'scoop', 'shims'),
      path.join(home, 'scoop', 'apps', 'krita', 'current', 'bin'),
      path.join(choco, 'bin'),
      path.join(programs86, 'Steam', 'steamapps', 'common', 'Krita', 'bin'),
      path.join(programs86, 'Steam', 'steamapps', 'common', 'Krita'),
    );
  } else {
    known.push('/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt', path.join(home, '.local', 'bin'), path.join(home, 'Applications'));
    if (platform === 'darwin') {
      known.push(
        '/Applications/krita.app/Contents/MacOS',
        path.join(home, 'Applications/krita.app/Contents/MacOS'),
        '/Applications',
      );
    } else {
      known.push(
        '/opt/krita/bin',
        '/snap/bin',
        '/var/lib/flatpak/exports/bin',
        path.join(home, '.local', 'share', 'flatpak', 'exports', 'bin'),
      );
    }
  }
  const roots = isWindows ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(letter => letter + ':\\') : ['/'];
  return { known: [...new Set(known)], roots, depth: 12, native: true };
}

export function parseInfoPlistVersion(xml: string): string | undefined {
  if (!xml || xml.startsWith('bplist00')) return undefined;
  for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) {
    const match = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`, 'i'));
    const value = match?.[1]?.trim();
    if (value) return value;
  }
  return undefined;
}

export function parseKritaVersionOutput(output: string): string | undefined {
  const direct = output.match(/\bkrita\s+v?(\d+\.\d+(?:\.\d+)*(?:[-+._][a-z0-9.]+)?)/i);
  if (direct?.[1]) return direct[1];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fallback = trimmed.match(/^v?(\d+\.\d+(?:\.\d+)*(?:[-+._][a-z0-9.]+)?)\b/i);
    if (fallback?.[1]) return fallback[1];
  }
  return undefined;
}

export function extractVersionFromPath(filePath: string): string | undefined {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean).reverse();
  for (const segment of segments) {
    const match = segment.match(/krita[-_\s]+v?(\d+\.\d+(?:\.\d+)*(?:[-._]?(?:beta|alpha|rc)\d*)?)/i);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export function parseSpotlightOutput(stdout: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !/\.app$/i.test(line)) continue;
    if (!seen.has(line)) {
      seen.add(line);
      results.push(line);
    }
  }
  return results;
}

function expandWindowsEnvVars(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => {
    const found = env[name] ?? Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
    return found ?? whole;
  });
}

function normalizeRegistryPath(raw: string, isExpand: boolean, env: NodeJS.ProcessEnv): string {
  let value = raw.trim();
  if (isExpand) value = expandWindowsEnvVars(value, env);
  if (value.startsWith('"')) {
    const closing = value.indexOf('"', 1);
    if (closing > 1) value = value.slice(1, closing);
  } else {
    const exeMatch = value.match(/^(.+?\.exe)(?:,\s*-?\d+|\s+.*)?$/i);
    if (exeMatch?.[1]) value = exeMatch[1];
  }
  return value.replace(/^"+|"+$/g, '').replace(/,\s*-?\d+$/, '').trim();
}

export function parseWindowsRegistryOutput(output: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(trimmed);
    }
  };
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*(\([^)\r\n]+\)|InstallLocation|DisplayIcon|UninstallString|Path)\s+(REG_EXPAND_SZ|REG_SZ)\s+(.+)$/i);
    if (!match) continue;
    const field = match[1]!.toLowerCase();
    const isExpand = match[2]!.toUpperCase() === 'REG_EXPAND_SZ';
    const value = normalizeRegistryPath(match[3]!, isExpand, env);
    if (!value) continue;
    if (/krita\.exe$/i.test(value)) {
      add(value);
    } else if (/\.(exe|ico)$/i.test(value)) {
      const dir = win32.dirname(value);
      if (dir && dir !== '.' && dir !== value) {
        add(win32.join(dir, 'bin', 'krita.exe'));
        add(win32.join(dir, 'krita.exe'));
      }
    } else if (field === 'installlocation' || field === 'path' || field.startsWith('(')) {
      if (!/[\\/]bin$/i.test(value)) add(win32.join(value, 'bin', 'krita.exe'));
      add(win32.join(value, 'krita.exe'));
    }
  }
  return candidates;
}

function tokenizeDesktopExec(execLine: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;
  for (let i = 0; i < execLine.length; i++) {
    const ch = execLine[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

export function parseDesktopExec(content: string): string | undefined {
  let inDesktopEntry = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      inDesktopEntry = line === '[Desktop Entry]';
      continue;
    }
    if (!inDesktopEntry || !line.startsWith('Exec=')) continue;
    const rawExec = line.slice(5).trim();
    if (!rawExec) return undefined;
    const tokens = tokenizeDesktopExec(rawExec).filter(token => !/^%[a-zA-Z]$/.test(token));
    let index = 0;
    if (tokens[index] === 'env' || tokens[index] === '/usr/bin/env') {
      index++;
      while (index < tokens.length && (tokens[index]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!))) {
        index++;
      }
    }
    const command = tokens[index];
    if (!command) return undefined;
    const name = posix.basename(command);
    if (softwareName('krita', name, 'linux')) return command;
    return undefined;
  }
  return undefined;
}

async function queryMacSpotlight(): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      'mdfind',
      ['kMDItemCFBundleIdentifier == "org.krita" || (kMDItemContentType == "com.apple.application-bundle" && kMDItemFSName == "*krita*"c)'],
      { timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
    );
    return parseSpotlightOutput(stdout);
  } catch {
    return [];
  }
}

async function runRegQuery(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('reg', ['query', ...args], {
      timeout: 3000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return '';
  }
}

async function queryWindowsRegistry(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const appPathKeys = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\krita.exe',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\krita.exe',
  ];
  const uninstallHives = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const [appPathOutputs, searchOutputs] = await Promise.all([
    Promise.all(appPathKeys.map(key => runRegQuery([key]))),
    Promise.all(uninstallHives.map(hive => runRegQuery([hive, '/s', '/f', 'Krita']))),
  ]);
  const subkeys = new Set<string>();
  for (const output of searchOutputs) {
    for (const line of output.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^HKEY_/i.test(trimmed)) subkeys.add(trimmed);
      if (subkeys.size >= 24) break;
    }
  }
  const subkeyOutputs = await Promise.all([...subkeys].map(subkey => runRegQuery([subkey])));
  return parseWindowsRegistryOutput([...appPathOutputs, ...subkeyOutputs].join('\n'), env);
}

async function nativeCoreLocations(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, probes?: ScanProbes) {
  if (platform === 'darwin') {
    if (probes?.spotlight) return probes.spotlight();
    const query = 'kMDItemFSName == "VTubeStudio.app"c || kMDItemFSName == "Live2D*Cubism*.app"c';
    return execFileAsync('mdfind', [query], { timeout: 800 }).then(r => parseSpotlightOutput(r.stdout), () => []);
  }
  if (platform !== 'win32') return [];
  if (probes?.windowsRegistry) return probes.windowsRegistry();
  const hives = ['HKLM\\SOFTWARE', 'HKLM\\SOFTWARE\\WOW6432Node', 'HKCU\\SOFTWARE'];
  const paths = await Promise.all(hives.flatMap(hive => {
    const uninstall = hive + '\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
    return [runRegQuery([hive + '\\Valve\\Steam']),
      runRegQuery([uninstall + '\\Steam App 1325860', '/v', 'InstallLocation']),
      runRegQuery([uninstall, '/s', '/f', '*Cubism*', '/d', '/v', 'InstallLocation'])];
  }));
  const roots: string[] = [], installs: string[] = [];
  for (const [, field, type, raw] of paths.join('\n').matchAll(/^\s*(SteamPath|InstallPath|InstallLocation)\s+(REG_EXPAND_SZ|REG_SZ)\s+(.+)$/gim)) {
    const value = normalizeRegistryPath(raw, type.toUpperCase() === 'REG_EXPAND_SZ', env);
    if (win32.isAbsolute(value)) (/^InstallLocation$/i.test(field) ? installs : roots).push(value);
  }
  return [...await steamInstalls([...new Set(roots)], platform), ...installs];
}

// Shared by the compare button and the known-locations phase of explicit scans.
export async function* knownCores(plan = defaultPlan('cubism-core'), options: ScanOptions = {}) {
  const { platform = process.platform, home = homedir(), env = process.env } = options;
  const native = options.nativeProbes ?? plan.native;
  const { steam, editors } = coreLocations(platform, home, env);
  const seen = new Set<string>();
  async function* visit(directories: string[]) {
    for (const directory of directories) {
      if (seen.has(directory)) continue;
      seen.add(directory);
      yield* coreCandidates(directory, platform, editors.includes(directory));
    }
  }
  if (native) yield* visit(await steamInstalls(steam, platform));
  yield* visit(plan.known);
  if (native) yield* visit(await nativeCoreLocations(platform, env, options.probes).catch(() => []));
}

async function queryLinuxDesktop(home: string): Promise<string[]> {
  const dirs = [
    '/usr/share/applications',
    '/usr/local/share/applications',
    posix.join(home, '.local', 'share', 'applications'),
    '/var/lib/flatpak/exports/share/applications',
    posix.join(home, '.local', 'share', 'flatpak', 'exports', 'share', 'applications'),
  ];
  const found: string[] = [];
  const seen = new Set<string>();
  await Promise.all(dirs.map(async dir => {
    try {
      for await (const entry of await opendir(dir)) {
        if (entry.isDirectory() || !/krita.*\.desktop$/i.test(entry.name)) continue;
        try {
          const content = await readFile(join(dir, entry.name), 'utf8');
          const execPath = parseDesktopExec(content);
          if (!execPath) continue;
          const resolved = execPath.startsWith('~/') ? posix.join(home, execPath.slice(2)) : execPath;
          if (!resolved.startsWith('/')) continue;
          if (!seen.has(resolved)) {
            seen.add(resolved);
            found.push(resolved);
          }
        } catch { /* unreadable desktop file */ }
      }
    } catch { /* absent or unreadable directory */ }
  }));
  return found;
}

async function readBinaryPlistVersion(plistPath: string): Promise<string | undefined> {
  for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) {
    try {
      const { stdout } = await execFileAsync('plutil', ['-extract', key, 'raw', plistPath], {
        timeout: 1500,
        maxBuffer: 64 * 1024,
      });
      const value = stdout.trim();
      if (value) return value;
    } catch { /* try next key or fall through */ }
  }
  return undefined;
}

export type ProbeVersionOptions = {
  readBinaryPlist?: (plistPath: string) => Promise<string | undefined>;
  runVersionCommand?: (commandPath: string, platform: NodeJS.Platform) => Promise<string | undefined>;
};

async function runKritaVersionCommand(commandPath: string, platform: NodeJS.Platform): Promise<string | undefined> {
  try {
    const info = await stat(commandPath);
    if (!info.isFile() || info.size === 0) return undefined;
  } catch { return undefined; }

  try {
    const env = platform === 'linux'
      ? { ...process.env, QT_QPA_PLATFORM: 'offscreen', DISPLAY: '' }
      : process.env;
    const { stdout, stderr } = await execFileAsync(commandPath, ['--version'], {
      timeout: 3000,
      windowsHide: true,
      maxBuffer: 256 * 1024,
      env,
    });
    return parseKritaVersionOutput(`${stdout}\n${stderr}`);
  } catch {
    return undefined;
  }
}

export async function probeKritaVersion(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
  options: ProbeVersionOptions = {},
): Promise<string | undefined> {
  const normalized = executablePath.replace(/\\/g, '/');
  if (/\/Contents\/MacOS\/[^/]+$/i.test(normalized)) {
    const plistPath = join(dirname(dirname(executablePath)), 'Info.plist');
    try {
      const raw = await readFile(plistPath);
      if (raw.subarray(0, 8).toString('ascii') === 'bplist00') {
        if (platform === 'darwin') {
          const readBinary = options.readBinaryPlist ?? readBinaryPlistVersion;
          const binaryVersion = await readBinary(plistPath);
          if (binaryVersion) return binaryVersion;
        }
      } else {
        const plistVersion = parseInfoPlistVersion(raw.toString('utf8'));
        if (plistVersion) return plistVersion;
      }
    } catch { /* fall through */ }
  }

  const runVersion = options.runVersionCommand ?? runKritaVersionCommand;
  const commands: string[] = [];
  if (platform === 'win32' && /krita\.exe$/i.test(executablePath)) {
    commands.push(join(dirname(executablePath), 'krita.com'));
  }
  commands.push(executablePath);

  for (const command of commands) {
    const parsed = await runVersion(command, platform);
    if (parsed) return parsed;
  }

  return extractVersionFromPath(executablePath);
}

async function executable(filePath: string, isWin: boolean): Promise<string | undefined> {
  try {
    if (!(await stat(filePath)).isFile()) return;
    await access(filePath, isWin ? constants.F_OK : constants.X_OK);
    return await realpath(filePath);
  } catch { return; }
}

function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(resolve => queue.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

// Returns the final progress, which the caller sends last.
export async function scan(
  software: Software,
  plan: ScanPlan,
  send: (message: ScanMessage) => void,
  options: ScanOptions = {},
): Promise<ScanMessage> {
  const platform = options.platform ?? process.platform;
  const isWin = platform === 'win32';
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const useNativeProbes = options.nativeProbes ?? Boolean(plan.native);
  const concurrency = Math.max(1, options.concurrency ?? 10);
  const versionLimit = createLimiter(Math.max(1, options.versionConcurrency ?? 4));
  const versionProbe = options.probes?.probeVersion ?? (async (tool: Software, filePath: string, plat: NodeJS.Platform) =>
    tool === 'krita' ? probeKritaVersion(filePath, plat) : undefined);

  const seen = new Set<string>();
  const pendingReports = new Set<Promise<void>>();
  let scanned = 0, last = 0;

  const reportNow = async (filePath: string) => {
    const real = await executable(filePath, isWin || software === 'cubism-core');
    const key = isWin ? real?.toLowerCase() : real;
    if (!real || !key || seen.has(key)) return;
    seen.add(key);
    let version: string | undefined;
    try {
      version = (await versionLimit(() => versionProbe(software, real, platform)))
        ?? (software === 'krita' ? extractVersionFromPath(filePath) : undefined);
    } catch { version = software === 'krita' ? extractVersionFromPath(filePath) : undefined; }
    send(version ? { found: filePath, version } : { found: filePath });
  };

  const scheduleReport = (filePath: string) => {
    const task = reportNow(filePath).finally(() => pendingReports.delete(task));
    pendingReports.add(task);
    return task;
  };

  const progress = (current: string) => {
    if (Date.now() - last < 200) return;
    last = Date.now();
    send({ scanned, current });
  };

  // Phase 1a: Inspect known directories in order (keeps known-first ordering deterministic).
  const checkKnownDirectory = async (directory: string) => {
    await reportNow(join(directory, isWin ? software + '.exe' : software));
    try {
      for await (const entry of await opendir(directory)) {
        const child = join(directory, entry.name);
        if (platform === 'darwin' && software === 'krita' && (entry.isDirectory() || entry.isSymbolicLink()) && MACOS_KRITA_APP_RE.test(entry.name)) {
          await reportNow(join(child, 'Contents', 'MacOS', 'krita'));
        } else if (!entry.isDirectory() && softwareName(software, entry.name, platform)) {
          await reportNow(child);
        }
      }
    } catch { /* absent or unreadable */ }
  };

  if (software === 'cubism-core') {
    for await (const path of knownCores(plan, options)) await reportNow(path);
  } else {
    for (const directory of plan.known) await checkKnownDirectory(directory);
  }

  // Phase 1b: Instant OS-native lookups (< 200ms typical) for Krita.
  if (software === 'krita' && useNativeProbes) {
    const nativeTargets: Promise<void>[] = [];
    if (platform === 'darwin') {
      const spotlight = options.probes?.spotlight ?? queryMacSpotlight;
      nativeTargets.push((async () => {
        const apps = await spotlight().catch(() => []);
        for (const appPath of apps) await reportNow(join(appPath, 'Contents', 'MacOS', 'krita'));
      })());
    } else if (platform === 'win32') {
      const registry = options.probes?.windowsRegistry ?? (() => queryWindowsRegistry(env));
      nativeTargets.push((async () => {
        const paths = await registry().catch(() => []);
        for (const candidate of paths) await reportNow(candidate);
      })());
      // Probe dynamic Krita* subfolders under Program Files, Local Programs, Scoop, WinGet, and drive roots.
      const drive = env.SystemDrive ?? 'C:';
      const programs = env.ProgramFiles ?? win32.join(drive + '\\', 'Program Files');
      const programs86 = env['ProgramFiles(x86)'] ?? win32.join(drive + '\\', 'Program Files (x86)');
      const local = env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local');
      const dynamicContainers = [
        programs,
        programs86,
        win32.join(local, 'Programs'),
        ...plan.roots,
      ];
      nativeTargets.push(Promise.all(dynamicContainers.map(async dir => {
        try {
          for await (const entry of await opendir(dir)) {
            if (!entry.isDirectory() || !/krita/i.test(entry.name)) continue;
            const child = join(dir, entry.name);
            await reportNow(join(child, 'bin', 'krita.exe'));
            await reportNow(join(child, 'krita.exe'));
          }
        } catch { /* absent or unreadable */ }
      })).then(() => {}));
      nativeTargets.push((async () => {
        const scoopApps = win32.join(home, 'scoop', 'apps');
        try {
          for await (const entry of await opendir(scoopApps)) {
            if (!entry.isDirectory() || !/^krita/i.test(entry.name)) continue;
            const appDir = join(scoopApps, entry.name);
            await reportNow(join(appDir, 'current', 'bin', 'krita.exe'));
            try {
              for await (const versionDir of await opendir(appDir)) {
                if (versionDir.isDirectory()) await reportNow(join(appDir, versionDir.name, 'bin', 'krita.exe'));
              }
            } catch { /* unreadable */ }
          }
        } catch { /* absent */ }
      })());
      nativeTargets.push((async () => {
        const wingetPackages = win32.join(local, 'Microsoft', 'WinGet', 'Packages');
        try {
          for await (const entry of await opendir(wingetPackages)) {
            if (!entry.isDirectory() || !/krita/i.test(entry.name)) continue;
            const pkgDir = join(wingetPackages, entry.name);
            await reportNow(join(pkgDir, 'bin', 'krita.exe'));
            try {
              for await (const inner of await opendir(pkgDir)) {
                if (inner.isDirectory()) await reportNow(join(pkgDir, inner.name, 'bin', 'krita.exe'));
              }
            } catch { /* unreadable */ }
          }
        } catch { /* absent */ }
      })());
    } else if (platform === 'linux') {
      const desktop = options.probes?.linuxDesktop ?? (() => queryLinuxDesktop(home));
      nativeTargets.push((async () => {
        const paths = await desktop().catch(() => []);
        for (const candidate of paths) await reportNow(candidate);
      })());
      // Probe /opt/krita* and ~/Applications/krita* shallowly.
      nativeTargets.push(Promise.all(['/opt', posix.join(home, 'Applications')].map(async dir => {
        try {
          for await (const entry of await opendir(dir)) {
            if (!entry.isDirectory() || !/krita/i.test(entry.name)) continue;
            const child = join(dir, entry.name);
            await reportNow(join(child, 'bin', 'krita'));
            await reportNow(join(child, 'krita'));
          }
        } catch { /* absent */ }
      })).then(() => {}));
    }
    await Promise.all(nativeTargets);
  }

  // Phase 2: Fast pruned level-by-level concurrent BFS (never stops after first match).
  const explicitVolumes = plan.roots.some(root => root === '/Volumes' || root.startsWith('/Volumes/'));
  const visitedDirs = new Set<string>();
  const enqueue = (target: Array<{ path: string; depth: number }>, dirPath: string, depth: number) => {
    const key = isWin ? dirPath.toLowerCase() : dirPath;
    if (visitedDirs.has(key)) return;
    visitedDirs.add(key);
    target.push({ path: dirPath, depth });
  };

  let level: Array<{ path: string; depth: number }> = [];
  for (const root of plan.roots) enqueue(level, root, 0);

  const shouldSkipRoot = (dirPath: string) => {
    if (SKIPPED_POSIX_PATHS.has(dirPath)) return true;
    if (platform === 'darwin' && !explicitVolumes && dirPath === '/Volumes') return true;
    if (isWin && /^[a-z]:\\windows$/i.test(dirPath)) return true;
    return false;
  };

  const visitDirectory = async (dirPath: string, depth: number, next: Array<{ path: string; depth: number }>) => {
    if (shouldSkipRoot(dirPath)) return;
    let entries;
    try { entries = await opendir(dirPath); } catch { return; }
    progress(dirPath);
    try {
      for await (const entry of entries) {
        scanned++;
        const child = join(dirPath, entry.name);
        // Symlinked directories are not followed: they would revisit or loop.
        if (entry.isDirectory()) {
          const lower = entry.name.toLowerCase();
          if (platform === 'darwin' && MACOS_BUNDLE_RE.test(entry.name)) {
            if (software === 'cubism-core' && (coreApp.test(entry.name) || coreName(entry.name, platform))) {
              for await (const file of coreCandidates(child, platform)) scheduleReport(file);
            } else if (software === 'krita' && MACOS_KRITA_APP_RE.test(entry.name)) {
              scheduleReport(join(child, 'Contents', 'MacOS', 'krita'));
            }
            continue;
          }
          if (entry.name.startsWith('.') || SKIPPED_DIR_NAMES.has(lower)) continue;
          if (platform === 'darwin' && lower === 'library') continue;
          if (isWin && lower === 'windows' && depth === 0) continue;
          if (lower === 'appdata') {
            // Skip AppData (Roaming, LocalLow, Local caches), except AppData/Local/Programs.
            if (depth + 2 < plan.depth) enqueue(next, join(child, 'Local', 'Programs'), depth + 2);
            continue;
          }
          if (depth + 1 >= plan.depth) continue;
          if (depth >= 4 && !INSTALL_DIR_RE.test(entry.name)
            && !(software === 'cubism-core' && (coreFolder(entry.name) || /^(Steam|SteamLibrary|steamapps|common)$/i.test(entry.name)))) continue;
          enqueue(next, child, depth + 1);
        } else if (softwareName(software, entry.name, platform)) {
          scheduleReport(child);
        }
      }
    } catch { /* vanished or unreadable mid-listing */ }
  };

  while (level.length) {
    const next: typeof level = [];
    let cursor = 0;
    const workers = Math.min(concurrency, level.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (cursor < level.length) {
        const item = level[cursor++]!;
        await visitDirectory(item.path, item.depth, next);
      }
    }));
    level = next;
  }

  await Promise.all([...pendingReports]);
  return { scanned, current: '' };
}

export function createSoftwareScan(software: Software, plan: () => ScanPlan = () => defaultPlan(software)) {
  let state: SoftwareScanState = { running: false, scanned: 0, current: '', found: [], candidates: [] };
  let child: ChildProcess | undefined;
  return {
    state: () => state,
    start() {
      if (child) return state;
      state = { running: true, scanned: 0, current: '', found: [], candidates: [], startedAt: new Date().toISOString() };
      const process_ = fork(fileURLToPath(import.meta.url), [JSON.stringify({ software, plan: plan() })], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      child = process_;
      process_.on('message', (message: ScanMessage) => {
        if (child !== process_) return;
        if ('found' in message) {
          const candidate: ScanCandidate = message.version ? { path: message.found, version: message.version } : { path: message.found };
          state = {
            ...state,
            found: [...state.found, message.found],
            candidates: [...(state.candidates ?? []), candidate],
          };
        } else if ('error' in message) {
          state = { ...state, error: message.error };
        } else {
          state = { ...state, scanned: message.scanned, current: message.current };
        }
      });
      process_.once('error', error => { if (child === process_) state = { ...state, error: error.message }; });
      process_.once('close', (code, signal) => {
        if (child !== process_) return;
        child = undefined;
        state = {
          ...state,
          running: false,
          current: '',
          finishedAt: new Date().toISOString(),
          ...(code && !state.error ? { error: '扫描进程异常退出：' + code } : signal && !state.stopped ? { error: '扫描进程被终止：' + signal } : {}),
        };
      });
      return state;
    },
    stop() { if (child) { state = { ...state, stopped: true }; child.kill(); } return state; },
  };
}

if (import.meta.main && process.send) {
  const send = (message: ScanMessage) => process.send!(message);
  let final: ScanMessage;
  try { const { software, plan } = JSON.parse(process.argv[2]!); final = await scan(software, plan, send); }
  catch (error) { final = { error: (error as Error).message }; }
  // Disconnect only after the last message is flushed.
  process.send(final, () => process.disconnect());
}
