import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { snapshot } from '../../../web/snapshot.ts';
import { studioProject } from '../../../web/studio-project.ts';
import { bodyMaterialSelection, resolveBodyInput } from '../../../.agents/skills/live2d-maker/body-nine-axis/materials.ts';
import { stepNumber } from '../../../.agents/skills/live2d-maker/shared/step-paths.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const json = async path => JSON.parse(await readFile(join(root, path), 'utf8'));

test('Body material selection reads the saved Pink Doll KRA', async () => {
  const task = join(root, 'demos', 'pink-doll');
  const input = await resolveBodyInput(task);
  assert.equal(input.upstreamHeadModel, join(task, 'nine-axis', 'step12_head-roll', 'deformers.json'));
  const { selections } = await bodyMaterialSelection(input.document, task, { upstreamHeadModel: input.upstreamHeadModel });
  const ids = selections.map(part => part.id);
  assert.ok(ids.some(id => id === 'neck' || id.startsWith('neck::')));
  assert.ok(selections.some(part => part.scope === 'body' && !part.role));
  assert.ok(selections.some(part => part.scope === 'clothing' && !part.role));
  assert.ok(selections.some(part => part.role === 'shadow'));
  assert.ok(!ids.some(id => id.startsWith('face/') || id.startsWith('hair/')));
});

test('Tanuki 4K pre-assembly export contains finished part and raster layering without live runner state', async () => {
  const base = 'demos/tanuki-girl';
  const run = await json(base + '/run.json');
  assert.equal(run.status, 'completed');
  assert.equal(run.from, 'part-layering'); assert.equal(run.to, 'raster-layering');
  assert.equal(run.size, '4K');
  assert.deepEqual(Object.keys(run.sections).sort(), ['part-layering', 'raster-layering']);
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined); assert.equal(run.krita, undefined); assert.equal(run.knowledge, undefined);
  for (const file of [
    'manifest.json', 'input/original.png',
    'part-layering/groups.json', 'part-layering/occlusion.json', 'part-layering/preview.svg',
    'part-layering/step14_occlusion/preview.svg',
    'raster-layering/step01/character-depth.kra', 'raster-layering/step01/composite.png',
    'raster-layering/step02/character-soft-edges.kra', 'raster-layering/step02/character-soft-edges.png',
    'raster-layering/step03/character-dressup-base.kra', 'raster-layering/step03/character-dressup-base.png',
  ]) {
    assert.ok((await stat(join(root, base, file))).size > 0, file);
  }
});

test('Tanuki 4K pre-assembly export opens cleanly in the workbench with downstream sections pending', async () => {
  const run = await json('demos/tanuki-girl/run.json');
  const value = await snapshot(join(root, 'demos/tanuki-girl'), 'tanuki-girl', join(root, 'demos'));
  assert.deepEqual(value.errors, []);
  const included = new Set(Object.keys(run.sections));
  assert.ok(value.sections.filter(section => included.has(section.id)).every(section => section.status === 'done'));
  const raster = value.sections.find(section => section.id === 'raster-layering');
  for (const [step, status] of Object.entries(raster.states)) {
    assert.ok(status === 'done' || (/^(review|repair)-/.test(step) && status === 'skipped'), `${step}: ${status}`);
  }
  assert.deepEqual(raster.messages, {});
  for (const id of ['clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow', 'nine-axis', 'body-nine-axis']) {
    const section = value.sections.find(section => section.id === id);
    assert.equal(section?.status, 'pending', `${id} should be pending before assembly`);
  }
});

test('Pink Doll archive opens the completed head motion model with its own KRA', async () => {
  const base = 'demos/pink-doll';
  const run = await json(base + '/run.json');
  assert.equal(run.archive, true);
  assert.equal(run.to, 'nine-axis');
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined);

  const project = await studioProject(join(root, base), 'pink-doll', join(root, 'demos'), 'mask');
  assert.equal(project.rig.available, false, 'unmigrated legacy Pink Doll archive is not loaded as Cubism v3 rig');
  const model = await json(base + '/nine-axis/step12_head-roll/deformers.json');
  assert.deepEqual(model.parameters.filter(parameter => parameter.id === 'ParamAngleZ').map(({ min, max }) => [min, max]), [[-15, 15]]);
  assert.equal(model.secondaryCoupling?.headXYToZ, 0.9, 'Pink Doll archives the updated diagonal head roll gain');
  assert.equal(model.source.document, 'nine-axis/step09_head-accessories/character-nine-axis.kra');
  assert.ok((await stat(join(root, base, model.source.document))).size > 0);

  const view = await snapshot(join(root, base), 'pink-doll', join(root, 'demos'));
  assert.deepEqual(view.errors, []);
  for (const [id, lastArchivedStep] of [['nine-axis', 'step13_head-physics'], ['body-nine-axis', 'step05_body-z']]) {
    const section = view.sections.find(section => section.id === id);
    assert.equal(section.status, 'available');
    assert.equal(section.states[lastArchivedStep], 'done');
    for (const [step, status] of Object.entries(section.states)) {
      const archived = stepNumber(step.split('/')[0]) <= stepNumber(lastArchivedStep);
      assert.equal(status, archived ? 'done' : 'pending', `${id}/${step}`);
    }
  }
});

test('Black Pink Doll export opens migrated Cubism Core v3 head nine-axis with physics3 and vtube.json', async () => {
  const base = 'demos/black-pink-doll';
  const run = await json(base + '/run.json');
  assert.equal(run.status, 'completed');
  assert.equal(run.from, 'part-layering');
  assert.equal(run.to, 'nine-axis');
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined); assert.equal(run.krita, undefined); assert.equal(run.knowledge, undefined);

  const project = await studioProject(join(root, base), 'black-pink-doll', join(root, 'demos'), 'mask');
  assert.equal(project.rig.available, true);
  assert.equal(project.rig.path, 'nine-axis/step14_head-cubism-v3/deformers.json');
  assert.equal(project.physics.available, true);
  assert.equal(project.physics.path, 'nine-axis/step14_head-cubism-v3/physics.json');
  assert.equal(project.vtube.available, true);
  assert.equal(project.vtube.path, 'nine-axis/step14_head-cubism-v3/vtube.json');

  for (const file of [
    'manifest.json', 'input/original.png',
    'character-assembly/step01/character-assembled.kra',
    'shadow/step01_mask/character-shadowed.kra',
    'nine-axis/step14_head-cubism-v3/character.kra',
    'nine-axis/step14_head-cubism-v3/deformers.json',
    'nine-axis/step14_head-cubism-v3/parameters.json',
    'nine-axis/step14_head-cubism-v3/physics.json',
    'nine-axis/step14_head-cubism-v3/vtube.json',
    'nine-axis/step14_head-cubism-v3/forms/head-xy.json',
    'nine-axis/step14_head-cubism-v3/forms/source-axes.json',
    'nine-axis/step14_head-cubism-v3/forms/head-roll.json',
    'nine-axis/step14_head-cubism-v3/forms/hair-physics.json',
  ]) {
    assert.ok((await stat(join(root, base, file))).size > 0, file);
  }

  const view = await snapshot(join(root, base), 'black-pink-doll', join(root, 'demos'));
  assert.deepEqual(view.errors, []);
  for (const id of ['part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow']) {
    const section = view.sections.find(section => section.id === id);
    assert.equal(section?.status, 'done', `${id} should remain done`);
  }
});
