import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { upscaleImageDirectory } from '../upscale-image.ts';
import { ensureUpscayl } from '../upscayl.ts';
import { ensureModel, modelDirectory } from '../upscale-model.ts';
import type { PreparationProgress } from '../preparation-progress.ts';

test('Upscayl 校验后只缓存需要的成品，并发和续跑复用缓存', async t => {
  const root = await mkdtemp(join(tmpdir(), 'upscayl-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = zipSync({ 'upscayl-bin-20251207-174704-macos': {
    'upscayl-bin': strToU8('executable'), LICENSE: strToU8('license'), 'README.md': strToU8('readme'),
    'unused.txt': strToU8('extra'),
  } });
  const asset = { platform: 'macos', binary: 'upscayl-bin', bytes: archive.length,
    digest: createHash('sha256').update(archive).digest('hex') };
  let attempts = 0, corrupted = true;
  const events: PreparationProgress[] = [];
  const options = { report: (event: PreparationProgress) => events.push(event) };
  const services = { root, platform: 'darwin-arm64', asset,
    download: async () => { attempts++; return Buffer.from(corrupted ? archive.subarray(1) : archive); } };
  await assert.rejects(ensureUpscayl({ installedOnly: true }, services), Error);
  assert.equal(attempts, 0);
  assert.deepEqual(await readdir(root), []);
  await assert.rejects(ensureUpscayl(options, services), Error);
  assert.equal(events.at(-1)?.state, 'failed');
  assert.deepEqual(await readdir(root), []);

  corrupted = false;
  const [first, second] = await Promise.all([ensureUpscayl(options, services), ensureUpscayl(options, services)]);
  assert.equal(first, second);
  assert.equal(await readFile(first, 'utf8'), 'executable');
  assert.deepEqual((await readdir(dirname(first))).sort(), ['LICENSE', 'README.md', 'ready.json', 'upscayl-bin']);
  assert.deepEqual(await readdir(root), ['darwin-arm64']);
  assert.equal(await ensureUpscayl(options, services), first);
  assert.equal(await ensureUpscayl({ installedOnly: true }, services), first);
  await writeFile(first, 'corrupted');
  await assert.rejects(ensureUpscayl({ installedOnly: true }, services), Error);
  assert.equal(attempts, 2);
});

test('离线核验在超分程序的平台目录旁读取模型，拒绝缺失或损坏的缓存', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-model-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'win32-x64', 'upscayl-bin.exe');
  const models = modelDirectory(executable);
  assert.equal(models, join(root, 'models'));
  const verify = () => ensureModel(models, { installedOnly: true });
  await assert.rejects(verify(), /digital-art-4x\.param/);
  await assert.rejects(upscaleImageDirectory(executable, 'input', 'output', 2, {
    progress: () => assert.fail('超分工具不能发起模型下载'),
  }), /digital-art-4x\.param/);
  assert.deepEqual(await readdir(root), []);
  await mkdir(models);
  const path = join(models, 'digital-art-4x.param');
  await writeFile(path, 'broken');
  await assert.rejects(verify(), /SHA-256/);
  assert.equal(await readFile(path, 'utf8'), 'broken');
});
