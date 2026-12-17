import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { buildDemoVersions, inheritedFiles } from '../../build-demo-versions.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join, posix } from 'node:path';
import { snapshot } from '../../../web/snapshot.ts';
import { studioProject } from '../../../web/studio-project.ts';
import { bodyMaterialSelection } from '../../../.agents/skills/live2d-maker/body-nine-axis/materials.ts';
import { readCubismSources } from '../../../.agents/skills/live2d-maker/cubism-export/sources.ts';
import { exportFiles } from '../../../.agents/skills/live2d-maker/workflow/export.ts';
import { nineAxisSteps } from '../../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { bodyModels } from '../../../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { walkGroups } from '../../../.agents/skills/live2d-maker/shared/part/groups.ts';
import { groupItem } from '../../../.agents/skills/live2d-maker/shared/step-paths.js';
import { LayoutError } from '../../../.agents/skills/live2d-maker/workflow/layout.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const saved = async (task, path) => JSON.parse(await readFile(join(task, path), 'utf8'));
const json = path => saved(root, path);

// Use the actual saved art and bindings in temporary flat archives. Keep all
// historical path knowledge here, outside the workbench and workflow readers.
async function fixture(t, name) {
  const directory = await mkdtemp(join(tmpdir(), 'astra-archive-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const task = join(directory, name), original = join(root, 'demos', name);
  const manifest = await verifyFiles(original);
  const files = {}, delivered = {};
  async function put(path, bytes) {
    await mkdir(dirname(join(task, path)), { recursive: true });
    await writeFile(join(task, path), bytes, { flag: 'wx' });
    files[path] = { bytes: bytes.length, sha256: sha(bytes) };
  }
  async function copy(path, from) {
    await put(path, await readFile(join(original, from)));
  }
  async function finish() {
    const run = { ...await saved(original, 'run.json'), version: 2, archive: true, delivered };
    await put('run.json', Buffer.from(JSON.stringify(run) + '\n'));
    await writeFile(join(task, 'manifest.json'), JSON.stringify({ ...manifest, files }));
    return run;
  }
  async function staticLayers() {
    for (const path of Object.keys(manifest.files)) {
      if (/^(?:(?:clothing-)?(?:part|raster)-layering|character-assembly|shadow)\/step\w+\/\.completed$/.test(path)) {
        delivered[posix.dirname(path)] = [];
      }
      const part = /^(clothing-)?part-layering\/(parts\/.+|groups\.json|occlusion\.json|preview\.svg)$/.exec(path);
      if (!part) continue;
      const [, prefix, file] = part;
      if (file === 'groups.json') {
        // These archives stored terminal decisions as empty completed splits.
        const doc = await saved(original, path);
        for (const { group } of walkGroups(doc.groups)) {
          if (group.groups.length || group.kind === 'part') continue;
          const marker = posix.dirname(path) + '/step12_children/' + groupItem(group.id) + '/.completed';
          assert.ok(manifest.files[marker], marker);
          group.kind = 'part';
        }
        await put((prefix ?? '') + file, Buffer.from(JSON.stringify(doc)));
        continue;
      }
      await copy(file.startsWith('parts/') ? file.replace('parts/', prefix ? 'parts/clothing/' : 'parts/character/')
        : (prefix ?? '') + file, path);
    }
  }
  return { task, directory, copy, put, finish, delivered, staticLayers };
}

test('Body material selection reads the saved Pink Doll KRA', async t => {
  const { task, copy } = await fixture(t, 'pink-doll');
  await copy('character.kra', 'nine-axis/step09_head-accessories/character-nine-axis.kra');
  await copy('deformers.json', 'nine-axis/step12_head-roll/deformers.json');
  await copy('groups.json', 'part-layering/groups.json');
  await copy('clothing-groups.json', 'clothing-part-layering/groups.json');
  await copy('shadows.json', 'shadow/step01_mask/shadows.json');
  const { selections } = await bodyMaterialSelection(join(task, 'character.kra'), task);
  const ids = selections.map(part => part.id);
  assert.ok(ids.some(id => id === 'neck' || id.startsWith('neck::')));
  assert.ok(selections.some(part => part.scope === 'body' && !part.role));
  assert.ok(selections.some(part => part.scope === 'clothing' && !part.role));
  assert.ok(selections.some(part => part.role === 'shadow'));
  assert.ok(!ids.some(id => id.startsWith('face/') || id.startsWith('hair/')));
});

test('Tanuki 4K part-layering export contains finished Bezier outlines without live runner state', async () => {
  const base = 'demos/tanuki-girl';
  const run = await json(base + '/run.json');
  assert.equal(run.status, 'completed');
  assert.equal(run.from, 'part-layering'); assert.equal(run.to, 'part-layering');
  assert.equal(run.size, '4K');
  assert.deepEqual(Object.keys(run.sections).sort(), ['part-layering']);
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined); assert.equal(run.krita, undefined); assert.equal(run.knowledge, undefined);
  for (const file of [
    'manifest.json', 'input/original.png',
    'part-layering/groups.json', 'part-layering/occlusion.json', 'part-layering/preview.svg',
    'part-layering/step14_occlusion/preview.svg',
  ]) {
    assert.ok((await stat(join(root, base, file))).size > 0, file);
  }
});

test('Tanuki 4K part-layering export opens cleanly in the workbench with downstream sections pending', async t => {
  const { task, directory, finish, staticLayers } = await fixture(t, 'tanuki-girl');
  await staticLayers();
  const run = await finish();
  const value = await snapshot(task, 'tanuki-girl', directory);
  assert.deepEqual(value.errors, []);
  for (const id of Object.keys(run.sections)) {
    const section = value.sections.find(s => s.id === id);
    assert.equal(section?.status, 'done', JSON.stringify(section?.states));
  }
  for (const id of ['raster-layering', 'clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow', 'nine-axis', 'body-nine-axis']) {
    const section = value.sections.find(section => section.id === id);
    assert.equal(section?.status, 'pending', `${id} should be pending before raster layering`);
  }
});

test('Pink Doll keeps its historical head model and is rejected by the current workbench', async () => {
  const base = 'demos/pink-doll';
  const run = await json(base + '/run.json');
  assert.equal(run.archive, true);
  assert.equal(run.to, 'nine-axis');
  assert.ok(Object.values(run.sections).every(section => section.status === 'completed'));
  assert.equal(run.runner, undefined);

  await assert.rejects(studioProject(join(root, base), 'pink-doll', join(root, 'demos'), 'mask'), LayoutError);
  const model = await json(base + '/nine-axis/step12_head-roll/deformers.json');
  assert.deepEqual(model.parameters.filter(parameter => parameter.id === 'ParamAngleZ').map(({ min, max }) => [min, max]), [[-15, 15]]);
  assert.equal(model.secondaryCoupling?.headXYToZ, 0.9, 'Pink Doll archives the updated diagonal head roll gain');
  assert.equal(model.source.document, 'nine-axis/step09_head-accessories/character-nine-axis.kra');
  assert.ok((await stat(join(root, base, model.source.document))).size > 0);
});

test('the packaged Pink Doll archive opens its own KRA and shadow relations in Studio and Cubism', async () => {
  const name = 'pink-doll-v2', directory = join(root, 'demos'), task = join(directory, name);
  const project = await studioProject(task, name, directory, 'mask');
  assert.equal(project.rig.available, false);
  assert.equal(project.files.document.path, 'character.kra');
  assert.equal(project.files.document.available, true);
  const sources = await readCubismSources(task, await saved(task, 'run.json'));
  assert.equal(sources.document, join(task, 'character.kra'));
  assert.ok(sources.shadows.length);
  const view = await snapshot(task, name, directory);
  assert.deepEqual(view.errors, []);
  assert.equal(view.sections.find(s => s.id === 'shadow').status, 'done');
});

test('Black Pink Doll opens the cumulative body model and inherited physics in Studio and Cubism', async t => {
  const name = 'black-pink-doll', base = 'demos/' + name;
  const { task, directory, copy, put, delivered, finish, staticLayers } = await fixture(t, name);
  await staticLayers();
  const current = 'body-nine-axis/step08_body-vtube';
  const shading = 'body-nine-axis/step06_body-shading';
  await copy('character.kra', shading + '/character-nine-axis.kra');
  await copy('shadows.json', shading + '/shadows.json');
  for (const file of ['deformers.json', 'physics.json', 'vtube.json']) await copy(file, current + '/' + file);
  const parameters = await json(base + '/' + current + '/parameters.json');
  const forms = new Map();
  for (const binding of parameters.bindings) {
    const source = binding.source;
    if (!forms.has(source)) {
      const form = await json(base + '/' + source);
      if (form.id === 'physics') form.id = source.startsWith('body-') ? 'body-physics' : 'head-physics';
      await put('forms/' + form.id + '.json', Buffer.from(JSON.stringify(form)));
      forms.set(source, form.id);
    }
    binding.source = forms.get(source);
  }
  await put('parameters.json', Buffer.from(JSON.stringify(parameters)));
  for (const direction of ['left', 'up', 'down']) {
    await copy('videos/' + direction + '.mp4', 'nine-axis/step01_video/' + direction + '.mp4');
    await copy('frames/' + direction + '.png', 'nine-axis/step02_frames/' + direction + '.png');
  }
  const stages = [['nine-axis', nineAxisSteps], ['body-nine-axis', bodyModels.ids]];
  for (const [section, ids] of stages) {
    for (const id of ids) delivered[section + '/' + id] = [];
  }
  delivered['nine-axis/step01_video'] = ['videos/left.mp4', 'videos/up.mp4', 'videos/down.mp4'];
  delivered['nine-axis/step02_frames'] = ['frames/left.png', 'frames/up.png', 'frames/down.png'];
  delivered[current] = ['deformers.json', 'parameters.json', 'vtube.json', 'physics.json'];
  const run = await finish();
  assert.equal(run.status, 'completed');
  assert.equal(run.to, 'shadow');
  assert.equal(run.sections['nine-axis'], undefined);
  assert.equal(run.runner, undefined);
  assert.equal(run.krita, undefined);
  assert.equal(run.knowledge, undefined);
  const project = await studioProject(task, name, directory, 'mask');
  assert.equal(project.rig.available, true, project.rig.error);
  assert.equal(project.rig.stepDir, '.');
  assert.equal(project.files.document.path, 'character.kra');
  assert.equal(project.physics.available, true);
  assert.equal(project.physics.path, 'physics.json');
  assert.equal(project.vtube.available, true);
  assert.equal(project.vtube.path, 'vtube.json');
  const { rig, document } = await readCubismSources(task, run);
  assert.equal(document, join(task, project.files.document.path));
  for (const form of ['head-xy', 'hair-xy', 'accessories-xy', 'jaw-xy', 'head-z', 'head-physics',
    'bodyY', 'bodyX', 'bodyZ', 'bodyDistance', 'bodyTranslation', 'bodyShading', 'body-physics']) {
    assert.ok(rig.forms.has(form), form);
  }
  assert.deepEqual(rig.physics, await json(base + '/' + current + '/physics.json'));
  assert.deepEqual(rig.physics, await json(base + '/body-nine-axis/step07_body-physics/physics.json'));
  const headPhysics = await json(base + '/nine-axis/step09_head-physics/physics.json');
  const groups = new Set(rig.physics.groups.map(group => group.id));
  assert.ok(headPhysics.groups.length && headPhysics.groups.every(group => groups.has(group.id)));
  assert.deepEqual(rig.vtube, await json(base + '/' + current + '/vtube.json'));
  const mapped = (input, output) => rig.vtube.ParameterSettings.some(p => p.Input === input && p.OutputLive2D === output);
  for (const axis of ['X', 'Y', 'Z']) {
    assert.ok(mapped('FaceAngle' + axis, 'ParamHeadInput' + axis));
    assert.ok(mapped('FaceAngle' + axis, 'ParamBodyInput' + axis));
    assert.ok(rig.physics.groups.some(group => group.outputs.some(o => o.param === 'ParamBodyAngle' + axis)));
  }
  assert.ok(mapped('FacePositionZ', 'ParamBodyDistanceInput'));

  await verifyExport(task);
  const view = await snapshot(task, name, directory);
  assert.deepEqual(view.errors, []);
  for (const id of Object.keys(run.sections)) {
    const section = view.sections.find(s => s.id === id);
    assert.equal(section?.status, 'done', id + ' ' + JSON.stringify(section?.states));
  }
  for (const [id, steps] of stages) {
    const section = view.sections.find(s => s.id === id);
    assert.equal(section.status, 'done', id);
    for (const step of steps) assert.equal(section.states[step], 'done', step);
  }
  const head = view.sections.find(s => s.id === 'nine-axis');
  assert.equal(head.hair.next, 'done');
  assert.deepEqual(head.hair.rounds, { front: 'done', side: 'done', back: 'done', remaining: 'done', up: 'done', down: 'done', xy: 'done' });
});

describe('standalone demo versions built from the tracked differences', () => {
  let temp, output;
  before(async () => {
    temp = await mkdtemp(join(tmpdir(), 'astra-versions-'));
    output = join(temp, 'projects');
    await buildDemoVersions(output);
  });
  after(async () => { if (temp) await rm(temp, { recursive: true, force: true }); });

  test('the two variants stay separate and stale shared artwork is rejected', async () => {
    await assert.rejects(buildDemoVersions(output), /输出目录已存在/);
    const name = 'pink-doll';
    const base = await json('demos/' + name + '/manifest.json');
    const delta = await json('demos/' + name + '-old/delta.json');
    assert.deepEqual(await saved(join(output, name), 'manifest.json'), base);
    const actual = await readdir(join(root, 'demos', name + '-old'), { recursive: true, withFileTypes: true });
    assert.equal(actual.filter(entry => entry.isFile()).length, Object.keys(delta.files).length + 2);
    for (const path of Object.keys(delta.files)) {
      assert.match(path, /^body-nine-axis\/step0[56]_/);
    }
    base.files['shadow/step01_mask/character-shadowed.kra'].sha256 = '0'.repeat(64);
    assert.throws(() => inheritedFiles(base, delta), /共享依赖已变化/);
  });

  test('Pink Doll (old) retains the exact pre-lean bindings, body motion and upstream head artwork', async () => {
    const name = 'pink-doll-old', task = join(output, name);
    const head = await saved(task, 'nine-axis/step12_head-roll/deformers.json');
    const physics = await saved(task, 'nine-axis/step13_head-physics/physics.json');
    const body = await saved(task, 'body-nine-axis/step06_body-lean/deformers.json');
    assert.ok((await stat(join(task, head.source.document))).size > 0);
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

  for (const name of ['pink-doll-old', 'pink-doll']) {
    test(name + ' retains verified files without session or scratch files', async () => {
      const task = join(output, name);
      await verifyFiles(task);
    });
  }
});

async function verifyFiles(task) {
  const manifest = await saved(task, 'manifest.json');
  for (const [file, entry] of Object.entries(manifest.files)) {
    assert.doesNotMatch(file, /(?:^|\/)(agents|workspace|recovery|observations|\.cache)\/|\.(log|kra~)$/);
    const bytes = await readFile(join(task, file));
    assert.equal(entry.bytes, bytes.length, file);
    assert.equal(entry.sha256, sha(bytes), file);
  }
  return manifest;
}

async function verifyExport(task) {
  const { entries, warnings } = await exportFiles(task, await saved(task, 'run.json'));
  assert.deepEqual(warnings, []);
  const manifest = await verifyFiles(task);
  assert.deepEqual([...entries.keys()].sort(), Object.keys(manifest.files).sort());
  const run = JSON.parse(entries.get('run.json').bytes);
  assert.deepEqual(run.delivered, (await saved(task, 'run.json')).delivered);
  assert.equal(run.executions, undefined);
}

test('the packaged Pink Doll archive re-exports all its verified files', async () => {
  await verifyExport(join(root, 'demos/pink-doll-v2'));
});
