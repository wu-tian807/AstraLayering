import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { buildDemoVersions, inheritedFiles } from '../../build-demo-versions.mjs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { snapshot } from '../../../web/snapshot.ts';
import { studioProject } from '../../../web/studio-project.ts';
import { bodyMaterialSelection, resolveBodyInput } from '../../../.agents/skills/live2d-maker/body-nine-axis/materials.ts';
import { readCubismSources } from '../../../.agents/skills/live2d-maker/cubism-export/sources.ts';
import { exportFiles } from '../../../.agents/skills/live2d-maker/workflow/export.ts';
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
      // Studio also exposes current card IDs for older on-disk names.
      const saved = section.aliases?.[step] ?? step;
      const archived = saved !== 'step04_mouse-mapping' && stepNumber(saved.split('/')[0]) <= stepNumber(lastArchivedStep);
      assert.equal(status, archived ? 'done' : 'pending', `${id}/${step}`);
    }
  }
});

test('Black Pink Doll opens the exported seven-round hair model in Studio and Cubism', async () => {
  const base = 'demos/black-pink-doll';
  const task = join(root, base);
  const run = await json(base + '/run.json');
  assert.equal(run.status, 'completed');
  assert.equal(run.from, 'part-layering');
  assert.equal(run.to, 'shadow');
  assert.equal(run.sections['nine-axis'], undefined);
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined); assert.equal(run.krita, undefined); assert.equal(run.knowledge, undefined);

  const current = 'nine-axis/step05_hair';
  const project = await studioProject(task, 'black-pink-doll', join(root, 'demos'), 'mask');
  assert.equal(project.rig.available, true);
  assert.equal(project.rig.stepDir, current);
  assert.equal(project.files.document.path, current + '/character-nine-axis.kra');
  assert.equal(project.physics.available, false);
  assert.equal(project.vtube.available, true);
  assert.equal(project.vtube.path, current + '/vtube.json');
  const { rig, document } = await readCubismSources(task, run);
  assert.equal(document, join(task, project.files.document.path));
  assert.ok(rig.forms.has('nine-axis/step03_angles/model/forms/head-xy.json'));
  assert.ok(rig.forms.has('hair-xy'));
  assert.equal(rig.physics, undefined);
  assert.deepEqual(rig.vtube, await json(base + '/nine-axis/step04_mouse-mapping/vtube.json'));

  const manifest = await json(base + '/manifest.json');
  for (const file of [
    'input/original.png', 'character-assembly/step01/character-assembled.kra', 'shadow/step01_mask/character-shadowed.kra',
    ...['left', 'up', 'down'].flatMap(name => ['nine-axis/step01_video/' + name + '.mp4', 'nine-axis/step02_frames/' + name + '.png']),
  ]) assert.ok(manifest.files[file]?.bytes > 0, file);
  const view = await snapshot(task, 'black-pink-doll', join(root, 'demos'));
  assert.deepEqual(view.errors, []);
  for (const id of ['part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow']) {
    const section = view.sections.find(section => section.id === id);
    assert.equal(section?.status, 'done', `${id} should remain done`);
  }
  const head = view.sections.find(section => section.id === 'nine-axis');
  assert.equal(head.status, 'available');
  for (const step of ['step01_video', 'step02_frames', 'step03_angles', 'step04_mouse-mapping', 'step05_hair']) {
    assert.equal(head.states[step], 'done', step);
  }
  assert.equal(head.states['step06_head-accessories'], 'pending');
  assert.equal(head.hair.next, 'done');
  assert.deepEqual(head.hair.rounds, { front: 'done', side: 'done', back: 'done', remaining: 'done', up: 'done', down: 'done', xy: 'done' });
});

describe('standalone demo versions built from the tracked differences', () => {
  const saved = async (task, path) => JSON.parse(await readFile(join(task, path), 'utf8'));
  let temp, output;
  before(async () => {
    temp = await mkdtemp(join(tmpdir(), 'astra-versions-'));
    output = join(temp, 'projects');
    await buildDemoVersions(output);
  });
  after(async () => { if (temp) await rm(temp, { recursive: true, force: true }); });

  test('the two variants stay separate and stale shared artwork is rejected', async () => {
    await assert.rejects(buildDemoVersions(output), /输出目录已存在/);
    for (const name of ['black-pink-doll', 'pink-doll']) {
      const base = await json('demos/' + name + '/manifest.json');
      const delta = await json('demos/' + name + '-old/delta.json');
      assert.deepEqual(await saved(join(output, name), 'manifest.json'), base);
      const actual = await readdir(join(root, 'demos', name + '-old'), { recursive: true, withFileTypes: true });
      assert.equal(actual.filter(entry => entry.isFile()).length, Object.keys(delta.files).length + 2);
      for (const path of Object.keys(delta.files)) {
        if (name === 'pink-doll') assert.match(path, /^body-nine-axis\/step0[56]_/);
        else assert.match(path, /^nine-axis\/step(?:07|09|12|13|14)_/);
      }
      base.files['shadow/step01_mask/character-shadowed.kra'].sha256 = '0'.repeat(64);
      assert.throws(() => inheritedFiles(base, delta), /共享依赖已变化/);
    }
  });

  test('Black Pink Doll (old) keeps later motion and the complete Studio model without early stages', async () => {
    const name = 'black-pink-doll-old', task = join(output, name);
    const historical = 'nine-axis/step14_head-cubism-v3';
    const previous = await studioProject(task, name, output, 'mask');
    assert.equal(previous.rig.available, true);
    assert.equal(previous.rig.stepDir, historical);
    assert.equal(previous.files.document.path, historical + '/character.kra');
    assert.equal(previous.physics.available, true);
    assert.equal(previous.physics.path, historical + '/physics.json');
    assert.equal(previous.vtube.available, true);
    assert.equal(previous.vtube.path, historical + '/vtube.json');
    const { rig } = await readCubismSources(task, await saved(task, 'run.json'));
    for (const form of ['head-xy', 'source-axes', 'head-roll', 'hair-physics']) assert.ok(rig.forms.has(form));
    const view = await snapshot(task, name, output);
    assert.deepEqual(view.errors, []);
    const head = view.sections.find(section => section.id === 'nine-axis');
    assert.equal(head.status, 'available');
    for (const step of ['step07_jaw-line', 'step09_head-accessories', 'step12_head-roll', 'step13_head-physics']) {
      assert.equal(head.states[step], 'done', step);
    }
    assert.equal(head.states.step05_hair, 'pending');
    const model = await saved(task, 'nine-axis/step12_head-roll/deformers.json');
    assert.equal((await resolveBodyInput(task)).upstreamHeadModel, join(task, 'nine-axis/step12_head-roll/deformers.json'));
    assert.deepEqual(await readFile(join(task, model.source.document)), await readFile(join(task, historical, 'character.kra')));
    assert.equal(head.states['step14_head-coupling'], 'done');
    assert.equal(head.states['step04_mouse-mapping'], 'pending');
    assert.equal(head.hair, undefined);
  });

  test('Pink Doll (old) retains the exact pre-lean bindings, body motion and upstream head artwork', async () => {
    const name = 'pink-doll-old', task = join(output, name);
    const view = await snapshot(task, name, output);
    assert.deepEqual(view.errors, []);
    assert.equal(view.sections.find(section => section.id === 'body-nine-axis').states['step06_body-lean'], 'done');
    const { body, head, physics, document } = await readCubismSources(task, await saved(task, 'run.json'));
    assert.equal(document, join(task, head.source.document));
    assert.ok(physics.groups.length);
    assert.ok(body.parameters.some(p => p.id === 'ParamBodyDistance'));
    const z = await saved(task, 'body-nine-axis/step05_body-z/deformers.json');
    assert.equal(body.parts.length, z.parts.length);
    assert.equal(body.leanDynamics.forwardMax, 10);
    for (const [i, { keyformsLean, ...upstream }] of body.parts.entries()) {
      assert.deepEqual(upstream, z.parts[i]);
      assert.deepEqual(Object.keys(keyformsLean).map(Number).sort((a, b) => a - b), [-10, -5, 5, 10]);
    }
  });

  for (const name of ['black-pink-doll', 'black-pink-doll-old', 'pink-doll-old', 'pink-doll']) {
    test(name + ' re-exports its saved motion dependencies without session or scratch files', async () => {
      const task = join(output, name);
      const { entries, warnings } = await exportFiles(task, await saved(task, 'run.json'));
      assert.deepEqual(warnings, []);
      const manifest = await saved(task, 'manifest.json');
      const motion = path => /^(?:body-)?nine-axis\//.test(path);
      assert.deepEqual([...entries.keys()].filter(motion).sort(), Object.keys(manifest.files).filter(motion).sort());
      for (const [file, entry] of Object.entries(manifest.files)) {
        if (!motion(file) && file !== 'run.json') continue;
        assert.doesNotMatch(file, /\/(agents|workspace|recovery|observations|\.cache)\/|\.(log|kra~)$/);
        const bytes = await readFile(join(task, file));
        assert.equal(entry.bytes, bytes.length, file);
        assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'), file);
      }
    });
  }
});
