import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { seedFacialRig } from '../../shared/facial-rig.ts';
import { discoverFacialUpstream, prepareFacialRig } from '../preparation.ts';
import { verifyFacialRig } from '../verify.ts';

test('准备步骤发现上游九轴模型并写入参数、来源和候选清单', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  await saveStepSnapshot(root, upstream, initialAngleSnapshot(canvas, layers));

  await assert.rejects(() => discoverFacialUpstream(root), /尚未完成/);
  await writeFile(join(root, 'nine-axis/step03_angles/.completed'), '');
  assert.equal(await discoverFacialUpstream(root), upstream);

  const step = 'facial-rig/step01_preparation';
  const snapshot = await prepareFacialRig(root, step, upstream);
  assert.equal(snapshot.parameters.parameters.length, 16);
  assert.equal(snapshot.parameters.bindings.length, 14);
  assert.doesNotThrow(() => verifyFacialRig(snapshot, 'preparation'));

  const source = JSON.parse(await readFile(join(root, step, 'source.json'), 'utf8'));
  assert.equal(source.step, upstream);
  assert.equal(source.document, kraTaskPaths.characterAssembled);
  assert.match(source.inputVersion, /^[a-f0-9]{64}$/);
  const manifest = JSON.parse(await readFile(join(root, step, 'facial_parts_manifest.json'), 'utf8'));
  assert.equal(manifest.step, upstream);

  // 再次执行保留已有快照且不重复追加参数。
  await rm(join(root, step, 'facial_parts_manifest.json'));
  const repeated = await prepareFacialRig(root, step, upstream);
  assert.deepEqual(JSON.parse(await readFile(join(root, step, 'facial_parts_manifest.json'), 'utf8')), manifest);
  assert.equal(repeated.parameters.parameters.length, 16);
  assert.deepEqual(seedFacialRig(repeated), repeated);
});
