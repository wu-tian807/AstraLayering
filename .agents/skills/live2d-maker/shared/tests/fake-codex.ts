import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkflowEnvironment } from '../harness/environment.ts';

// Sessions rewrite the catalog from `debug models` so every model calls tools directly.
export const fakeModelCatalog = { models: [{ slug: 'fixture-model', tool_mode: 'code_mode_only' }] };

export function withCodex(settings: WorkflowEnvironment, executable: string): WorkflowEnvironment {
  settings.codex.codexPathOverride = executable;
  return settings;
}

export function fakeDebug() {
  return `if (process.argv[2] === 'debug' && process.argv[3] === 'models') { console.log(${JSON.stringify(JSON.stringify(fakeModelCatalog))}); process.exit(0); }`;
}

export async function fakeCodexCli(directory?: string): Promise<string> {
  const executable = join(directory ?? await mkdtemp(join(tmpdir(), 'fake-codex-')), 'fake-codex.mjs');
  await writeFile(executable, `#!${process.execPath}
${fakeDebug()}
if (process.argv[2] === '--version') console.log('codex-cli 0.177.3');
else { console.error('fake Codex only answers startup checks'); process.exit(1); }
`);
  await chmod(executable, 0o755);
  return executable;
}
