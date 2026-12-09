import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { headSideLimit } from '../head-motion.js';
import { evaluateBodyCoupledPose, settleBodyYSpring, validateBodyNineAxis, type BodyCoupledPose, type BodyPose } from
  '../../.agents/skills/live2d-maker/shared/body-nine-axis-model.js';
import { evaluateHeadCoupledPose, settleHeadZ, type HeadPose } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';

const { CameraFocus } = await import(new URL('../studio/camera-focus.js', import.meta.url).href);
const { NineAxisFollow } = await import(new URL('../studio/nine-axis-follow.js', import.meta.url).href);

test('shared framing eases for 260 ms across free, half and full presets, switches back to free on interrupt, and gates fit to free mode', () => {
  const home = { zoom: 2, pan: [-.5, 0] }, halfTarget = { zoom: 8, pan: [.5, .4] }, fullTarget = { zoom: 4, pan: [0, 0] };
  const halfRect = { x: 1, y: 2, width: 50, height: 30, anchorBottom: true, margin: 1 };
  const fullRect = { x: 0, y: 0, width: 100, height: 120, anchorBottom: false, margin: 1.05 };
  const scene = Symbol();
  const stage = { ...home, source: {}, focusCamera: (bounds: typeof halfRect | typeof fullRect) => (bounds === halfRect ? halfTarget : fullTarget) };
  const makeButton = (framing?: string) => {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    return {
      dataset: framing ? { framing } : {},
      hidden: false,
      disabled: false,
      classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)), has: (name: string) => classes.has(name) },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k),
    };
  };
  const buttons = [makeButton('free'), makeButton('half'), makeButton('full')];
  const container = { querySelectorAll: () => buttons };
  const fitButton = makeButton();
  const preference = { matches: false };
  const focus = new CameraFocus(stage, container, fitButton, () => {}, preference);
  focus.configure(scene, { half: () => halfRect, full: () => fullRect });
  assert.equal(focus.mode, 'free');
  assert.equal(fitButton.hidden, false);
  assert.equal(fitButton.disabled, false);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
  focus.select('half');
  assert.equal(focus.mode, 'half');
  assert.equal(fitButton.hidden, true);
  assert.equal(fitButton.disabled, true);
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'true');
  focus.tick(10);
  assert.deepEqual(focus.position(), home);
  focus.tick(140);
  const interrupted = focus.position();
  assert.ok(Math.abs(interrupted.zoom - 4) < 1e-12);
  assert.deepEqual(interrupted.pan, [0, .2]);
  focus.interrupt(true);
  assert.equal(focus.mode, 'free');
  assert.equal(fitButton.hidden, false);
  assert.equal(focus.tick(270), false);
  assert.deepEqual(focus.position(), interrupted);
  focus.fit();
  focus.tick(300);
  assert.equal(focus.tick(559), true);
  assert.equal(focus.moving, true);
  focus.tick(560);
  assert.deepEqual(focus.position(), { zoom: 1, pan: [0, 0] });
  assert.equal(focus.moving, false);
  preference.matches = true;
  focus.select('full');
  assert.deepEqual(focus.position(), fullTarget);
  assert.equal(fitButton.hidden, true);
  focus.select('free');
  assert.equal(focus.mode, 'free');
  assert.equal(fitButton.hidden, false);
  assert.deepEqual(focus.position(), { zoom: 1, pan: [0, 0] });
});

function followFixture(t: TestContext, coupled: boolean, evaluateHead?: (xy?: Partial<HeadPose>) => HeadPose) {
  const root = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    documentElement: root,
    querySelector: (): object | null => null,
    hidden: false,
    activeElement: null,
  });
  const win = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
  for (const [name, value] of Object.entries({ document: doc, window: win })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name));
  }
  const owner = {}, values = { head: { x: 0, y: 0, z: 0 }, body: { x: 0, y: 0, z: 0 } };
  let applied = 0, blocked = false;
  const head = { min: -30, max: 30 }, body = { min: -10, max: 10 };
  const input = new NineAxisFollow({ wake() {}, blocked: () => blocked,
    read: () => [
      { id: 'head', pose: values.head, axes: { x: head, y: head, plane: true }, evaluate: evaluateHead },
      ...(coupled ? [{ id: 'body', pose: values.body, axes: { x: { min: 0, max: 0 }, y: body, plane: true } }] : []),
    ],
    apply: (pose: Partial<typeof values>) => { applied++; Object.assign(values, pose); },
  });
  input.configure(owner, true);
  const move = (x: number, y: number, extra = {}) => input.pointerMove({ target: root,
    pointerType: 'mouse', buttons: 0, clientX: x, clientY: y, ...extra });
  return { doc, root, win, values, input, move, owner, count: () => applied, block: () => { blocked = true; } };
}

for (const coupled of [false, true]) {
  test(`shared follow coalesces viewport input, slides smoothly along boundary and freezes on interruption (coupled: ${coupled})`, t => {
    const { doc, root, win, values, input, move, owner, count } = followFixture(t, coupled);
    move(80, 120);
    // Right edge inset (x = 1) at y = +0.5 -> clientY = 400 - 0.5 * (400 - 32) = 216
    move(990, 216);
    assert.equal(count(), 0);
    assert.equal(input.tick(10), true);
    assert.equal(count(), 1);
    assert.equal(values.head.x / 30, headSideLimit(values.head.y / 30));
    assert.equal(values.head.y, 15);
    if (coupled) assert.deepEqual(values.body, { x: 0, y: 5, z: 0 });
    move(999, 216);
    assert.equal(input.tick(20), false, 'outward travel beyond the inset holds the boundary');
    // Sliding vertically along the right edge tracks Y 1:1 along the curved limit without stalling.
    for (const [step, clientY, expectedY] of [[30, 124, 22.5], [40, 32, 30], [50, 584, -15], [60, 768, -30]] as const) {
      move(995, clientY);
      assert.equal(input.tick(step), true);
      assert.ok(Math.abs(values.head.y - expectedY) < 1e-9);
      assert.ok(Math.abs(values.head.x / 30 - headSideLimit(values.head.y / 30)) < 1e-12);
      if (coupled) assert.ok(Math.abs(values.body.y - expectedY / 3) < 1e-9);
    }
    const held = structuredClone(values);
    for (const interrupt of [
      () => root.dispatchEvent(new Event('mouseleave')),
      () => doc.dispatchEvent(new Event('pointerdown')),
      () => move(500, 400, { buttons: 1 }),
      () => { doc.querySelector = () => ({}); move(500, 400); },
      () => { win.dispatchEvent(new Event('blur')); move(500, 400); },
      () => { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); },
      () => input.configure({}, true),
      () => input.configure(owner, false),
    ]) {
      doc.hidden = false;
      doc.querySelector = () => null;
      win.dispatchEvent(new Event('focus'));
      input.configure(owner, true);
      move(500, 400);
      interrupt();
      assert.equal(input.pending, false);
      assert.equal(input.tick(80), false);
      assert.deepEqual(values, held);
    }
    move(500, 400);
    assert.equal(input.tick(96), false, 'unchecked follow ignores the pointer');
  });
}

test('head follow evaluates around its persistent offset and refreshes the same pointer', t => {
  const axis = { min: -30, max: 30 };
  const ranges = { x: axis, y: axis, z: { min: -12, max: 12 } };
  const options = { ranges, headXYToZ: .5, secondaryCoupling: true };
  const base = { x: -3, y: 0, z: 2 };
  let pointer = { x: 0, y: 0 };
  const { input, values, move, owner } = followFixture(t, false, xy => {
    if (xy) pointer = { x: xy.x ?? 0, y: xy.y ?? 0 };
    return evaluateHeadCoupledPose(undefined, { x: base.x + pointer.x, y: base.y + pointer.y, z: base.z }, options);
  });
  move(995, 20);
  assert.equal(input.tick(100), true);
  const diagonal = { x: 27, y: 30, z: 2 - (27 / 30) ** .65 * 6 };
  assert.deepEqual(values.head, diagonal);
  move(995, 20);
  assert.equal(input.tick(116), false);
  options.secondaryCoupling = false;
  input.refreshCoupling();
  assert.deepEqual(values.head, { ...diagonal, z: 2 });
  options.secondaryCoupling = true;
  input.refreshCoupling();
  assert.deepEqual(values.head, diagonal);
  assert.deepEqual(base, { x: -3, y: 0, z: 2 });
  input.configure(owner, false);
  values.head = { ...base };
  options.secondaryCoupling = false;
  input.refreshCoupling();
  assert.deepEqual(values.head, base, 'toggling coupling while follow is off preserves the manual pose');
});

test('head follow smoothly eases induced head Z when headLagMs is configured', t => {
  const root = new EventTarget();
  const doc = Object.assign(new EventTarget(), { documentElement: root, querySelector: () => null, hidden: false, activeElement: null });
  const win = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
  for (const [name, value] of Object.entries({ document: doc, window: win })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name));
  }
  const axis = { min: -30, max: 30 }, ranges = { x: axis, y: axis, z: { min: -15, max: 15 } };
  const values = { head: { x: 0, y: 0, z: 0 } };
  const input = new NineAxisFollow({
    wake() {},
    blocked: () => false,
    read: () => [{
      id: 'head', pose: values.head, axes: { x: axis, y: axis, plane: true },
      stepHeadZ: (current: number, target: number, elapsed: number) => settleHeadZ(current, target, elapsed, 80),
      evaluate: (xy?: Partial<HeadPose>) => evaluateHeadCoupledPose(undefined, { x: xy?.x ?? 0, y: xy?.y ?? 0, z: 0 },
        { ranges, headXYToZ: .8, curve: 1.2, secondaryCoupling: true }),
    }],
    apply: (patch: Partial<typeof values>) => Object.assign(values, patch),
  });
  input.configure({}, true);
  input.pointerMove({ target: root, pointerType: 'mouse', buttons: 0, clientX: 995, clientY: 20 });
  assert.equal(input.tick(100), true);
  assert.equal(values.head.x, 30);
  assert.equal(values.head.y, 30);
  assert.ok(values.head.z < 0 && values.head.z > -12, `head Z eases gradually toward -12 (got ${values.head.z})`);
  assert.equal(input.pending, true);
  let now = 100;
  for (let i = 0; i < 80 && input.pending; i++) input.tick(now += 16);
  assert.equal(input.pending, false);
  assert.equal(values.head.z, -12);
});

test('coupled follow uses separate declared lags, settles to the shared pose and freezes on interruption', t => {
  const root = new EventTarget();
  const doc = Object.assign(new EventTarget(), { documentElement: root, querySelector: () => null, hidden: false, activeElement: null });
  const win = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
  for (const [name, value] of Object.entries({ document: doc, window: win })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name));
  }
  const rest = [[0, 0], [20, 0], [0, 20], [20, 20]];
  const forms = { '-10': rest, 10: rest };
  const headDoc = {
    version: 2 as const, kind: 'head-nine-axis' as const, levels: [], deformers: [], parts: [],
    secondaryCoupling: { headXYToZ: .9 },
    parameters: [
      { id: 'ParamAngleX', min: -30, max: 30 },
      { id: 'ParamAngleY', min: -25, max: 25 },
      { id: 'ParamAngleZ', min: -15, max: 15 },
    ],
  };
  const model = validateBodyNineAxis({
    version: 2, kind: 'body-nine-axis', levels: [{ id: 'body', includes: ['body'] }], deformers: [],
    parts: [{ id: 'torso', texture: 'layers/torso.png', level: 'body', bbox: [0, 0, 20, 20], textureBounds: [0, 0, 20, 20], cols: 1, rows: 1,
      keyforms: { 0: rest, ...forms }, keyformsY: forms, keyformsZ: forms }],
    parameters: ['X', 'Y', 'Z'].map(axis => ({ id: 'ParamBodyAngle' + axis, min: -10, max: 10, keys: [-10, 0, 10] })),
    headCoupling: { gain: { x: .8, y: .3, z: .6 }, lagMs: 40 },
    yDynamics: { downMax: -3, upMax: 3, yDamping: .62 },
    secondaryCoupling: { bodyXToZ: { gain: .25, lagMs: 200 } },
  });
  const stop = { x: 0, y: 0, z: 0 };
  const values = { head: stop, body: stop, channels: { inducedHeadZ: 0, bodyZPrimary: 0, bodyZSecondary: 0 } };
  const options = { coupleHead: true, secondaryCoupling: true };
  const headInput = { ...stop, z: 1 };
  const pose = () => evaluateBodyCoupledPose(model, headDoc, { head: headInput }, options);
  const input = new NineAxisFollow({ wake() {}, blocked: () => false,
    read: () => [{ id: 'body', pose: values.body, channels: values.channels, bodyZ: { min: -10, max: 10 },
      stepBodyY: settleBodyYSpring,
      axes: { x: { min: -30, max: 30 }, y: { min: -25, max: 25 }, plane: true },
      evaluate(xy?: Partial<BodyPose>): BodyCoupledPose {
        Object.assign(headInput, xy);
        return pose();
      },
    }],
    apply: (patch: Partial<typeof values>) => Object.assign(values, patch),
  });
  input.configure({}, true);
  const move = (x: number, y: number) => input.pointerMove({ target: root, pointerType: 'mouse', buttons: 0, clientX: x, clientY: y });
  const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' vs ' + expected);

  move(995, 216);
  assert.equal(input.tick(100), true);
  const target = pose();
  close(target.channels.bodyZSecondary, .25);
  assert.deepEqual(values.head, target.head);
  const primaryStep = 1 - Math.exp(-(1000 / 60) / 40), secondaryStep = 1 - Math.exp(-(1000 / 60) / 200);
  close(values.body.x, target.x * primaryStep);
  assert.ok(values.body.y > 0 && values.body.y < target.y * primaryStep, 'body Y starts smoothly via 2nd-order spring');
  close(values.channels.bodyZPrimary, target.channels.bodyZPrimary * primaryStep);
  close(values.channels.bodyZSecondary, target.channels.bodyZSecondary * secondaryStep);
  close(values.body.z, values.channels.bodyZPrimary + values.channels.bodyZSecondary);

  let now = 100, peakY = values.body.y;
  const finish = () => {
    for (let i = 0; i < 120 && input.pending; i++) {
      input.tick(now += 16);
      peakY = Math.max(peakY, values.body.y);
    }
  };
  finish();
  assert.equal(input.pending, false);
  assert.ok(peakY > target.y + .05, `body Y spring overshoots gently before settling (peak ${peakY} vs target ${target.y})`);
  assert.deepEqual(values.body, { x: target.x, y: target.y, z: target.z });
  assert.deepEqual(values.channels, target.channels);
  options.secondaryCoupling = false;
  input.refreshCoupling();
  assert.deepEqual(values.head, pose().head);
  assert.equal(values.body.z, pose().z);
  assert.equal(values.channels.bodyZSecondary, 0);
  options.secondaryCoupling = true;
  input.refreshCoupling();
  values.body = { ...values.body, x: 0 };
  input.refreshCoupling({ headOnly: true });
  assert.equal(input.pending, false, 'head-only coupling refresh does not restart body X/Y tracking');
  assert.equal(values.body.x, 0);

  move(5, 780);
  assert.equal(input.tick(now + 16), true);
  assert.deepEqual(values.head, pose().head);
  assert.equal(headInput.z, 1);
  const held = structuredClone(values);
  root.dispatchEvent(new Event('mouseleave'));
  assert.equal(input.pending, false);
  assert.equal(input.tick(now + 32), false);
  assert.deepEqual(values, held);
});

test('follow ignores A and D and still stops when inputs are blocked', t => {
  const { input, values, doc, move, block } = followFixture(t, true);
  const pose = structuredClone(values);
  for (const key of ['a', 'd']) for (const type of ['keydown', 'keyup']) {
    const event = Object.assign(new Event(type, { cancelable: true }), { key });
    assert.equal(doc.dispatchEvent(event), true);
  }
  assert.equal(input.pending, false);
  assert.equal(input.tick(16), false);
  assert.deepEqual(values, pose);
  move(700, 200);
  assert.equal(input.pending, true);
  block();
  assert.equal(input.tick(32), false);
  assert.equal(input.pending, false);
  assert.deepEqual(values, pose);
});

test('opaque artwork bounds drive full and waist-up framing, including portrait resize and late rig data', async () => {
  const { computeAlphaBounds, artworkHalfBodyRect, artworkFullBodyRect } = await import(new URL('../studio/camera-focus.js', import.meta.url).href);
  const { LightingStage } = await import(new URL('../studio/renderer.js', import.meta.url).href);
  const w = 200, h = 300, rgba = new Uint8Array(w * h * 4);
  for (const [x, y] of [[61, 85], [140, 248]]) rgba[4 * (y * w + x) + 3] = 1;
  const source = { w, h, contentBounds: computeAlphaBounds(rgba, w, h) };
  assert.deepEqual(source.contentBounds, { x: 61, y: 85, width: 80, height: 164 });
  const stage = Object.assign(Object.create(LightingStage.prototype), { source, viewport: { width: 800, height: 500 }, zoom: 1, pan: [0, 0] });
  const camera = new CameraFocus(stage, null, null, () => {}, { matches: true });
  let waist = 165;
  const noRigHalf = artworkHalfBodyRect(source, {});
  assert.deepEqual(noRigHalf, artworkHalfBodyRect(source));
  assert.ok(noRigHalf.y < source.contentBounds.y, 'half-body framing reserves headroom above the artwork top');
  assert.ok(noRigHalf.y + noRigHalf.height < source.contentBounds.y + source.contentBounds.height * 0.55,
    'half-body framing without body rig stays waist-up instead of extending to thighs/knees');
  const half = () => artworkHalfBodyRect(source, { rig: { pelvis: [100, waist] } });
  const full = () => artworkFullBodyRect(source);
  assert.ok(full().y < source.contentBounds.y, 'full-body framing reserves top headroom above the artwork top');
  const presets = { half, full };
  camera.configure('A', presets);
  camera.select('full');
  assert.ok(stage.zoom > 1);
  camera.select('half');
  assert.ok(Math.abs(half().y - (85 - 80 * .30)) < 1e-8);
  const assertCrop = () => {
    const fit = Math.max(1.1, 1.1 * w / h * stage.viewport.height / stage.viewport.width);
    const visible = h * fit / stage.zoom;
    const center = h / 2 - stage.pan[1] * h / 2;
    assert.ok(Math.abs(center - visible / 2 - half().y) < 1e-8);
    assert.ok(Math.abs(center + visible / 2 - waist) < 1e-8);
  };
  assertCrop();
  const wideZoom = stage.zoom;
  stage.viewport = { width: 140, height: 720 };
  stage.viewportChanged();
  assert.notEqual(stage.zoom, wideZoom);
  assertCrop();
  waist = 173;
  camera.configure('A', presets);
  assertCrop();
  camera.interrupt(true);
  const free = camera.position();
  waist = 155;
  stage.viewportChanged();
  assert.deepEqual(camera.position(), free);
});

test('head base and pointer combine inside the authored cross or curved plane and reproject on level changes', async () => {
  const { HeadPoseState, pointerAngles } = await import('../head-motion.js');
  const axis = { min: -30, max: 30 }, plane = { x: axis, y: axis, plane: true }, cross = { ...plane, plane: false };
  const motion = new HeadPoseState();
  motion.basePose = { x: 24, y: 0, z: 8 };
  assert.deepEqual(motion.combined(cross, { x: 0, y: 30 }), { x: 0, y: 30 });
  assert.deepEqual(motion.combined(plane, { x: 6, y: 15 }), { x: 15, y: 15 });
  motion.constrain({ ...cross, x: { min: 0, max: 0 } }, 0);
  assert.deepEqual(motion.basePose, { x: 0, y: 0, z: 0 });
  assert.deepEqual(motion.pointerXY, { x: 0, y: 15 });
  assert.deepEqual(motion.pose, { x: 0, y: 15, z: 0 });
  assert.deepEqual(pointerAngles({ x: .9, y: .65 }, cross), { x: 27, y: 0 });
});
