import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { snapshot } from '../../web/snapshot.ts';
import { studioProject } from '../../web/studio-project.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const json = async path => JSON.parse(await readFile(join(root, path), 'utf8'));

test('Tanuki reference archive contains finished assembly, shadow and head motion without live runner state', async () => {
  const base = 'demos/tanuki-girl';
  const run = await json(base + '/run.json');
  assert.equal(run.archive, true);
  assert.equal(run.status, 'completed');
  assert.equal(run.from, 'part-layering'); assert.equal(run.to, 'nine-axis');
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined); assert.equal(run.krita, undefined); assert.equal(run.knowledge, undefined);
  assert.equal(run.sections['nine-axis'].status, 'completed');
  const model = await json(base + '/nine-axis/step12_head-roll/deformers.json');
  const roll = model.parameters.find(parameter => parameter.id === 'ParamAngleZ');
  assert.deepEqual([roll.min, roll.max], [-15, 15]);
  assert.equal(model.source.document, 'nine-axis/step09_head-accessories/character-nine-axis.kra');
  assert.ok((await stat(join(root, base, model.source.document))).size > 0);
  assert.ok((await stat(join(root, base, 'head-roll.gif'))).size > 0);
  assert.ok((await stat(join(root, base, 'nine-axis/step12_head-roll/.completed'))).isFile());
  for (const file of ['input/original.png', 'character-assembly/step01/character-assembled.kra',
    'character-assembly/step01/character-assembled.png', 'shadow/step01_mask/character-shadowed.kra', 'shadow/step01_mask/character-shadowed.png']) {
    assert.ok((await stat(join(root, base, file))).size > 0);
  }
});

test('Tanuki exported completion markers survive omitted process images in the workbench', async () => {
  const run = await json('demos/tanuki-girl/run.json');
  const value = await snapshot(join(root, 'demos/tanuki-girl'), 'tanuki-girl', join(root, 'demos'));
  assert.deepEqual(value.errors, []);
  const included = new Set(Object.keys(run.sections));
  assert.ok(value.sections.filter(section => included.has(section.id)).every(section => section.status === 'done'));
  const bodyNineAxis = value.sections.find(section => section.id === 'body-nine-axis');
  assert.equal(bodyNineAxis?.status, 'pending');
  assert.equal(bodyNineAxis?.orchestrator, false);
  const nineAxis = value.sections.find(section => section.id === 'nine-axis');
  assert.equal(nineAxis.status, 'done');
  assert.ok(Object.values(nineAxis.states).every(status => status === 'done'));
  for (const id of ['raster-layering', 'character-assembly']) {
    const section = value.sections.find(section => section.id === id);
    for (const [step, status] of Object.entries(section.states)) {
      assert.ok(status === 'done' || (/^(review|repair)-/.test(step) && status === 'skipped'));
    }
    assert.deepEqual(section.messages, {});
  }
  const shadow = value.sections.find(section => section.id === 'shadow');
  assert.equal(shadow.mode, 'mask');
  assert.deepEqual(shadow.states, { mask: 'done', 'normal-depth-maps': 'pending', 'normal-depth': 'pending', step01: 'done' });
  assert.deepEqual(shadow.messages, {});
});

test('Pink Doll archive opens the completed head motion model with its own KRA', async () => {
  const base = 'demos/pink-doll';
  const run = await json(base + '/run.json');
  assert.equal(run.archive, true);
  assert.equal(run.to, 'nine-axis');
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined);

  const project = await studioProject(join(root, base), 'pink-doll', join(root, 'demos'), 'mask');
  assert.equal(project.nineAxis.available, true);
  assert.equal(project.nineAxis.stage, 'headRoll');
  assert.equal(project.bodyNineAxis.available, true);
  assert.equal(project.bodyNineAxis.stage, 'bodyZ');
  const model = await json(base + '/' + project.nineAxis.path);
  assert.deepEqual(model.parameters.filter(parameter => parameter.id === 'ParamAngleZ').map(({ min, max }) => [min, max]), [[-15, 15]]);
  assert.equal(model.secondaryCoupling?.headXYToZ, 0.9, 'Pink Doll archives the updated diagonal head roll gain');
  assert.equal(model.source.document, 'nine-axis/step09_head-accessories/character-nine-axis.kra');
  assert.ok((await stat(join(root, base, model.source.document))).size > 0);

  const view = await snapshot(join(root, base), 'pink-doll', join(root, 'demos'));
  assert.deepEqual(view.errors, []);
  const nineAxis = view.sections.find(section => section.id === 'nine-axis');
  assert.equal(nineAxis.status, 'done');
  assert.ok(Object.values(nineAxis.states).every(status => status === 'done'));
  const bodyNineAxis = view.sections.find(section => section.id === 'body-nine-axis');
  assert.equal(bodyNineAxis.status, 'done');
  assert.ok(Object.values(bodyNineAxis.states).every(status => status === 'done'));
});
