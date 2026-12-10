import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { grid, joint, pts, scale } from './axis-fixtures.ts';
import { nodes, evaluatePoints, type HeadNineAxis } from '../../shared/nine-axis-model.js';
import { editNineAxis } from '../../shared/nine-axis-edit.js';
import { nineAxisPreviewModes } from '../../shared/nine-axis-preview.js';
import { stepDeliveries } from '../../shared/step-deliveries.ts';
import { initializeHeadCorners, checkHeadCorners, headCornerControlIds, headCornerPoses, seedHeadCorners, buildHeadCorners } from '../head-corners.ts';
import { initializeHeadPitch } from '../head-pitch.ts';

const step = 'step10_head-angle-xy';
function source(): HeadNineAxis & { axis: number } {
  const doc = joint() as HeadNineAxis & { axis: number };
  doc.parameters = [{ id: 'ParamAngleX', keys: [-30, 0, 30] }, { id: 'ParamAngleY', keys: [-25, 0, 25] }];
  doc.source = { document: 'nine-axis/step08_head-accessories/character-nine-axis.kra', geometryDocument: 'original.kra' };
  doc.levels.push({ id: 'hair', includes: ['face', 'hair'] }, { id: 'accessory', includes: ['face', 'hair', 'accessory'] });
  const inherited = grid('corners/0'); // An upstream ID is never granted editing rights by its name.
  inherited.keyforms['-30'] = pts(inherited, (x, y) => [x - 3, y]);
  inherited.keyforms['30'] = pts(inherited, (x, y) => [x + 5, y]);
  inherited.keyformsY = { '-25': pts(inherited, (x, y) => [x, y + 4]), '25': pts(inherited, (x, y) => [x, y - 3]) };
  doc.deformers.push(inherited);
  for (const [id, level] of [['hair/braid', 'hair'], ['head_accessories/tie', 'accessory']] as const)
    doc.parts.push({ ...grid(id), level, partId: 'character:' + id, parent: inherited.id, textureBounds: [0, 0, 100, 100] });
  doc.parts.forEach((part, i) => { part.uuid = `00000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`; part.partId ??= 'character:' + part.id; });
  return doc;
}

function deform(doc: ReturnType<typeof initializeHeadCorners>, upstream: ReturnType<typeof source>) {
  return editNineAxis(doc, [...headCornerControlIds(upstream, doc)].flatMap(id => headCornerPoses(scale).map(([x, y]) =>
    ({ action: 'transform', id, x, y, translate: [x < 0 ? -1 : 2, y < 0 ? 1 : -2] }))));
}

function samePose(a: HeadNineAxis, b: HeadNineAxis, x: number, y: number) {
  for (const part of a.parts) {
    const before = evaluatePoints(a, part, x, y, 2), after = evaluatePoints(b, b.parts.find(p => p.id === part.id)!, x, y, 2);
    assert.equal(before.length, after.length);
    assert.ok(before.every((value, i) => Math.abs(value - after[i]) < .001), `${part.id} at ${x},${y}`);
  }
}

test('neutral corner controls preserve inherited motion and all three preview planes before any edits', () => {
  const base = source(), bytes = JSON.stringify(base), doc = initializeHeadCorners(base, scale);
  checkHeadCorners(doc, base, scale);
  for (const x of [-30, -15, 0, 15, 30]) for (const y of [-25, -12.5, 0, 12.5, 25]) samePose(base, doc, x, y);
  assert.equal(doc.parts.find(p => p.id === 'neck')!.parent, undefined);
  assert.equal(doc.parts.find(p => p.id === 'hair/braid')!.parent, doc.parts.find(p => p.id === 'head_accessories/tie')!.parent);
  assert.ok(!headCornerControlIds(base, doc).has('corners/0'));
  for (const mode of nineAxisPreviewModes(doc)) {
    assert.deepEqual(mode.axes.x.keys, [-30, 0, 30]); assert.deepEqual(mode.axes.y.keys, [-25, 0, 25]);
  }
  assert.equal(JSON.stringify(base), bytes);
});

test('four independently authored corners and intermediate XY corrections leave every single-axis pose unchanged', () => {
  const base = source(), initial = initializeHeadCorners(base, scale), controls = headCornerControlIds(base, initial), id = [...controls][0];
  let doc = deform(initial, base);
  doc = editNineAxis(doc, [{ action: 'transform', id, x: -15, y: -12.5, translate: [-.5, .5] }]);
  checkHeadCorners(doc, base, scale);
  for (const x of [-30, -22.5, -15, 0, 15, 22.5, 30]) samePose(base, doc, x, 0);
  for (const y of [-25, -18.75, -12.5, 0, 12.5, 18.75, 25]) samePose(base, doc, 0, y);
  const control = doc.deformers.find(n => n.id === id)!;
  assert.notDeepEqual(control.keyformsXY!['-30,25'], control.keyformsXY!['30,25']);
  assert.ok(control.keyformsXY!['-15,-12.5']);
  assert.deepEqual(doc.axisSources, base.axisSources);
});

test('corner validation protects original nodes and geometry independent of author array order', () => {
  const base = source(), doc = deform(initializeHeadCorners(base, scale), base), id = [...headCornerControlIds(base, doc)][0];
  const invalid = (change: (copy: typeof doc) => void) => { const copy = structuredClone(doc); change(copy); assert.throws(() => checkHeadCorners(copy, base, scale)); };
  invalid(copy => { copy.parts[0].uuid = copy.parts[1].uuid; });
  const reordered = structuredClone(doc); reordered.parts.reverse();
  assert.doesNotThrow(() => checkHeadCorners(reordered, base, scale));
  invalid(copy => { copy.parts.find(p => p.id === 'neck')!.keyforms['0'][0][0] += 1; });
  invalid(copy => { copy.deformers.find(n => n.id === 'corners/0')!.keyforms['30'][0][0] += 1; });
  invalid(copy => { copy.deformers.find(n => n.id === id)!.keyforms['30'][0][0] += 1; });
  invalid(copy => { delete copy.deformers.find(n => n.id === id)!.keyformsXY!['30,25']; });
  invalid(copy => { copy.deformers.push(grid('extra')); });
  invalid(copy => { copy.deformers.find(n => n.id === id)!.keyformsXY!['30,25'][0] = [NaN, 0]; });
  invalid(copy => { copy.source!.document = 'other.kra'; });
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'head-corners-')), task = join(root, 'case'), nine = join(task, 'nine-axis'),
    upstream = join(nine, 'step09_head-pitch'), output = join(nine, step), doc = source();
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path: string, value: unknown) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value)); };
  for (const path of await stepDeliveries(nine, 'nine-axis', 'step09_head-pitch')) await put(path, path.endsWith('.json') ? doc : 'saved upstream');
  for (const id of ['step09_head-pitch', 'step09_head-pitch/up', 'step09_head-pitch/down']) await put(join(nine, id, '.completed'), '');
  await put(join(task, doc.source!.document!), 'saved KRA');
  return { task, upstream, output, doc, put };
}

test('seeding uses the upstream KRA and preserves saved asymmetric XY', async t => {
  const f = await fixture(t); await seedHeadCorners(f.output, f.upstream, f.task, scale);
  const path = join(f.output, 'head-xy.json');
  const seeded = JSON.parse(await readFile(path, 'utf8')) as HeadNineAxis;
  const id = [...headCornerControlIds(f.doc, seeded)][0];
  const authored = editNineAxis(seeded, [{ action: 'transform', id, x: 30, y: 25, translate: [2, -1] }]);
  await f.put(path, authored);
  const built = await buildHeadCorners(f.output, f.upstream, scale);
  await f.put(join(f.output, 'deformers.json'), built.doc);
  assert.deepEqual(built.doc.deformers.find(n => n.id === id)!.keyformsXY, authored.deformers.find((n: any) => n.id === id).keyformsXY);
  assert.equal(built.doc.source!.document, f.doc.source!.document);
  assert.equal((await readdir(f.output)).some(file => file.endsWith('.kra')), false);
  const saved = await readFile(join(f.output, 'head-xy.json')), compiled = await readFile(join(f.output, 'deformers.json'));
  await rm(join(f.output, 'source.json')); await seedHeadCorners(f.output, f.upstream, f.task, scale);
  assert.deepEqual(await readFile(join(f.output, 'head-xy.json')), saved);
  assert.deepEqual(await readFile(join(f.output, 'deformers.json')), compiled);
  assert.equal(JSON.parse(await readFile(join(f.output, 'source.json'), 'utf8')).sourceDocument, f.doc.source!.document);

});

test('pitch and corners inherit parent or leaf pairs, and a corner mirrors to the opposite carrier', async t => {
  const f = await fixture(t), base = f.doc;
  base.deformers.push({ ...grid('eye-a'), mirror: 'eye-b' }, { ...grid('eye-b'), mirror: 'eye-a' }, grid('lock-a'), grid('lock-b'));
  base.parts.find(p => p.id === 'face/eye_left')!.parent = 'eye-a';
  base.parts.find(p => p.id === 'face/eye_right')!.parent = 'eye-b';
  for (const [side, parent, x] of [['left', 'lock-a', 10], ['right', 'lock-b', 70]] as const) {
    const id = 'hair/side_hair/side_hair_' + side;
    base.parts.push({ ...grid(id, [x, 10, x + 20, 85]), parent, level: 'hair', partId: id, material: 'transparent',
      textureBounds: [x, 10, 20, 75] });
  }
  const carrier = (doc: HeadNineAxis, id: string) => doc.deformers.find(n => n.id === doc.parts.find(p => p.id === id)!.parent)!;
  const leafLeft = 'hair/side_hair/side_hair_left', leafRight = 'hair/side_hair/side_hair_right';
  const initial = initializeHeadCorners(base, scale);
  for (const doc of [initial, initializeHeadPitch(base, 'head-up', scale)]) {
    for (const [a,b] of [[leafLeft,leafRight]]) {
      const [left,right] = [carrier(doc, a), carrier(doc, b)];
      assert.equal(left.mirror, right.id);
      assert.equal(right.mirror, left.id);
    }
  }
  const left = carrier(initial, leafLeft).id, right = carrier(initial, leafRight).id;
  const legacy = structuredClone(initial);
  delete carrier(legacy, leafLeft).mirror;
  delete carrier(legacy, leafRight).mirror;
  await f.put(join(f.upstream, 'deformers.json'), base);
  const restored = checkHeadCorners(legacy, base, scale);
  const authored = editNineAxis(restored, [
    { action: 'transform', id: left, x: -30, y: 25, translate: [-7, 2] },
    { action: 'mirror', targets: [right], x: 30, y: 25 },
  ]);
  await f.put(join(f.output, 'head-xy.json'), authored);
  const { doc } = await buildHeadCorners(f.output, f.upstream, scale);
  const mirrored = carrier(doc, leafRight);
  const expected = pts(mirrored, (x, y) => [x + 7, y + 2]);
  assert.ok(mirrored.keyformsXY!['30,25'].every(([x, y], i) => Math.abs(x - expected[i][0]) < .001 && Math.abs(y - expected[i][1]) < .001));
  for (const [x,y] of [[0,25], [30,0], [30,-25]]) samePose(base, doc, x,y);
});

test('paired leaves sharing a root get separate mirrored controls without pulling in the rest of the root', () => {
  const base = source(), left = 'hair/lock_left', right = 'hair/lock_right', nose = 'hair/center';
  for (const [id, x] of [[left, 10], [right, 70], [nose, 40]] as const) {
    base.parts.push({ ...grid(id, [x, 30, x + 20, 55]), level: 'hair', textureBounds: [x, 30, 20, 25], material: 'transparent' });
  }
  const carrier = (doc: HeadNineAxis, id: string) => doc.deformers.find(n => n.id === doc.parts.find(p => p.id === id)!.parent)!;
  const initial = initializeHeadCorners(base, scale);
  for (const doc of [initial, initializeHeadPitch(base, 'head-up', scale)]) {
    const a = carrier(doc, left), b = carrier(doc, right);
    assert.notEqual(a.id, b.id);
    assert.equal(a.mirror, b.id);
    assert.equal(b.mirror, a.id);
    assert.notEqual(carrier(doc, nose).id, a.id);
    assert.notEqual(carrier(doc, nose).id, b.id);
    for (const [x, y] of [[-30, 25], [0, 0], [30, 25]]) samePose(base, doc, x, y);
  }
  const doc = editNineAxis(initial, [
    { action: 'transform', id: carrier(initial, left).id, x: -30, y: 25, translate: [-4, 2] },
    { action: 'mirror', targets: [carrier(initial, right).id], x: 30, y: 25 },
  ]);
  checkHeadCorners(doc, base, scale);
  const b = carrier(doc, right), expected = pts(b, (x, y) => [x + 4, y + 2]);
  assert.ok(b.keyformsXY!['30,25'].every(([x,y], i) => Math.abs(x - expected[i][0]) < .001 && Math.abs(y - expected[i][1]) < .001));
  assert.deepEqual(carrier(doc, nose), carrier(initial, nose));

  const saved = structuredClone(base);
  for (const part of saved.parts.filter(part => part.id === left || part.id === right)) part.parent = 'corners/legacy';
  const legacy = initializeHeadCorners(base, scale, saved);
  assert.equal(carrier(legacy, left).id, carrier(legacy, right).id);
  checkHeadCorners(legacy, base, scale);
});
