import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join, posix, win32 } from 'node:path';

// The Unity plug-in can be a Mach-O file named .bundle or a bundle directory.
// Editor and Native SDK packages also use the lib-prefixed spelling.
export function coreName(name: string, platform = process.platform) {
  return platform === 'darwin' ? /^(?:lib)?Live2DCubismCore(?:\.bundle|\.dylib)?$/i.test(name)
    : platform === 'win32' ? /^Live2DCubismCore\.dll$/i.test(name)
    : /^libLive2DCubismCore\.so(?:\.\d+)*$/i.test(name);
}

export const coreApp = /^(?:VTube\s*Studio|Live2D\s*Cubism.*)\.app$/i;
const product = /^(?:VTube\s*Studio(?:_Data)?|Live2D|Live2D\s*Cubism.*|CubismSdk.*|Cubism\s*Editor.*)$/i;
const libraryDir = /^(?:Contents|MacOS|PlugIns|Frameworks|Resources|Java|app|Core|dll|lib|native|bin|runtime|x86_64|x64|arm64|universal|win(?:dows)?(?:64)?|mac(?:os|osx)?|linux(?:64)?|amd64|Live2DCubismCore\.bundle)$/i;
export const coreFolder = (name: string) => coreApp.test(name) || product.test(name) || libraryDir.test(name);

export function coreLocations(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv) {
  const path = platform === 'win32' ? win32 : posix;
  const drive = (env.SystemDrive ?? 'C:') + '\\';
  const programs = env.ProgramFiles ?? win32.join(drive, 'Program Files');
  const x86 = env['ProgramFiles(x86)'] ?? win32.join(drive, 'Program Files (x86)');
  const steam = platform === 'darwin' ? [path.join(home, 'Library/Application Support/Steam')]
    : platform === 'win32' ? [path.join(x86, 'Steam'), path.join(programs, 'Steam')]
    : [path.join(home, '.local/share/Steam'), path.join(home, '.steam/steam')];
  const editors = platform === 'darwin' ? ['/Applications', path.join(home, 'Applications')]
    : platform === 'win32' ? [programs, x86, path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'Programs')]
    : ['/opt', '/usr/local/lib', '/usr/lib'];
  return { steam, editors };
}

export function steamLibraries(vdf: string, platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix;
  const result = new Set<string>();
  // "path" in current libraryfolders.vdf, flat numeric entries in older clients.
  for (const [, raw] of vdf.matchAll(/^\s*"(?:path|\d+)"\s*"((?:\\.|[^"\\])*)"/gim)) {
    const folder = raw.replace(/\\([\\"])/g, '$1');
    if (path.isAbsolute(folder)) result.add(path.normalize(folder));
  }
  return [...result];
}

export async function steamInstalls(roots: string[], platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix;
  const read = (file: string) => readFile(file, 'utf8').catch(() => '');
  const libraries = new Set(roots);
  await Promise.all(roots.map(async root => {
    const vdf = await read(path.join(root, 'steamapps/libraryfolders.vdf')) || await read(path.join(root, 'config/libraryfolders.vdf'));
    for (const library of steamLibraries(vdf, platform)) libraries.add(library);
  }));
  return Promise.all([...libraries].map(async root => {
    const apps = path.join(root, 'steamapps');
    const manifest = await read(path.join(apps, 'appmanifest_1325860.acf'));
    const dir = manifest.match(/"installdir"\s*"([^"\\/]+)"/i)?.[1];
    return path.join(apps, 'common', dir && dir !== '..' && dir !== '.' ? dir : 'VTube Studio');
  }));
}

// Inspect only product layouts. Never descend an arbitrary directory tree on
// the compare button. A broader search is a separate, explicit scan action.
export async function* coreCandidates(root: string, platform = process.platform, container = false): AsyncGenerator<string> {
  const info = await stat(root).catch(() => undefined);
  if (info?.isFile()) {
    if (coreName(basename(root), platform)) yield root;
    return;
  }
  if (!info?.isDirectory()) return;
  const pending = [root];
  for (const dir of pending) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const name = entry.name, child = join(dir, name);
      if (entry.isDirectory()) {
        const match = container && dir === root ? product.test(name) || coreApp.test(name) : coreFolder(name);
        if (match) pending.push(child);
      } else if (coreName(name, platform) && (entry.isFile() || entry.isSymbolicLink())) yield child;
    }
  }
}
