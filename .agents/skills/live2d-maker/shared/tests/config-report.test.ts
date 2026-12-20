import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configurationReport } from '../harness/config-report.ts';

test('video report lists only missing settings and reflects local and startup values without exposing credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'layering-video-report-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(configurationReport({}, directory).videoApi, {
    configured: false, provider: 'minimax', model: 'MiniMax-H3', missing: ['video_base_url', 'video_api_key'],
  });
  await writeFile(join(directory, '.env'), 'video_base_url=https://private.example/v1\nvideo_provider=openai\nvideo_api_key=\n');
  assert.deepEqual(configurationReport({}, directory).videoApi.missing, ['video_api_key']);
  const report = configurationReport({ video_api_key: 'SECRET_VIDEO', nine_axis_view_video_model: 'custom-video' }, directory);
  assert.deepEqual(report.videoApi, { configured: true, provider: 'openai', model: 'custom-video', missing: [] });
  assert.doesNotMatch(JSON.stringify(report), /SECRET_VIDEO|private\.example/);
});

test('effective configuration reports environment overrides, fallbacks and disabled/enabled compaction without exposing credentials or rewriting files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'layering-config-report-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = 'codex_base_url=https://example.test/v1\ncodex_api_key=SECRET_PROVIDER\ngoogle_image_base_url=https://example.test/v1beta\ngoogle_image_api_key=SECRET_IMAGE\nimage_compact_threshold=\npart_groups_agent_model=gpt-6.1-sol-low\n';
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
  assert.equal(enabled.providers.codex.sources.apiKey, 'codex_api_key');
  assert.equal(await readFile(join(directory, '.env'), 'utf8'), source);
});
