import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configurationReport } from '../harness/config-report.ts';

test('effective configuration reports environment overrides, fallbacks and disabled/enabled compaction without exposing credentials or rewriting files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'layering-config-report-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = 'custom_provider=true\nprovider_base_url=https://example.test/v1\nprovider_api_key=SECRET_PROVIDER\ngoogle_image_base_url=https://example.test/v1beta\ngoogle_image_api_key=SECRET_IMAGE\nimage_compact_threshold=\npart_groups_agent_model=gpt-6.1-sol-low\n';
  await writeFile(join(directory, '.env'), source);
  const disabled = configurationReport({}, directory);
  assert.deepEqual(disabled.codex.imageCompaction, { enabled: false, threshold: null, bytes: null });
  assert.equal(disabled.codex.repairSse, false);
  const enabled = configurationReport({ image_compact_threshold: '49', part_groups_agent_model: 'gemini-4-argon-high' }, directory);
  assert.deepEqual(enabled.codex.imageCompaction, { enabled: true, threshold: 49, bytes: null });
  assert.deepEqual(enabled.environmentFallbacks, ['image_compact_threshold']);
  assert.deepEqual(enabled.environmentOverrides, ['part_groups_agent_model']);
  assert.equal(enabled.models.part_groups.harness, 'agv');
  assert.deepEqual(enabled.imageApis.google, { configured: true, protocol: 'gemini' });
  assert.doesNotMatch(JSON.stringify(enabled), /SECRET_PROVIDER|SECRET_IMAGE/);
  assert.equal(enabled.providers.codex.credentialsConfigured, true);
  assert.equal(enabled.providers.codex.sources.apiKey, 'provider_api_key');
  assert.equal(await readFile(join(directory, '.env'), 'utf8'), source);
});
