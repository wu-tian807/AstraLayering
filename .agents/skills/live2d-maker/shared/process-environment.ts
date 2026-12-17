import { posix, win32 } from 'node:path';

// Background services may start Node by absolute path. Keep that same runtime
// available to child launchers and tools without modifying the host environment.
export function withNodePath(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const result = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return prependExecutable(result, process.execPath);
}

export function prependExecutable(env: Record<string, string>, executable: string, platform = process.platform) {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const keys = windows ? Object.keys(env).filter(key => /^path$/i.test(key)) : ['PATH'];
  const entries = [path.dirname(executable), ...keys.flatMap(key => (env[key] ?? '').split(path.delimiter))];
  const unique = new Map<string, string>();
  for (const entry of entries) {
    const key = windows ? entry.toLowerCase() : entry;
    if (entry && !unique.has(key)) unique.set(key, entry);
  }
  for (const key of keys) delete env[key];
  env.PATH = [...unique.values()].join(path.delimiter);
  return env;
}
