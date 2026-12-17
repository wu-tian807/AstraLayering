import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [directory, script] = process.argv.slice(2);
const cwd = resolve(directory);
const command = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts[script];
if (typeof command !== 'string' || !command.startsWith('node --')) {
  throw new Error('Expected a Node test script in ' + join(cwd, 'package.json'));
}
const args = ['--test-timeout=120000', ...command.slice(5).split(/\s+/)];
// Concurrent software-rendered Chromium instances on hosted Windows runners
// can stall unrelated workbench pages. Keep the per-test deadlines unchanged.
if (script === 'test:web') args.unshift(process.platform === 'win32' ? '--test-concurrency=1' : '--test-concurrency=2');
// Keep Linux workflow cleanup. Node 24 can hit a libuv assertion when forced to exit on Windows.
if (process.platform === 'linux' && script === 'test') args.unshift('--test-force-exit');
const child = spawn(process.execPath, args, { cwd, stdio: 'inherit' });
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = signal ? 1 : (code ?? 1); });
