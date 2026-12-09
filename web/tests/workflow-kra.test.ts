import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveAssemblyInput } from '../../.agents/skills/live2d-maker/character-assembly/input.ts';
import { resolveShadowInput } from '../../.agents/skills/live2d-maker/shadow/input.ts';
import { resolveTurnInput } from '../../.agents/skills/live2d-maker/nine-axis/turn.ts';
import { resolveBodyInput } from '../../.agents/skills/live2d-maker/body-nine-axis/materials.ts';
import { exportCompletedRun } from '../../.agents/skills/live2d-maker/workflow/export.ts';
import { exportFixture } from '../../.agents/skills/live2d-maker/workflow/tests/export-fixture.ts';
import { snapshot } from '../snapshot.ts';
import { isStudioArtifact, studioProject } from '../studio-project.ts';

for (const legacy of [false, true]) {
  test('upstream inputs, workbench, Studio and exported KRA agree for ' + (legacy ? 'archived names' : 'canonical names'), async t => {
    const f = await exportFixture(t, { legacy });
    const artwork = (step: string, name: string) => step + '/' + (legacy ? name : 'character.kra');
    const person = artwork('raster-layering/step03', 'character-dressup-base.kra');
    const clothes = artwork('clothing-raster-layering/step02', 'clothing-soft-edges.kra');
    const assembly = artwork('character-assembly/step01', 'character-assembled.kra');
    const mask = artwork('shadow/step01_mask', 'character-shadowed.kra');
    const jawStep = 'nine-axis/step07_jaw-line', bodyStep = 'body-nine-axis/step02_body-y';
    const jaw = artwork(jawStep, 'character-nine-axis.kra');
    const body = artwork(bodyStep, 'character-body-nine-axis.kra');
    await f.put('part-layering/parts/face.svg', '<svg/>');
    const inputs = await resolveAssemblyInput(f.name, f.dir);
    assert.equal(inputs.characterKra, join(f.root, person));
    assert.equal(inputs.clothingKra, join(f.root, clothes));
    assert.equal((await resolveShadowInput(f.name, f.dir)).characterKra, join(f.root, assembly));
    const turn = await resolveTurnInput(f.name, f.dir);
    assert.equal(turn.document, join(f.root, mask));
    assert.equal(turn.color, join(f.root, 'shadow/step01_mask/character-shadowed.png'));
    const project = () => studioProject(f.root, f.name, f.dir);
    assert.equal((await project()).files.document.path, mask);

    await f.put('nine-axis/step01_preparation/deformers.json', JSON.stringify({ source: { document: mask } }));
    await f.put('nine-axis/step01_preparation/.completed', '{}');
    assert.equal((await resolveBodyInput(f.root)).upstreamHeadModel, undefined);
    await f.put(jaw, f.kra);
    await f.put(jawStep + '/character-nine-axis.png', f.png);
    for (const step of ['nine-axis/step01_preparation', jawStep, 'body-nine-axis/step01_preparation', bodyStep]) {
      await f.put(step + '/.completed', '{}');
    }
    await f.put(jawStep + '/deformers.json', JSON.stringify({ source: { document: jaw } }));
    assert.equal((await resolveBodyInput(f.root)).document, join(f.root, jaw));
    await f.put(body, f.kra);
    await f.put(bodyStep + '/.ignored.kra', 'ignore');
    await f.put(bodyStep + '/drawing-autosave.kra', 'ignore');
    const overview = await project();
    assert.equal(overview.latestKra, body);
    assert.equal(overview.files.document.path, body);
    assert.equal((await studioProject(f.root, f.name, f.dir, null, 'jaw')).files.document.path, jaw);
    const state = await snapshot(f.root, f.name, f.dir);
    assert.equal(state.latestKra, body);
    for (const path of [person, clothes, assembly, mask, jaw, body]) {
      const directory = path.slice(0, path.lastIndexOf('/'));
      assert.equal(state.stepKras[directory], path);
      const [id, step] = directory.split('/');
      const section = state.sections.find(section => section.id === id)!;
      assert.equal(section.previews[id === 'shadow' ? 'step01' : step]?.path, path);
      assert.equal(section.latestPreview?.path, path);
    }
    const output = join(f.base, 'export');
    await exportCompletedRun({ name: f.name, dir: f.dir, output });
    for (const path of [person, clothes, assembly, mask, jaw, body]) assert.deepEqual(await readFile(join(output, path)), f.kra);
    for (const path of ['raster-layering/step01/composite.png', 'clothing-raster-layering/step02/composite.png',
      'character-assembly/step01/character-assembled.png', 'shadow/step01_mask/character-shadowed.png', jawStep + '/character-nine-axis.png']) {
      assert.deepEqual(await readFile(join(output, path)), f.png);
    }
    assert.equal((await studioProject(output, 'export', f.base)).files.document.path, body);
    await assert.rejects(stat(join(output, bodyStep, 'drawing-autosave.kra')), { code: 'ENOENT' });
    if (legacy) {
      // Publishing a new step document must preserve an older model's explicit UUID source.
      const canonical = jawStep + '/character.kra';
      await f.put(canonical, 'edited');
      await f.put(jawStep + '/work.kra', 'private draft');
      assert.equal(await isStudioArtifact(f.root, canonical), true);
      assert.equal(await isStudioArtifact(f.root, jaw), true);
      assert.equal(await isStudioArtifact(f.root, jawStep + '/work.kra'), false);
      const current = await snapshot(f.root, f.name, f.dir);
      assert.equal(current.stepKras[jawStep], canonical);
      const explicitJaw = await studioProject(f.root, f.name, f.dir, null, 'jaw');
      assert.equal(explicitJaw.files.document.path, jaw);
      assert.equal(explicitJaw.files.color.available, false);
      const mixed = join(f.base, 'mixed');
      await exportCompletedRun({ name: f.name, dir: f.dir, output: mixed });
      assert.deepEqual(await readFile(join(mixed, jaw)), f.kra);
      assert.equal(await readFile(join(mixed, canonical), 'utf8'), 'edited');
    }
  });
}

test('default Studio marks an older model stale when a newer step KRA diverges in artwork bytes', async t => {
  const f = await exportFixture(t, { legacy: false });
  const jawStep = 'nine-axis/step07_jaw-line', bodyStep = 'body-nine-axis/step02_body-y';
  const jaw = jawStep + '/character.kra', body = bodyStep + '/character.kra';
  await f.put(jaw, f.kra);
  await f.put(jawStep + '/character-nine-axis.png', f.png);
  await f.put(jawStep + '/deformers.json', JSON.stringify({ source: { document: jaw } }));
  await f.put(jawStep + '/.completed', '{}');
  await f.put(body, 'edited body artwork bytes');
  const overview = await studioProject(f.root, f.name, f.dir);
  assert.equal(overview.files.document.path, body);
  assert.equal(overview.nineAxis.available, false);
  assert.equal(overview.nineAxis.status, 'stale');
  const explicit = await studioProject(f.root, f.name, f.dir, null, 'jaw');
  assert.equal(explicit.files.document.path, jaw);
  assert.equal(explicit.nineAxis.available, true);
});

test('a saved lighting route retains its assembly while the default Studio opens the latest native artwork', async t => {
  const f = await exportFixture(t, { legacy: true });
  const colorHash = createHash('sha256').update(f.png).digest('hex');
  await f.put('shadow/selection.json', JSON.stringify({
    version: 1, mode: 'normal-depth', sourceKraHash: f.artHash, sourceColorHash: colorHash,
  }));
  await f.put('shadow/step01_mask/character-shadowed.kra', 'different masked artwork');
  for (const name of ['normal', 'depth']) await f.put('lighting/' + name + '.png', f.png);
  const overview = await studioProject(f.root, f.name, f.dir);
  assert.equal(overview.files.document.path, 'shadow/step01_mask/character-shadowed.kra');
  assert.equal(overview.files.normal.available, false);
  const selected = await studioProject(f.root, f.name, f.dir, 'normal-depth');
  assert.equal(selected.files.document.path, 'character-assembly/step01/character-assembled.kra');
  assert.equal(selected.files.normal.available, true);
});
