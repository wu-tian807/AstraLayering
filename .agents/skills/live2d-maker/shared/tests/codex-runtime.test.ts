import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import lockfile from 'proper-lockfile';
import { retireCodexBuilds } from '../codex/runtime.ts';
import { codexGatewayPlan } from '../codex/transport.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';

test('retirement skips unrelated data and busy builds until a later startup', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-retire-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const old = 'a'.repeat(20), busy = 'b'.repeat(20);
  for (const name of [old, busy, 'unmanaged']) await mkdir(join(directory, name));
  await writeFile(join(directory, 'c'.repeat(20)), 'file');
  const unlock = await lockfile.lock(join(directory, busy));
  try {
    await retireCodexBuilds(directory, assert.fail);
    assert.ok((await readdir(directory)).includes(busy));
    assert.ok(!(await readdir(directory)).includes(old));
  } finally { await unlock(); }
  await retireCodexBuilds(directory, assert.fail);
  assert.deepEqual((await readdir(directory)).sort(), ['c'.repeat(20), 'unmanaged']);
});

test('routing follows the selected native custom provider without touching profile credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-transport-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const profile = { CODEX_HOME: directory };
  const settings = loadWorkflowEnvironment({ ...profile, codex_repair_sse: 'true' }, directory);
  const config = 'model_provider="local"\n[model_providers.local]\nbase_url="https://example.test/v1"\nwire_api="responses"\nenv_key="DEMO"\n';
  await writeFile(join(directory, 'config.toml'), config);
  const plan = await codexGatewayPlan(settings, settings.codex, profile);
  assert.deepEqual(plan, { prefix: 'model_providers.local.', upstream: 'https://example.test/v1', budget: {}, repair: true });
  await writeFile(join(directory, 'config.toml'), config + 'requires_openai_auth=true\n');
  assert.equal(await codexGatewayPlan(settings, settings.codex, profile), undefined);
});
