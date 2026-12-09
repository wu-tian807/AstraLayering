import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { evaluatePoints, nineAxisCapabilities } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';
import { nextPreviewSelection, nineAxisPreviewModes } from '../../.agents/skills/live2d-maker/shared/nine-axis-preview.js';

async function previewModule() {
  const imports = [
    ['./studio/nine-axis-model.js', '../../.agents/skills/live2d-maker/shared/nine-axis-model.js'],
    ['./studio/nine-axis-render.js', '../../.agents/skills/live2d-maker/shared/nine-axis-render.js'],
    ['./studio/nine-axis-preview.js', '../../.agents/skills/live2d-maker/shared/nine-axis-preview.js'],
    ['./studio/physics.js', '../../.agents/skills/live2d-maker/shared/physics.js'],
    ['./head-motion.js', '../head-motion.js'],
  ];
  const webModule = async (path: string, extra: string[][] = []) => {
    let source = await readFile(new URL(path, import.meta.url), 'utf8');
    for (const [from, to] of [...imports, ...extra]) {
      source = source.replace("'" + from + "'", JSON.stringify(new URL(to, import.meta.url).href));
    }
    return 'data:text/javascript,' + encodeURIComponent(source);
  };
  const materials = await webModule('../flow-preview-materials.js');
  return import(await webModule('../head-preview.js', [['./flow-preview-materials.js', materials]]));
}

test('an unchanged workflow preview refresh redraws without refitting all endpoint poses', async t => {
  const { HeadPreview } = await previewModule();
  const preview = Object.create(HeadPreview.prototype), element = { dataset: {} as Record<string, string>, querySelectorAll: () => [], querySelector: () => null };
  Object.assign(preview, { element, folder: 'fixture', epoch: 1, version: 'model:1:', modes: nineAxisPreviewModes(fixture()), loadError: true });
  let draws = 0;
  preview.draw = () => draws++;
  preview.configureMode = () => { throw Error('unexpected endpoint refit'); };
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ nineAxis: { available: true, path: 'model', version: 1 } })));
  await preview.update(element, 'fixture');
  assert.equal(draws, 1); assert.equal(preview.available, true); assert.equal(preview.loadError, false);
  assert.equal(element.dataset.model, 'available'); assert.equal(preview.loading, null);
});

const rest = [[0, 0], [10, 0], [0, 10], [10, 10]];
function fixture(): any {
  const part = (id: string, level: string, full = false) => ({ id, level, cols: 1, rows: 1, bbox: [0, 0, 10, 10],
    textureBounds: [0, 0, 10, 10], texture: 'layers/0.png', keyforms: { '-30': rest, '0': rest, '30': rest },
    ...(full ? { keyformsY: { '-25': rest, '25': rest }, keyformsXY: Object.fromEntries([-30, 30].flatMap(x => [-25, 25].map(y => [`${x},${y}`, rest]))) } : {}) });
  return { version: 2, kind: 'head-nine-axis', authoring: { stage: 'accessories' },
    parameters: [{ id: 'ParamAngleX', keys: [-30, 0, 30] }, { id: 'ParamAngleY', keys: [0], status: '本步仅制作左右' }],
    levels: [{ id: 'face', includes: ['face'] }, { id: 'hair', includes: ['face', 'hair'] }, { id: 'accessory', includes: ['face', 'hair', 'accessory'] }],
    deformers: [], parts: [part('face/eyes', 'face', true), part('hair/front', 'hair'), part('head_accessories/hat', 'accessory')] };
}

test('a temporarily absent thumbnail restores its buttons, manual selection and drawing at the same revision', async t => {
  const { HeadPreview } = await previewModule();
  const buttons = ['face', 'hair', 'accessory'].map(headLevel => ({
    dataset: { headLevel }, disabled: false, classList: { toggle() {} }, setAttribute() {},
  }));
  const element = { dataset: {}, isConnected: true, querySelectorAll: () => buttons, querySelector: () => null };
  for (const [key, value] of Object.entries({ document: { hidden: false }, devicePixelRatio: 1, cancelAnimationFrame() {} })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : Reflect.deleteProperty(globalThis, key));
  }
  let draws = 0, available = true;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /api\/studio\/project\?/);
    return Response.json({ nineAxis: { available, path: 'model', version: 1 } });
  });
  const preview = Object.assign(Object.create(HeadPreview.prototype), {
    element, folder: 'fixture', epoch: 1, version: 'model:1:', doc: fixture(), available,
    label: {}, canvasSize: { width: 64, height: 64 }, current: { x: 0, y: 0 }, currentZ: 0,
    renderer: { renderer: { setPixelRatio() {}, setSize() {} }, draw() { draws++; } },
  });
  preview.configureMode();
  preview.selectLevel('hair');
  const before = draws;
  available = false;
  await preview.update(element, 'fixture');
  assert.ok(buttons.every(button => button.disabled));
  assert.equal(draws, before);
  available = true;
  await preview.update(element, 'fixture');
  assert.ok(buttons.every(button => !button.disabled));
  assert.equal(draws, before + 1);
  assert.equal(preview.level, 'hair');
  assert.match(preview.label.textContent, /X 0.0/);
  assert.equal(preview.loadError, false);
});

test('face retains its full authored plane while cumulative hair and accessories have independent horizontal limits', () => {
  const doc = fixture(), before = JSON.stringify(doc), [face, hair, accessory] = nineAxisPreviewModes(doc);
  assert.deepEqual([face.available, hair.available, accessory.available], [true, true, true]);
  assert.equal(face.axes.region, 'plane'); assert.deepEqual(face.axes.y.keys, [-25, 0, 25]);
  for (const mode of [hair, accessory]) { assert.equal(mode.axes.region, 'horizontal'); assert.deepEqual(mode.axes.y.keys, [0]); }
  assert.equal(nineAxisCapabilities(doc).region, 'horizontal', 'the production authoring scope stays unchanged');
  assert.equal(JSON.stringify(doc), before, 'preview never rewrites model parameters or forms');
  assert.equal(nineAxisPreviewModes(doc, false)[0].axes.region, 'cross', 'callers can explicitly restrict preview to the single axes');
});

test('static unmade context cannot unlock a combination or restrict authored face motion', () => {
  const doc = fixture();
  doc.parts = [doc.parts[0], { ...doc.parts[1], id: '__kra__/unmade-hair', context: true, keyforms: { '0': rest } }];
  const [face, hair, accessory] = nineAxisPreviewModes(doc);
  assert.equal(face.axes.plane, true); assert.equal(hair.available, false); assert.equal(accessory.available, false);
  assert.equal(hair.scope.has('__kra__/unmade-hair'), false);
});

test('complete single axes unlock composed diagonals independently for face, hair and accessories',()=>{
  const doc=fixture();doc.authoring.stage='head-pitch';doc.parameters[1]={id:'ParamAngleY',keys:[-25,0,25]};
  for(const part of doc.parts){
    part.keyformsY={'-25':rest,'25':rest};delete part.keyformsXY;
  }
  const before=JSON.stringify(doc),modes=nineAxisPreviewModes(doc);
  for(const mode of modes){
    assert.equal(mode.available,true);assert.equal(mode.axes.region,'plane');assert.deepEqual(mode.axes.y.keys,[-25,0,25]);
    assert.deepEqual(mode.axes.cornerKeys,['-30,-25','-30,25','30,-25','30,25']);
  }
  assert.equal(JSON.stringify(doc),before,'unlocking preview does not author diagonal forms');
  delete doc.parts[2].keyformsY['25'];
  const [face,hair,accessory]=nineAxisPreviewModes(doc);
  assert.equal(face.axes.plane,true);assert.equal(hair.axes.plane,true);assert.equal(accessory.axes.plane,false);
});

test('unmade diagonals compose X and Y; a later corner refines them without changing single axes',()=>{
  const doc=fixture(),part=doc.parts[0];doc.parts=[part];
  doc.authoring.stage='y';doc.parameters[1]={id:'ParamAngleY',keys:[-25,0,25]};
  part.keyforms['-30']=rest.map(([x,y])=>[x-2,y]);
  part.keyformsY['25']=rest.map(([x,y])=>[x,y-3]);delete part.keyformsXY;
  assert.equal(nineAxisPreviewModes(doc)[0].axes.plane,true);
  assert.deepEqual([...evaluatePoints(doc,part,-30,25)].slice(0,2),[-2,-3]);
  assert.deepEqual([...evaluatePoints(doc,part,-15,12.5)].slice(0,2),[-1,-1.5]);
  part.keyformsXY={'-30,25':rest.map(([x,y])=>[x-4,y-5])};
  assert.equal(nineAxisPreviewModes(doc)[0].axes.plane,true);
  assert.deepEqual([...evaluatePoints(doc,part,-30,25)].slice(0,2),[-4,-5]);
  assert.deepEqual([...evaluatePoints(doc,part,-30,0)].slice(0,2),[-2,0]);
  assert.deepEqual([...evaluatePoints(doc,part,0,25)].slice(0,2),[0,-3]);
});

test('static face masks preserve readiness; a registered hair layer unlocks only when its own carrier is authored',()=>{
  const doc=fixture();
  doc.parts=doc.parts.slice(0,2);
  const hair=doc.parts[1];hair.keyforms={'0':rest};
  doc.parts.push({...doc.parts[0],id:'face/static-mask',material:'transparent',role:'mask',keyforms:{'0':rest},keyformsY:undefined,keyformsXY:undefined});
  let [face,mode]=nineAxisPreviewModes(doc);
  assert.equal(face.axes.plane,true);assert.equal(mode.available,false);
  doc.deformers=[{...hair,id:'hair/carrier',keyforms:{'-30':rest,'0':rest,'30':rest}}];
  hair.parent='hair/carrier';
  [face,mode]=nineAxisPreviewModes(doc);
  assert.equal(face.axes.plane,true);assert.equal(mode.available,true);
  assert.deepEqual(mode.axes.x.keys,[-30,0,30]);assert.deepEqual(mode.axes.y.keys,[0]);
  assert.deepEqual(Object.keys(hair.keyforms),['0'],'readiness follows the parent without copying its poses into the child');
});

test('capabilities include actual Warp ancestors and clip sources but not unrelated nodes', () => {
  const doc = fixture();
  doc.deformers = [{ ...doc.parts[1], id: 'shared-carrier' }];
  assert.equal(nineAxisPreviewModes(doc)[0].axes.plane, true);
  doc.parts[0].parent = 'shared-carrier';
  assert.equal(nineAxisPreviewModes(doc)[0].axes.plane, false);
  delete doc.parts[0].parent;
  doc.parts[0].clip = { by: ['head_accessories/hat'] };
  const face = nineAxisPreviewModes(doc)[0];
  assert.equal(face.scope.has('head_accessories/hat'), true); assert.equal(face.axes.plane, false);
});

function sparseCorrection(): any {
  const doc = fixture();
  doc.authoring.stage = 'jaw';
  doc.parameters[1] = { id: 'ParamAngleY', keys: [-25, 0, 25] };
  const face = doc.parts[0];
  doc.parts = [face];
  const carrier = { ...structuredClone(face), id: 'face/carrier' };
  const middle = { ...structuredClone(carrier), id: 'face/local-carrier', parent: carrier.id,
    keyforms: { '0': rest, '30': rest }, keyformsY: undefined, keyformsXY: undefined };
  const correction = { ...structuredClone(middle), id: 'face/right-correction', parent: middle.id,
    keyforms: { '0': rest, '30': rest.map(([x, y]) => [x + 1, y]) },
    keyformsXY: { '30,25': rest.map(([x, y]) => [x + 1, y]), '30,-25': rest.map(([x, y]) => [x + 1, y]) } };
  face.parent = correction.id;
  doc.deformers = [carrier, middle, correction];
  return doc;
}

test('a sparse correction inherits completed carrier directions without relocking the face plane', () => {
  const doc = sparseCorrection(), before = JSON.stringify(doc), face = nineAxisPreviewModes(doc)[0];
  assert.deepEqual(face.axes.x.keys, [-30, 0, 30]);
  assert.deepEqual(face.axes.y.keys, [-25, 0, 25]);
  assert.equal(face.axes.plane, true);
  assert.deepEqual([...evaluatePoints(doc, doc.parts[0], -30, 25)], rest.flat(), 'the absent left correction renders through its carrier');
  assert.equal(JSON.stringify(doc), before, 'preview readiness never fills author keyforms');
});

test('an incomplete root carrier cannot inherit readiness from its descendants', () => {
  const doc = sparseCorrection();
  delete doc.deformers[0].keyformsY['25'];
  assert.equal(nineAxisPreviewModes(doc)[0].axes.plane, false);
});

test('an explicitly invalid correction is not replaced by a valid inherited form', () => {
  const doc = sparseCorrection();
  doc.deformers[2].keyformsXY['-30,25'] = [[NaN, 0]];
  assert.equal(nineAxisPreviewModes(doc)[0].axes.plane, false);
});

test('newly made combinations become default once; saves preserve manual selection and removals fall back', () => {
  const doc = fixture(), modes = nineAxisPreviewModes(doc);
  let state = nextPreviewSelection(null, modes.map(mode => ({ ...mode, available: mode.id === 'face' })));
  assert.equal(state.level, 'face');
  state = nextPreviewSelection(state, modes.map(mode => ({ ...mode, available: mode.id !== 'accessory' })));
  assert.equal(state.level, 'hair');
  state.level = 'face';
  state = nextPreviewSelection(state, modes.map(mode => ({ ...mode, available: mode.id !== 'accessory' })));
  assert.equal(state.level, 'face', 'polling does not take away a manual choice');
  state = nextPreviewSelection(state, modes); assert.equal(state.level, 'accessory');
  state = nextPreviewSelection(state, modes.map(mode => ({ ...mode, available: mode.id !== 'accessory' })));
  assert.equal(state.level, 'hair');
  state = nextPreviewSelection(state, modes); assert.equal(state.level, 'accessory');
});

test('workflow Head preview adds declared diagonal roll and stays neutral for older models', async () => {
  const { HeadPreview } = await previewModule();
  const doc = fixture();
  doc.parameters.push({ id: 'ParamAngleZ', min: -15, max: 15 });
  doc.headRoll = { pivot: [5, 5], parts: [doc.parts[0].id] };
  const preview = Object.assign(Object.create(HeadPreview.prototype), {
    doc, current: { x: 1, y: 1 }, axes: nineAxisPreviewModes(doc)[0].axes,
  });
  const pose = () => { const { x, y, z } = preview.targetPose(); return { x, y, z }; };
  const neutralRoll = { x: 30, y: 25, z: 0 };
  assert.deepEqual(pose(), neutralRoll);
  doc.secondaryCoupling = { headXYToZ: .9 };
  for (let i = 0; i < 5; i++) assert.deepEqual(pose(), { ...neutralRoll, z: -13.5 });
  preview.current = { x: -1, y: 1 };
  assert.deepEqual(pose(), { ...neutralRoll, x: -30, z: 13.5 });
  preview.current = { x: .5, y: .5 };
  assert.ok(Math.abs(preview.targetPose().z + 5.482704) < 1e-6);
  preview.axes = { ...preview.axes, plane: false };
  preview.current = { x: .9, y: .65 };
  assert.deepEqual(pose(), { x: 27, y: 0, z: 0 });
});

test('workflow preview keeps its off-page pose, drives coupled roll and physics, and ignores A and D', async t => {
  const { HeadPreview } = await previewModule();
  const doc = fixture();
  doc.parameters = [
    { id: 'ParamAngleX', min: -30, max: 30, keys: [-30, 0, 30] },
    { id: 'ParamAngleY', min: -25, max: 25, keys: [-25, 0, 25] },
    { id: 'ParamAngleZ', min: -15, max: 15, keys: [-15, 0, 15] },
  ];
  doc.headRoll = { pivot: [5, 5], parts: doc.parts.map((p: {id: string}) => p.id) };
  doc.secondaryCoupling = { headXYToZ: .9 };
  doc.authoring.stage = 'head-pitch';
  for (const part of doc.parts) part.keyformsY = { '-25': rest, 25: rest };
  let frame: FrameRequestCallback | undefined, time = 0;
  const display = Object.assign(new EventTarget(), { hidden: false, activeElement: null, querySelector: () => null });
  for (const [key, value] of Object.entries({
    document: display, window: new EventTarget(), devicePixelRatio: 1, innerWidth: 800, innerHeight: 600,
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1; },
    cancelAnimationFrame: () => { frame = undefined; },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key));
  }
  const preview = new HeadPreview(), draws: any[] = [];
  const element = { dataset: {} as Record<string, string>, isConnected: true, querySelectorAll: () => [], querySelector: () => null };
  Object.assign(preview, { doc, element, label: { textContent: '' }, folder: 'fixture', epoch: 1, version: 'model:1:',
    canvasSize: { width: 400, height: 400 }, intersecting: true, available: true, view: { x: 0, y: 0, width: 10, height: 10 },
    renderer: { renderer: { setPixelRatio() {}, setSize() {} }, draw(...args: unknown[]) { draws.push(args); } } });
  preview.configureMode();
  const configs = [1, 2].map(scale => ({ version: 1, kind: 'physics', groups: [{
    id: 'g', name: 'Hair', inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 }, { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
    pendulum: [{ length: 3, mobility: .8, delay: 1, acceleration: 1 }],
    outputs: [{ id: 'swing', vertex: 1, scale, weight: 1 }],
    primitives: [{ type: 'sway', partId: 'hair/front', anchor: [5, 0], direction: [0, 1], fixedRatio: .2, segments: 1, maxAngle: 25 }],
  }] }));
  let version = 1, loads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('./studio-artifact')) {
      loads++;
      return Response.json(configs[version - 1]);
    }
    return Response.json({ nineAxis: { available: true, path: 'model', version: 1 },
      physics: { available: true, path: 'fixture/physics.json', version } });
  });
  await preview.update(element, 'fixture');
  const initial = preview.physics.evaluator();
  const dispatch = (type: string, props = {}) => display.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), props));
  const advance = () => { const next = frame; assert.ok(next); frame = undefined; next(time += 1000 / 60); };
  dispatch('pointermove', { pointerType: 'mouse', clientX: 790, clientY: 10, buttons: 0 }); advance();
  const x = element.dataset.angleX;
  assert.ok(Number(x) > 20);
  assert.notEqual(preview.physics.evaluator(), initial);
  assert.equal(draws.at(-1)[6].physics, preview.physics.evaluator());
  dispatch('pointerleave'); advance();
  assert.equal(element.dataset.angleX, x);
  const z = element.dataset.angleZ;
  assert.equal(Number(z), -13.5);
  assert.match(preview.label.textContent, /Z -13\.5/);
  for (const key of ['a', 'd']) {
    assert.equal(dispatch('keydown', { key }), true);
    assert.equal(dispatch('keyup', { key }), true);
  }
  for (let i = 0; frame && i < 600; i++) advance();
  assert.equal(frame, undefined);
  assert.equal(preview.physics.snapshot().settled, true);
  assert.equal(element.dataset.angleZ, z);
  preview.intersecting = false;
  dispatch('keydown', { key: 'a' });
  assert.equal(element.dataset.angleZ, z);
  assert.equal(frame, undefined);
  await preview.update(element, 'fixture');
  assert.equal(loads, 1);
  version = 2;
  await preview.update(element, 'fixture');
  assert.equal(loads, 2);
  assert.equal(preview.physics.document.groups[0].outputs[0].scale, 2);
});
