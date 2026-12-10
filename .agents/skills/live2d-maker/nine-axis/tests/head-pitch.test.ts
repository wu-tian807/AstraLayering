import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { joint, grid, pts, scale } from './axis-fixtures.ts';
import { evaluatePoints, type HeadNineAxis } from '../../shared/nine-axis-model.js';
import { nineAxisPreviewModes } from '../../shared/nine-axis-preview.js';
import { editNineAxis } from '../../shared/nine-axis-edit.js';
import { initializeHeadPitch, checkHeadPitch, checkHeadPitchDelivery, headPitchDirections, headPitchStage, headPitchAngle, seedHeadPitch, mergeHeadPitch, headPitchScope, type HeadPitchDirection } from '../head-pitch.ts';
import { checkHeadCorners, initializeHeadCorners } from '../head-corners.ts';
import { stepDeliveries } from '../../shared/step-deliveries.ts';

function source(): HeadNineAxis & { axis: number } {
  const doc = joint() as HeadNineAxis & { axis: number };
  doc.parameters = [{ id: 'ParamAngleX', keys: [-30, 0, 30] }, { id: 'ParamAngleY', keys: [0], min: 0, max: 0 }];
  doc.source = { document: 'nine-axis/step08_head-accessories/character-nine-axis.kra', geometryDocument: 'original.kra' };
  doc.levels.push({ id: 'hair', includes: ['face', 'hair'] }, { id: 'accessory', includes: ['face', 'hair', 'accessory'] });
  const carrier = { ...grid('shared-braid-tie'), level: 'hair' as const };
  carrier.keyforms = Object.fromEntries([-30, -15, 0, 15, 30].map(x => [String(x), pts(carrier, (px, py) => [px + x / 15, py + x * py / 6000])]));
  doc.deformers.push(carrier);
  for (const [id, level] of [['hair/braid', 'hair'], ['head_accessories/tie', 'accessory']] as const)
    doc.parts.push({ ...grid(id), level, partId: 'character:' + id, parent: carrier.id, textureBounds: [0, 0, 100, 100] });
  doc.parts.forEach((p, i) => { p.uuid = `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`; p.partId ??= 'character:' + p.id; });
  doc.parts.push({...grid('neck/upper'),uuid:'00000000-0000-0000-0000-999999999999',textureBounds:[0,0,100,100]});
  return doc;
}

function deform(doc: ReturnType<typeof initializeHeadPitch>, direction: HeadPitchDirection) {
  const y = headPitchAngle(direction, scale);
  return editNineAxis(doc, doc.deformers.filter(n => n.id.startsWith('pitch/')).flatMap(n => [y / 2, y].map(angle =>
    ({ action: 'transform', id: n.id, y: angle, translate: [angle / 50, -angle / 10] }))));
}

test('whole-head direction authors keep identical prepared topology and protect existing axes and fixed neck', () => {
  const base = source(), up = initializeHeadPitch(base, 'head-up', scale), down = initializeHeadPitch(base, 'head-down', scale);
  assert.deepEqual(up.deformers, down.deformers); assert.deepEqual(up.parts, down.parts);
  assert.equal(up.parts.find(p => p.id === 'neck')!.parent, undefined);
  assert.equal(up.parts.find(p => p.id === 'neck/upper')!.parent, undefined);
  assert.equal(up.parts.find(p => p.id === 'hair/braid')!.parent, up.parts.find(p => p.id === 'head_accessories/tie')!.parent);
  const after = deform(up, 'up'); checkHeadPitch(after, base, 'head-up', scale); checkHeadPitchDelivery(after, 'up', scale);
  assert.throws(() => checkHeadPitchDelivery(up, 'up', scale), Error);
  const wrongX = structuredClone(after); wrongX.parts[0].keyforms['-30'][0][0] += 1;
  assert.throws(() => checkHeadPitch(wrongX, base, 'head-up', scale), Error);
  const wrongY = structuredClone(after); wrongY.parts[0].keyformsY!['-25'][0][0] += 1;
  assert.throws(() => checkHeadPitch(wrongY, base, 'head-up', scale), Error);
  const wrongNeck = structuredClone(after); wrongNeck.parts.find(p => p.id === 'neck')!.keyformsY!['25'][0][0] += 1;
  assert.throws(() => checkHeadPitch(wrongNeck, base, 'head-up', scale), Error);
});

test('pitch and corner controls cap dense parents at 4×4 without altering upstream poses', () => {
  const upstream = source();
  for (const [cols, rows] of [[4, 20], [12, 32], [2, 3]]) {
    const parent = { ...grid(`parent-${cols}-${rows}`), level: 'hair' as const, cols, rows };
    parent.keyforms = Object.fromEntries([-30, 0, 30].map(x => [x, pts(parent, (px, py) => [px + x * py / 1000, py])]));
    parent.keyformsY = { '25': pts(parent, (px, py) => [px, py - px / 50]), '-25': pts(parent, (px, py) => [px, py + px / 50]) };
    upstream.deformers.push(parent);
    upstream.parts.push({ ...grid(`hair/lock-${cols}-${rows}`), level: 'hair', material: 'transparent', parent: parent.id,
      textureBounds: [0, 0, 100, 100] });
  }
  const original = structuredClone(upstream);
  for (const doc of [initializeHeadPitch(upstream, 'head-up', scale), initializeHeadCorners(upstream, scale)]) {
    assert.deepEqual(doc.deformers.slice(0, upstream.deformers.length), upstream.deformers);
    for (const [cols, rows] of [[4, 20], [12, 32], [2, 3]]) {
      const original = upstream.parts.find(p => p.id === `hair/lock-${cols}-${rows}`)!;
      const current = doc.parts.find(p => p.id === original.id)!;
      const control = doc.deformers.find(n => n.id === current.parent)!;
      assert.deepEqual([control.cols, control.rows, control.parent], [Math.min(cols, 4), Math.min(rows, 4), original.parent]);
      for (const [x, y] of [[0, 0], [-30, 0], [-15, 0], [15, 0], [30, 0], [0, -25], [0, 12.5], [0, 25]])
        assert.deepEqual(evaluatePoints(doc, current, x, y, 2), evaluatePoints(upstream, original, x, y, 2));
    }
  }
  assert.deepEqual(upstream, original);
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'head-pitch-')), task = join(root, 'case'), nine = join(task, 'nine-axis'), upstream = join(nine, 'step08_head-accessories'), output = join(nine, 'step09_head-pitch');
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path: string, value: unknown) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value)); };
  const doc = source();
  for (const step of ['step07_hair', 'step08_head-accessories']) {
    for (const path of await stepDeliveries(nine, 'nine-axis', step)) await put(path, path.endsWith('.json') ? doc : 'saved input');
    await put(join(nine, step, '.completed'), '');
  }
  await put(join(nine, 'step07_hair/hair-progress.json'), { version: 2, completed: ['front', 'side', 'back', 'remaining'], next: 'done' });
  const paint = async (direction: HeadPitchDirection, folder: string) => {
    const author = join(folder, `head-${direction}.json`), doc = JSON.parse(await readFile(author, 'utf8'));
    await put(author, deform(doc, direction)); await put(join(folder, 'notes.md'), `saved ${direction}`);
  };
  return { task, upstream, output, doc, put, paint };
}

test('up/down reuse the KRA and merge exact half-axis functions without changing X or copying artwork', async t => {
  const f = await fixture(t);
  for (const direction of headPitchDirections) {
    const folder = join(f.output, direction); await seedHeadPitch(folder, f.upstream, f.task, direction, scale); await f.paint(direction, folder);

    await f.put(join(folder, 'deformers.json'), JSON.parse(await readFile(join(folder, `head-${direction}.json`), 'utf8')));
    assert.equal((await readdir(folder)).some(p => p.endsWith('.kra')), false);
  }
  const merged = await mergeHeadPitch(f.output, f.upstream, scale);
  assert.equal(merged.doc.source!.document, f.doc.source!.document);
  for(const mode of nineAxisPreviewModes(merged.doc))assert.deepEqual(mode.axes.y.keys,[-25,0,25]);
  for (const x of [-30, -22.5, -15, 0, 15, 22.5, 30]) for (const part of f.doc.parts)
    assert.deepEqual(evaluatePoints(merged.doc, merged.doc.parts.find(p => p.id === part.id)!, x, 0, 2), evaluatePoints(f.doc, part, x, 0, 2));
  for (const direction of headPitchDirections) {
    const author = JSON.parse(await readFile(join(f.output, direction, `head-${direction}.json`), 'utf8'));
    for (const factor of [.2, .5, .75, 1]) for (const part of merged.doc.parts)
      assert.deepEqual(evaluatePoints(merged.doc, part, 0, factor * headPitchAngle(direction, scale), 2), evaluatePoints(author, author.parts.find((p: any) => p.id === part.id), 0, factor * headPitchAngle(direction, scale), 2));
  }
});

test('saved parent-sized controls remain editable and a new pitch sibling merges without resampling', async t => {
  const f = await fixture(t);
  const upstream = f.doc, parent = upstream.deformers.find(n => n.id === 'shared-braid-tie')!;
  parent.rows = 20;
  parent.keyforms = Object.fromEntries([-30, 0, 30].map(x => [x, pts(parent, (px, py) => [px + x / 15, py])]));
  await f.put(join(f.upstream, 'deformers.json'), upstream);
  const upFolder = join(f.output, 'up'), downFolder = join(f.output, 'down');
  const hair = 'hair/braid';
  const controlFor = (doc: HeadNineAxis) => doc.deformers.find(n => n.id === doc.parts.find(p => p.id === hair)!.parent)!;
  const withLegacyRows = (doc: HeadNineAxis) => {
    const control = controlFor(doc);
    control.rows = parent.rows;
    for (const forms of [control.keyforms, control.keyformsY, control.keyformsXY])
      for (const key of Object.keys(forms ?? {})) forms![key] = pts(control);
  };
  const corner = initializeHeadCorners(upstream, scale);
  withLegacyRows(corner);
  checkHeadCorners(corner, upstream, scale);
  const up = initializeHeadPitch(upstream, 'head-up', scale);
  withLegacyRows(up);
  const savedUp = deform(up, 'up');
  await f.put(join(upFolder, 'head-up.json'), savedUp);
  await f.put(join(upFolder, 'deformers.json'), savedUp);
  await seedHeadPitch(downFolder, f.upstream, f.task, 'down', scale);
  const down = JSON.parse(await readFile(join(downFolder, 'head-down.json'), 'utf8'));
  assert.equal(controlFor(down).rows, 20);
  await f.paint('down', downFolder);
  for (const [direction, folder] of [['up', upFolder], ['down', downFolder]] as const) {
    const author = JSON.parse(await readFile(join(folder, `head-${direction}.json`), 'utf8'));
    checkHeadPitch(author, upstream, headPitchStage(direction), scale);
    await f.put(join(folder, 'deformers.json'), author);
    await f.put(join(folder, 'notes.md'), direction);
  }
  const { doc } = await mergeHeadPitch(f.output, f.upstream, scale);
  assert.equal(controlFor(doc).rows, 20);
  for (const [direction, folder] of [['up', upFolder], ['down', downFolder]] as const) {
    const author = JSON.parse(await readFile(join(folder, 'deformers.json'), 'utf8')) as HeadNineAxis;
    const y = headPitchAngle(direction, scale);
    assert.deepEqual(evaluatePoints(doc, doc.parts.find(p => p.id === hair)!, 0, y, 2),
      evaluatePoints(author, author.parts.find(p => p.id === hair)!, 0, y, 2));
  }
});

test('new head authors protect face geometry and saved legacy face carriers still validate', async t => {
  const f = await fixture(t), upstream = f.doc;
  for (const [stage, prefix] of [['head-up', 'pitch'], ['head-xy', 'corners']] as const) {
    const initialize = (saved?: HeadNineAxis) => stage === 'head-up'
      ? initializeHeadPitch(upstream, stage, scale, saved) : initializeHeadCorners(upstream, scale, saved);
    const check = (doc: HeadNineAxis) => stage === 'head-up'
      ? checkHeadPitch(doc, upstream, stage, scale) : checkHeadCorners(doc, upstream, scale);
    const fresh = initialize(), face = upstream.parts[0], freshFace = fresh.parts.find(p => p.id === face.id)!;
    for (const part of upstream.parts.filter(p => p.level === 'face'))
      assert.deepEqual(fresh.parts.find(p => p.id === part.id), part);
    assert.ok(headPitchScope.includes!(freshFace, fresh));
    const changed = editNineAxis(fresh, [{ action: 'transform', id: face.id, x: stage === 'head-up' ? 0 : -30, y: 25, translate: [2,1] }]);
    assert.throws(() => check(changed));
    // Reconstruct the old whole-head topology from its saved face parent.
    const hint = structuredClone(upstream);
    hint.parts[0].parent = prefix + '/legacy';
    let legacy = initialize(hint);
    const faceControl = legacy.parts.find(p => p.id === face.id)!.parent!;
    legacy = editNineAxis(legacy, [{ action: 'transform', id: faceControl, x: stage === 'head-up' ? 0 : -30, y: 25, translate: [2,1] }]);
    assert.doesNotThrow(() => check(legacy));
    const withoutMirror = structuredClone(legacy);
    delete withoutMirror.deformers.find(n => n.id === faceControl)!.mirror;
    assert.doesNotThrow(() => check(withoutMirror));
    assert.deepEqual(initialize(legacy).deformers.find(n => n.id === faceControl), legacy.deformers.find(n => n.id === faceControl));
  }
});
