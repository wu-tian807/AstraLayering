import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import sharp from 'sharp';
import { runtimeIcon } from '../runtime-icon.ts';
import { alphaBounds } from '../../shared/portrait.ts';
import { runtimeVtube } from '../export-cubism.ts';

test('静态 KRA 图标按脸的位置取景，画布外透明，缺少轮廓时沿用可见主体', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astra-icon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const document = join(dir, 'character.kra');
  const rect = (x: number, y: number, w: number, h: number) => Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="240"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="red"/></svg>`);
  const image = await sharp(rect(4, 0, 20, 200)).png().toBuffer();
  await writeFile(document, zipSync({ 'maindoc.xml': Buffer.from('<DOC/>'), 'mergedimage.png': image }));
  const sources = { document, width: 100, height: 240, shadows: [],
    readOutlines: async () => ({ face: rect(4, 10, 20, 20), hair: rect(4, 0, 20, 190) }) };
  const icon = await runtimeIcon(sources, new Map());
  assert.ok(icon);
  const metadata = await sharp(icon).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.hasAlpha], [512, 512, true]);
  const framed = (await alphaBounds(icon, 512, 512))!;
  assert.ok(Math.abs((framed.x0 + framed.x1) / 2 - 256) < 5);
  assert.ok(framed.y0 > 20 && framed.y0 < 42);
  assert.equal(framed.y1, 512);
  const fallback = await runtimeIcon({ ...sources, readOutlines: async () => ({}) }, new Map());
  assert.ok(fallback);
  const silhouette = (await alphaBounds(fallback, 512, 512))!;
  assert.ok(silhouette.x0 > framed.x0 && silhouette.y0 > 0 && silhouette.y1 === 512);
  const unreadable = { ...sources, readOutlines: async () => { throw Error('unreadable SVG'); } };
  assert.equal(await runtimeIcon(unreadable, new Map()), undefined);
  assert.equal(await runtimeIcon({ ...sources, document: join(dir, 'missing.kra') }, new Map()), undefined);
  const config = runtimeVtube('static', { ParameterSettings: [] }, false);
  assert.equal(config.FileReferences.Icon, '');
  assert.equal(config.FileReferences.Model, 'static.model3.json');
  assert.deepEqual(config.ParameterSettings, []);
});
