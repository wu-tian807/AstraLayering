import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import {
  archiveImportPath, importArchiveBaseModel, readArchiveImport, verifyArchiveImport,
  type ArchiveImportRecord,
} from '../archive.ts';

/** 生成最小两层 KRA，用于校验归档记录而不启动 Krita。 */
function kraBytes(layerCount = 2) {
  const xml = '<DOC><IMAGE width="128" height="128"><layers>'
    + '<layer uuid="{a}" name="face" nodetype="paintlayer" visible="1" opacity="255" x="0" y="0"/>'
    + (layerCount > 1 ? '<layer uuid="{b}" name="body" nodetype="paintlayer" visible="1" opacity="255" x="0" y="0"/>' : '')
    + '</layers></IMAGE></DOC>';
  return zipSync({ 'maindoc.xml': strToU8(xml) });
}

/** 写入归档任务所需的最小目录与快照。 */
async function fixture(root: string, archive = true) {
  await mkdir(join(root, 'facial-rig/step95_legacy-verify'), { recursive: true });
  await mkdir(join(root, 'body-nine-axis/step06_body-distance'), { recursive: true });
  await mkdir(join(root, 'body-nine-axis/step04_body-shading'), { recursive: true });
  await mkdir(join(root, 'expressions/step01_preparation'), { recursive: true });
  await writeFile(join(root, 'run.json'), JSON.stringify({ version: 1, archive, status: 'completed' }) + '\n');
  const emptyTree = JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] });
  const emptyParams = JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] });
  for (const step of ['facial-rig/step95_legacy-verify', 'body-nine-axis/step06_body-distance']) {
    await writeFile(join(root, step, 'deformers.json'), emptyTree);
    await writeFile(join(root, step, 'parameters.json'), emptyParams);
    await writeFile(join(root, step, '.completed'), '');
  }
  const kra = kraBytes(), { canvas } = parseKraCatalog(kra);
  const document = 'body-nine-axis/step04_body-shading/character-nine-axis.kra';
  await writeFile(join(root, document), kra);
  const shadows = 'body-nine-axis/step04_body-shading/shadows.json';
  await writeFile(join(root, shadows), '{}\n');
  const record: ArchiveImportRecord = {
    version: 1, kind: 'expressions-archive-import', importedAt: new Date().toISOString(),
    source: { archive: 'fixture', commit: 'fixture' },
    facial: { step: 'facial-rig/step95_legacy-verify' },
    document: { path: document, canvas: [canvas[0], canvas[1]], layers: 2 },
    shadows: { path: shadows },
    body: { step: 'body-nine-axis/step06_body-distance', physicsGroups: 0 },
    neutral: { comparedTo: 'body-nine-axis/step06_body-distance', drawables: 0, geometryEqual: true,
      appearanceEqual: true, maxGeometryDelta: 0, meshDensityChanged: 0 },
    driven: [], fallbacks: [],
  };
  await writeFile(join(root, archiveImportPath), JSON.stringify(record, null, 2) + '\n');
  return { record, document };
}

test('归档导入记录只在 archive 任务中生效，并校验画稿与快照结构', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-archive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { record, document } = await fixture(root);
  assert.equal((await readArchiveImport(root))?.kind, record.kind);
  assert.equal(await verifyArchiveImport(root, record), 'facial-rig/step95_legacy-verify');

  // 画稿目录被改写后拒绝继续使用归档记录。
  await writeFile(join(root, document), kraBytes(1));
  await assert.rejects(() => verifyArchiveImport(root, record), /画稿/);
});

test('普通任务不能用归档导入，缺失完成标记时也拒绝', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-archive-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { record } = await fixture(root, false);
  await assert.rejects(() => verifyArchiveImport(root, record), /archive 任务/);
  await assert.rejects(() => importArchiveBaseModel(root, {
    archive: 'fixture', commit: 'fixture', document: 'body-nine-axis/step04_body-shading/character-nine-axis.kra',
    shadows: 'body-nine-axis/step04_body-shading/shadows.json', expectedLayers: 2,
  }), /archive: true/);

  const archiveRoot = await mkdtemp(join(tmpdir(), 'expressions-archive-missing-'));
  t.after(() => rm(archiveRoot, { recursive: true, force: true }));
  const archived = await fixture(archiveRoot);
  await rm(join(archiveRoot, 'facial-rig/step95_legacy-verify/.completed'));
  await assert.rejects(() => verifyArchiveImport(archiveRoot, archived.record), /未完成/);
});

test('归档导入拒绝非预期层数，避免回退旧画稿', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-archive-layers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { document } = await fixture(root);
  const { readStep } = await import('../../shared/step-chain.ts');
  assert.equal((await readStep(join(root, 'body-nine-axis/step06_body-distance'))).status, 'completed');
  await assert.rejects(() => importArchiveBaseModel(root, {
    archive: 'fixture', commit: 'fixture', document,
    shadows: 'body-nine-axis/step04_body-shading/shadows.json', expectedLayers: 207,
  }), /应为 207 层，实际 2 层/);
});
