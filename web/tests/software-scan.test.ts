import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  createSoftwareScan,
  defaultPlan,
  extractVersionFromPath,
  parseDesktopExec,
  parseInfoPlistVersion,
  parseKritaVersionOutput,
  parseSpotlightOutput,
  parseWindowsRegistryOutput,
  probeKritaVersion,
  scan,
  softwareName,
  type ScanCandidate,
  type ScanPlan,
  type Software,
} from '../software-scan.ts';

const execFileAsync = promisify(execFile);

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) { assert.ok(Date.now() < deadline, 'scan did not finish within five seconds'); await delay(20); }
}
const filename = (software: Software) => software + (process.platform === 'win32' ? '.exe' : '');
async function binary(directory: string, name: string, content = '') {
  await mkdir(directory, { recursive: true });
  const path = join(directory, name); await writeFile(path, content); await chmod(path, 0o755); return path;
}
async function macApp(directory: string, appName: string, version?: string) {
  const appDir = join(directory, appName);
  const exe = await binary(join(appDir, 'Contents', 'MacOS'), 'krita');
  if (version) {
    await writeFile(join(appDir, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>org.krita</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`);
  }
  return { appDir, exe };
}

test('software names and default locations cover Windows, macOS and Linux without mixing tools', () => {
  for (const software of ['krita', 'ffmpeg'] as const) {
    assert.equal(softwareName(software, software.toUpperCase() + '.EXE', 'win32'), true);
    assert.equal(softwareName(software, software, 'win32'), false);
    assert.equal(softwareName(software, software, 'linux'), true);
    assert.equal(softwareName(software, software + '.exe', 'darwin'), false);
    assert.equal(softwareName(software, filename(software === 'krita' ? 'ffmpeg' : 'krita')), false);
    assert.equal(softwareName(software, software + '-helper'), false);
  }
  assert.equal(softwareName('krita', 'krita-5.2.AppImage', 'linux'), true);
  const windows = defaultPlan('ffmpeg', { platform: 'win32', home: 'C:\\Users\\Artist', env: { Path: 'D:\\Tools;C:\\bin', SystemDrive: 'C:' } });
  assert.deepEqual(windows.known.slice(0, 2), ['D:\\Tools', 'C:\\bin']);
  for (const directory of ['C:\\ffmpeg\\bin', 'C:\\Users\\Artist\\scoop\\shims', 'C:\\Users\\Artist\\AppData\\Local\\Microsoft\\WinGet\\Links', 'C:\\ProgramData\\chocolatey\\bin']) assert.ok(windows.known.includes(directory));
  assert.ok(windows.roots.includes('D:\\')); assert.ok(!windows.known.some(path => path.includes('Krita')));
  const krita = defaultPlan('krita', { platform: 'win32', home: 'C:\\Users\\Artist', env: {} });
  assert.ok(krita.known.includes('C:\\Program Files\\Krita (x64)\\bin'));
  assert.ok(krita.known.includes('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Krita\\bin'));
  assert.ok(krita.known.includes('C:\\Users\\Artist\\scoop\\apps\\krita\\current\\bin'));
  assert.equal(krita.native, true);
  const mac = defaultPlan('ffmpeg', { platform: 'darwin', home: '/Users/artist', env: {} });
  assert.ok(mac.known.includes('/opt/homebrew/bin')); assert.ok(mac.known.includes('/usr/local/bin'));
  const macKrita = defaultPlan('krita', { platform: 'darwin', home: '/Users/artist', env: {} });
  assert.ok(macKrita.known.includes('/Applications/krita.app/Contents/MacOS'));
  assert.ok(macKrita.known.includes('/Applications'));
  const linux = defaultPlan('ffmpeg', { platform: 'linux', home: '/home/artist', env: { PATH: '/custom/bin:/usr/bin' } });
  assert.equal(linux.known[0], '/custom/bin'); assert.equal(linux.known.filter(path => path === '/usr/bin').length, 1);
  assert.ok(linux.known.includes('/home/artist/.local/bin')); assert.deepEqual(linux.roots, ['/']);
  const linuxKrita = defaultPlan('krita', { platform: 'linux', home: '/home/artist', env: {} });
  assert.ok(linuxKrita.known.includes('/var/lib/flatpak/exports/bin'));
  assert.ok(linuxKrita.known.includes('/home/artist/.local/share/flatpak/exports/bin'));
});

test('the shared walker keeps known-first results, software isolation, permissions and Krita AppImages', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-')));
  const outside = await mkdtemp(join(tmpdir(), 'software-scan-outside-'));
  try {
    const known = join(base, 'bin'), deep = join(base, 'a', 'b'), hidden = join(base, '.cache'), excluded = join(base, 'node_modules');
    const expected = new Map<Software, string[]>();
    for (const software of ['krita', 'ffmpeg'] as const) {
      expected.set(software, [await binary(known, filename(software)), await binary(deep, filename(software))]);
      await binary(hidden, filename(software)); await binary(excluded, filename(software));
      if (process.platform !== 'win32') { const blocked = await binary(join(base, 'a'), filename(software)); await chmod(blocked, 0o644); }
    }
    if (process.platform !== 'win32') {
      expected.get('krita')!.push(await binary(deep, 'krita-5.2.appimage'));
      await mkdir(join(base, 'alias')); await symlink(expected.get('ffmpeg')![0]!, join(base, 'alias', 'ffmpeg'));
      await symlink(base, join(deep, 'loop'), 'dir');
      await binary(outside, 'ffmpeg'); await symlink(outside, join(base, 'external'), 'dir');
    }
    for (const software of ['krita', 'ffmpeg'] as const) {
      const found: string[] = [];
      const final = await scan(software, { known: [known, known], roots: [base], depth: 5 }, message => { if ('found' in message) found.push(message.found); });
      assert.equal(found[0], expected.get(software)![0]); assert.deepEqual(new Set(found), new Set(expected.get(software))); assert.equal(found.length, expected.get(software)!.length);
      assert.ok('scanned' in final && final.scanned > 0 && final.current === '');
    }
  } finally { await rm(base, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('real scan children support repeated start, stop and restart with independent final states', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-child-')));
  const plan: ScanPlan = { known: [base], roots: [base], depth: 3 };
  const krita = createSoftwareScan('krita', () => plan), ffmpeg = createSoftwareScan('ffmpeg', () => plan);
  try {
    const kritaPath = await binary(base, filename('krita')), ffmpegPath = await binary(base, filename('ffmpeg'));
    const first = krita.start(); assert.equal(krita.start(), first);
    ffmpeg.start(); krita.stop(); await waitFor(() => !krita.state().running);
    assert.equal(krita.state().error, undefined); assert.ok(krita.state().finishedAt); assert.equal(krita.state().stopped, true);
    krita.start(); await waitFor(() => !krita.state().running && !ffmpeg.state().running);
    assert.deepEqual(krita.state().found, [kritaPath]); assert.deepEqual(ffmpeg.state().found, [ffmpegPath]);
    assert.deepEqual(krita.state().candidates, [{ path: kritaPath }]);
    assert.equal(krita.state().stopped, undefined); assert.equal(ffmpeg.state().stopped, undefined);
    assert.ok(krita.state().scanned > 0); assert.equal(krita.state().current, '');
    await rm(ffmpegPath); ffmpeg.start(); await waitFor(() => !ffmpeg.state().running);
    assert.deepEqual(ffmpeg.state().found, []); assert.deepEqual(krita.state().found, [kritaPath]);
    assert.equal(ffmpeg.state().error, undefined);
  } finally {
    krita.stop(); ffmpeg.stop(); await waitFor(() => !krita.state().running && !ffmpeg.state().running);
    await rm(base, { recursive: true, force: true });
  }
});

test('macOS discovery extracts Info.plist versions, collects multiple *krita*.app bundles via Spotlight and BFS, and skips non-Krita bundles and Library', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-mac-')));
  const spotlightRoot = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-spot-')));
  try {
    const apps = join(base, 'Applications');
    const v53 = await macApp(apps, 'krita.app', '5.3.4');
    const v52 = await macApp(apps, 'Krita 5.2.app', '5.2.9');
    const v51 = await macApp(spotlightRoot, 'krita-5.1.5.app', '5.1.5');
    // Unrelated .app and Library must be pruned and never descended into.
    await binary(join(apps, 'Blender.app', 'Contents', 'MacOS'), 'krita');
    await binary(join(apps, 'Tools.framework', 'Versions', 'A'), 'krita');
    await macApp(join(base, 'Library'), 'krita-hidden.app', '4.4.0');

    const candidates: ScanCandidate[] = [];
    await scan(
      'krita',
      { known: [apps], roots: [base], depth: 6, native: true },
      message => { if ('found' in message) candidates.push({ path: message.found, version: message.version }); },
      {
        platform: 'darwin',
        probes: {
          spotlight: async () => [v53.appDir, v51.appDir],
        },
      },
    );

    const byPath = new Map(candidates.map(item => [item.path, item.version]));
    assert.equal(candidates.length, 3);
    assert.equal(byPath.get(v53.exe), '5.3.4');
    assert.equal(byPath.get(v52.exe), '5.2.9');
    assert.equal(byPath.get(v51.exe), '5.1.5');
    assert.equal(parseInfoPlistVersion('<plist><dict><key>CFBundleVersion</key><string>5.0.2</string></dict></plist>'), '5.0.2');
    assert.deepEqual(parseSpotlightOutput('/Applications/krita.app\n/Applications/krita.app\n/tmp/not-an-app\n/Users/a/Krita 5.2.app\n'), [
      '/Applications/krita.app',
      '/Users/a/Krita 5.2.app',
    ]);
  } finally {
    await rm(base, { recursive: true, force: true });
    await rm(spotlightRoot, { recursive: true, force: true });
  }
});

test('Windows Registry parsing handles InstallLocation, DisplayIcon, App Paths and deduplicates case-insensitively', async () => {
  const sampleReg = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Krita_x64
    DisplayName    REG_SZ    Krita (x64) 5.2.9
    InstallLocation    REG_SZ    C:\\Program Files\\Krita (x64)
    DisplayIcon    REG_SZ    "C:\\Program Files\\Krita (x64)\\bin\\krita.exe",0
    UninstallString    REG_SZ    "C:\\Program Files\\Krita (x64)\\uninstall.exe"

HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KritaPortable
    InstallLocation    REG_EXPAND_SZ    %LOCALAPPDATA%\\Programs\\Krita 5.3
    DisplayIcon    REG_SZ    D:\\Portable\\Krita51\\bin\\krita.exe,0

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\krita.exe
    (Default)    REG_SZ    E:\\Apps\\Krita\\bin\\krita.exe
    Path    REG_SZ    E:\\Apps\\Krita\\bin
`;
  const parsed = parseWindowsRegistryOutput(sampleReg, { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' });
  const lowerSet = new Set(parsed.map(p => p.toLowerCase()));
  assert.ok(lowerSet.has('c:\\program files\\krita (x64)\\bin\\krita.exe'));
  assert.ok(lowerSet.has('c:\\users\\alice\\appdata\\local\\programs\\krita 5.3\\bin\\krita.exe'));
  assert.ok(lowerSet.has('d:\\portable\\krita51\\bin\\krita.exe'));
  assert.ok(lowerSet.has('e:\\apps\\krita\\bin\\krita.exe'));
  assert.equal(lowerSet.size, parsed.length, 'registry parser should deduplicate case-insensitively');

  // End-to-end Windows mode scan with mocked registry probe, AppData pruning, and case-insensitive dedup.
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-win-')));
  try {
    const regInstall = await binary(join(base, 'ProgramFiles', 'Krita 5.3', 'bin'), 'krita.exe');
    const localProgram = await binary(join(base, 'AppData', 'Local', 'Programs', 'Krita 5.2', 'bin'), 'krita.exe');
    const roaming = await binary(join(base, 'AppData', 'Roaming', 'Krita'), 'krita.exe');
    const aliasDir = join(base, 'Alias');
    await mkdir(aliasDir, { recursive: true });
    const aliasPath = join(aliasDir, 'KRITA.EXE');
    await symlink(regInstall, aliasPath);

    const found: ScanCandidate[] = [];
    await scan(
      'krita',
      { known: [], roots: [base], depth: 7, native: true },
      message => { if ('found' in message) found.push({ path: message.found, version: message.version }); },
      {
        platform: 'win32',
        home: base,
        env: {},
        probes: {
          windowsRegistry: async () => [regInstall, aliasPath],
          probeVersion: async (_software, p) => extractVersionFromPath(p),
        },
      },
    );

    const paths = found.map(item => item.path);
    assert.equal(found.length, 2, `expected 2 unique Windows installs, got: ${JSON.stringify(found)}`);
    assert.ok(paths.includes(regInstall));
    assert.ok(paths.includes(localProgram));
    assert.ok(!paths.includes(roaming), 'AppData/Roaming must be skipped');
    assert.equal(found.find(item => item.path === regInstall)?.version, '5.3');
    assert.equal(found.find(item => item.path === localProgram)?.version, '5.2');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('Linux .desktop Exec parsing, AppImage detection, and --version extraction collect all versions', async () => {
  assert.equal(parseDesktopExec('[Desktop Entry]\nName=Krita\nExec=/usr/bin/krita %U\n'), '/usr/bin/krita');
  assert.equal(parseDesktopExec('[Desktop Entry]\nExec="/opt/Krita 5.2.9/bin/krita" %F\n[Desktop Action New]\nExec=/ignore/me\n'), '/opt/Krita 5.2.9/bin/krita');
  assert.equal(parseDesktopExec('[Desktop Entry]\nExec=/opt/Krita\\ 5.3/bin/krita --nosplash %U\n'), '/opt/Krita 5.3/bin/krita');
  assert.equal(parseDesktopExec('[Desktop Entry]\nExec=env QT_SCALE_FACTOR=1 /home/u/Applications/krita-5.2.6-x86_64.AppImage %F\n'), '/home/u/Applications/krita-5.2.6-x86_64.AppImage');
  assert.equal(parseDesktopExec('[Desktop Entry]\nExec=flatpak run org.kde.krita %U\n'), undefined);
  assert.equal(parseKritaVersionOutput('Qt: Warning\nkrita 5.3.1\n'), '5.3.1');
  assert.equal(extractVersionFromPath('/home/u/Applications/krita-5.2.9-x86_64.AppImage'), '5.2.9');

  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-linux-')));
  const desktopTargetDir = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-desktop-')));
  try {
    const cliScript = process.platform === 'win32'
      ? await binary(join(base, 'opt', 'krita-5.3.1', 'bin'), 'krita')
      : await binary(join(base, 'opt', 'krita-5.3.1', 'bin'), 'krita', '#!/bin/sh\necho "krita 5.3.1"\n');
    const appImage = await binary(join(base, 'Applications'), 'krita-5.2.9-x86_64.AppImage');
    const fromDesktop = await binary(join(desktopTargetDir, 'krita-5.1.5', 'bin'), 'krita');

    const candidates: ScanCandidate[] = [];
    await scan(
      'krita',
      { known: [], roots: [base], depth: 6, native: true },
      message => { if ('found' in message) candidates.push({ path: message.found, version: message.version }); },
      {
        platform: 'linux',
        home: base,
        probes: {
          linuxDesktop: async () => [fromDesktop],
        },
      },
    );

    const byPath = new Map(candidates.map(item => [item.path, item.version]));
    assert.equal(candidates.length, 3);
    assert.equal(byPath.get(cliScript), '5.3.1');
    assert.equal(byPath.get(appImage), '5.2.9');
    assert.equal(byPath.get(fromDesktop), '5.1.5');
  } finally {
    await rm(base, { recursive: true, force: true });
    await rm(desktopTargetDir, { recursive: true, force: true });
  }
});

test('aggressive pruning skips noise directories and deep non-install trees while returning all valid versions', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-prune-')));
  try {
    // 3 valid versions across shallow & install-named deep paths (never stop after first!)
    const valid1 = await binary(join(base, 'v1'), 'krita');
    const valid2 = await binary(join(base, 'v2'), 'krita');
    const validDeepInstall = await binary(join(base, 'l1', 'l2', 'l3', 'l4', 'portable', 'bin'), 'krita');

    // Pruned locations that must never be reported
    await binary(join(base, '.git', 'hooks'), 'krita');
    await binary(join(base, 'node_modules', 'pkg'), 'krita');
    await binary(join(base, 'Library', 'Application Support'), 'krita');
    await binary(join(base, 'AppData', 'Roaming', 'vendor'), 'krita');
    await binary(join(base, 'Caches', 'krita'), 'krita');
    await binary(join(base, 'Temp', 'krita'), 'krita');
    await binary(join(base, 'venv', 'bin'), 'krita');
    await binary(join(base, 'demos', 'case'), 'krita');
    await binary(join(base, 'RandomApp.app', 'Contents', 'MacOS'), 'krita');
    // Deep unrelated folder at depth >= 4 must be pruned by name heuristic
    await binary(join(base, 'l1', 'l2', 'l3', 'l4', 'vacation_photos', 'album'), 'krita');

    const found: string[] = [];
    await scan(
      'krita',
      { known: [], roots: [base], depth: 10 },
      message => { if ('found' in message) found.push(message.found); },
      { platform: 'darwin', probes: { probeVersion: async () => undefined } },
    );

    assert.deepEqual(new Set(found), new Set([valid1, valid2, validDeepInstall]));
    assert.equal(found.length, 3);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('probeKritaVersion reads macOS binary Info.plist (bplist00) via plutil before spawning krita --version', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-bplist-')));
  try {
    const { appDir, exe } = await macApp(base, 'krita.app', '5.3.4');
    const plistPath = join(appDir, 'Contents', 'Info.plist');
    let spawned = false;

    if (process.platform === 'darwin') {
      await execFileAsync('plutil', ['-convert', 'binary1', plistPath]);
      assert.equal((await readFile(plistPath)).subarray(0, 8).toString('ascii'), 'bplist00');
      const version = await probeKritaVersion(exe, 'darwin', {
        runVersionCommand: async () => { spawned = true; return '9.9.9'; },
      });
      assert.equal(version, '5.3.4');
      assert.equal(spawned, false, 'bplist00 should be resolved via plutil without running krita --version');

      // Fallback to CFBundleVersion when CFBundleShortVersionString is absent.
      await writeFile(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleVersion</key><string>5.2.8</string></dict></plist>`);
      await execFileAsync('plutil', ['-convert', 'binary1', plistPath]);
      const fallbackVersion = await probeKritaVersion(exe, 'darwin', {
        runVersionCommand: async () => { spawned = true; return '9.9.9'; },
      });
      assert.equal(fallbackVersion, '5.2.8');
      assert.equal(spawned, false);
    } else {
      await writeFile(plistPath, Buffer.from('bplist00mockdata'));
      const seenPaths: string[] = [];
      const version = await probeKritaVersion(exe, 'darwin', {
        readBinaryPlist: async p => { seenPaths.push(p); return '5.3.4'; },
        runVersionCommand: async () => { spawned = true; return '9.9.9'; },
      });
      assert.deepEqual(seenPaths, [plistPath]);
      assert.equal(version, '5.3.4');
      assert.equal(spawned, false);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('Windows Registry parsing handles localized (Default) names and probeKritaVersion prefers sibling krita.com', async () => {
  const localizedReg = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\krita.exe
    (既定)    REG_SZ    D:\\JP\\Krita\\bin\\krita.exe
    (Standard)    REG_SZ    E:\\DE\\Krita
    (par défaut)    REG_SZ    F:\\FR\\Krita\\bin
    (默认)    REG_SZ    G:\\CN\\Krita\\bin\\krita.exe
`;
  const parsed = parseWindowsRegistryOutput(localizedReg);
  const lowerSet = new Set(parsed.map(p => p.toLowerCase()));
  assert.ok(lowerSet.has('d:\\jp\\krita\\bin\\krita.exe'));
  assert.ok(lowerSet.has('e:\\de\\krita\\bin\\krita.exe'));
  assert.ok(lowerSet.has('f:\\fr\\krita\\bin\\krita.exe'));
  assert.ok(lowerSet.has('g:\\cn\\krita\\bin\\krita.exe'));

  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-wincom-')));
  try {
    const binDir = join(base, 'Krita', 'bin');
    const exePath = await binary(binDir, 'krita.exe', process.platform === 'win32' ? '' : '#!/bin/sh\nexit 0\n');
    const comPath = await binary(binDir, 'krita.com', process.platform === 'win32' ? '' : '#!/bin/sh\necho "krita 5.3.2"\n');

    // Verify probe order [krita.com, krita.exe] and early return on krita.com match.
    const probed: string[] = [];
    const fromCom = await probeKritaVersion(exePath, 'win32', {
      runVersionCommand: async cmd => {
        probed.push(cmd);
        return cmd === comPath ? '5.3.2' : '5.0.0';
      },
    });
    assert.equal(fromCom, '5.3.2');
    assert.deepEqual(probed, [comPath]);

    // Verify fallback to krita.exe when krita.com produces no version.
    const fallbackProbed: string[] = [];
    const fromExe = await probeKritaVersion(exePath, 'win32', {
      runVersionCommand: async cmd => {
        fallbackProbed.push(cmd);
        return cmd === exePath ? '5.2.9' : undefined;
      },
    });
    assert.equal(fromExe, '5.2.9');
    assert.deepEqual(fallbackProbed, [comPath, exePath]);

    // On POSIX, also verify real sibling script execution prefers krita.com over silent krita.exe.
    if (process.platform !== 'win32') {
      assert.equal(await probeKritaVersion(exePath, 'win32'), '5.3.2');
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('symlinked Krita binaries probe version via resolved realpath (macOS Info.plist & Windows krita.com) with path fallback', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-symlink-')));
  try {
    // macOS Homebrew-style symlink: homebrew/bin/krita -> Applications/Krita.app/Contents/MacOS/krita
    const appsDir = join(base, 'Applications');
    const brewBin = join(base, 'homebrew', 'bin');
    const { exe: macTarget } = await macApp(appsDir, 'Krita.app', '5.3.4');
    const invokedMarker = join(base, 'krita-was-invoked');
    if (process.platform !== 'win32') {
      await writeFile(macTarget, `#!/bin/sh\necho invoked > "${invokedMarker}"\necho "krita 9.9.9"\n`);
      await chmod(macTarget, 0o755);
    }
    await mkdir(brewBin, { recursive: true });
    const brewLink = join(brewBin, 'krita');
    await symlink(macTarget, brewLink);

    const macFound: ScanCandidate[] = [];
    await scan(
      'krita',
      { known: [brewBin, appsDir], roots: [], depth: 2 },
      message => { if ('found' in message) macFound.push({ path: message.found, version: message.version }); },
      { platform: 'darwin' },
    );
    assert.deepEqual(macFound, [{ path: brewLink, version: '5.3.4' }]);
    await assert.rejects(readFile(invokedMarker), 'symlinked macOS .app binary must read Info.plist via realpath without spawning krita --version');

    // Windows WinGet-style symlink: Links/krita.exe -> Packages/KDE.Krita/bin/krita.exe (with sibling krita.com)
    const wingetLinks = join(base, 'WinGet', 'Links');
    const wingetPkgBin = join(base, 'WinGet', 'Packages', 'KDE.Krita', 'bin');
    const winTargetExe = await binary(wingetPkgBin, 'krita.exe', process.platform === 'win32' ? '' : '#!/bin/sh\nexit 0\n');
    await binary(wingetPkgBin, 'krita.com', process.platform === 'win32' ? '' : '#!/bin/sh\necho "krita 5.3.2"\n');
    await mkdir(wingetLinks, { recursive: true });
    const wingetLink = join(wingetLinks, 'krita.exe');
    await symlink(winTargetExe, wingetLink);

    const winProbedPaths: string[] = [];
    const winFound: ScanCandidate[] = [];
    await scan(
      'krita',
      { known: [wingetLinks], roots: [], depth: 2 },
      message => { if ('found' in message) winFound.push({ path: message.found, version: message.version }); },
      {
        platform: 'win32',
        probes: process.platform === 'win32'
          ? { probeVersion: async (_software, resolved) => { winProbedPaths.push(resolved); return '5.3.2'; } }
          : undefined,
      },
    );
    assert.deepEqual(winFound, [{ path: wingetLink, version: '5.3.2' }]);
    if (process.platform === 'win32') assert.deepEqual(winProbedPaths, [winTargetExe]);

    // Fallback to extractVersionFromPath(filePath) when versionProbe returns undefined on a versioned symlink name.
    const aliasDir = join(base, 'aliases');
    const plainTarget = await binary(join(base, 'plain'), 'krita');
    await mkdir(aliasDir, { recursive: true });
    const versionedAlias = join(aliasDir, 'krita-5.2.9.AppImage');
    await symlink(plainTarget, versionedAlias);
    const fallbackFound: ScanCandidate[] = [];
    await scan(
      'krita',
      { known: [aliasDir], roots: [], depth: 2 },
      message => { if ('found' in message) fallbackFound.push({ path: message.found, version: message.version }); },
      { platform: 'linux', probes: { probeVersion: async () => undefined } },
    );
    assert.deepEqual(fallbackFound, [{ path: versionedAlias, version: '5.2.9' }]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
