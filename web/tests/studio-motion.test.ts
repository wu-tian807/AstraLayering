import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { headSideLimit } from '../head-motion.js';
import { evaluateBodyCoupledPose, validateBodyNineAxis, type BodyCoupledPose, type BodyPose } from
  '../../.agents/skills/live2d-maker/shared/body-nine-axis-model.js';
import { evaluateHeadCoupledPose, type HeadPose } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';

const { CameraFocus } = await import(new URL('../studio/camera-focus.js', import.meta.url).href);
const { NineAxisFollow } = await import(new URL('../studio/nine-axis-follow.js', import.meta.url).href);

test('shared focus eases for 260 ms, interrupts at the current camera and restores the original home', () => {
  const home = { zoom: 2, pan: [-.5, 0] }, target = { zoom: 8, pan: [.5, .4] };
  const rect = { x: 1, y: 2, width: 50, height: 30 }, scene = Symbol();
  const stage = { ...home, source: {}, focusCamera: (bounds: typeof rect) => {
    assert.deepEqual(bounds, rect);
    return target;
  }};
  let pressed: string | undefined;
  const button = { textContent: '', setAttribute(_: string, value: string) { pressed = value; },
    removeAttribute() { pressed = undefined; } };
  const preference = { matches: false };
  const focus = new CameraFocus(stage, button, () => {}, preference);
  focus.configure(scene, () => rect);
  assert.equal(button.textContent, '聚焦头部');
  assert.equal(pressed, 'false');
  focus.toggle();
  assert.equal(pressed, 'true');
  assert.equal(button.textContent, '退出聚焦');
  focus.tick(10);
  assert.deepEqual(focus.position(), home);
  focus.tick(140);
  const interrupted = focus.position();
  assert.ok(Math.abs(interrupted.zoom - 4) < 1e-12);
  assert.deepEqual(interrupted.pan, [0, .2]);
  focus.interrupt();
  assert.equal(focus.tick(270), false);
  assert.deepEqual(focus.position(), interrupted);
  focus.toggle();
  focus.tick(300);
  assert.equal(focus.tick(559), true);
  assert.equal(focus.moving, true);
  focus.tick(560);
  assert.deepEqual(focus.position(), home);
  assert.equal(focus.moving, false);
  preference.matches = true;
  focus.toggle();
  assert.deepEqual(focus.position(), target);
  focus.configure(scene, null);
  assert.deepEqual(focus.position(), home);
  assert.equal(button.textContent, '适应');
  assert.equal(pressed, undefined);
  focus.toggle();
  assert.deepEqual(focus.position(), { zoom: 1, pan: [0, 0] });
});

function followFixture(t: TestContext, coupled: boolean, evaluateHead?: (pose: HeadPose, xy: Partial<HeadPose> | undefined, delta: number) => HeadPose) {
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
      { id: 'head', pose: values.head, axes: { x: head, y: head, plane: true }, roll: { min: -12, max: 12 },
        evaluate: evaluateHead && ((xy: Partial<HeadPose> | undefined, delta: number) => evaluateHead(values.head, xy, delta)) },
      ...(coupled ? [{ id: 'body', pose: values.body, axes: { x: { min: 0, max: 0 }, y: body, plane: true }, roll: body }] : []),
    ],
    apply: (pose: Partial<typeof values>) => { applied++; Object.assign(values, pose); },
  });
  input.configure('physics', owner, true);
  const move = (x: number, y: number, extra = {}) => input.pointerMove({ target: root,
    pointerType: 'mouse', buttons: 0, clientX: x, clientY: y, ...extra });
  const press = (key: string, extra = {}) => {
    let consumed = false;
    input.keyDown({ key, shiftKey: false, preventDefault() { consumed = true; }, ...extra });
    return consumed;
  };
  return { doc, root, win, values, input, move, press, owner, count: () => applied, block: () => { blocked = true; } };
}

for (const coupled of [false, true]) {
  test(`shared follow coalesces viewport input, slides smoothly along boundary and freezes on interruption (coupled: ${coupled})`, t => {
    const { doc, root, win, values, input, move, owner, count, press } = followFixture(t, coupled);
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
      () => input.configure('nine-axis', owner, true),
      () => input.configure('physics', owner, false),
    ]) {
      doc.hidden = false;
      doc.querySelector = () => null;
      win.dispatchEvent(new Event('focus'));
      input.configure('physics', owner, true);
      move(500, 400);
      assert.equal(press('d'), true);
      interrupt();
      assert.equal(input.pending, false);
      assert.equal(input.tick(80), false);
      assert.deepEqual(values, held);
    }
    move(500, 400);
    assert.equal(input.tick(96), false, 'unchecked follow ignores the pointer');
  });
}

test('head follow uses the driver for diagonal roll, shortcuts and immediate coupling refresh', t => {
  const axis = { min: -30, max: 30 };
  const ranges = { x: axis, y: axis, z: { min: -12, max: 12 } };
  const options = { ranges, headXYToZ: .5, secondaryCoupling: true };
  let baseRoll = 0;
  const { input, values, move, press } = followFixture(t, false, (current, xy, delta) => {
    baseRoll += delta;
    return evaluateHeadCoupledPose(undefined, { ...(xy ?? current), z: baseRoll }, options);
  });
  move(995, 20);
  assert.equal(input.tick(100), true);
  assert.deepEqual(values.head, { x: 30, y: 30, z: -6 });
  for (let i = 1; i < 4; i++) {
    move(995, 20);
    assert.equal(input.tick(100 + i * 16), false);
    assert.equal(baseRoll, 0);
  }
  assert.equal(press('d'), true);
  input.keyUp({ key: 'd' });
  assert.equal(input.tick(164), true);
  assert.deepEqual(values.head, { x: 30, y: 30, z: -5 });
  assert.equal(baseRoll, 1);
  options.secondaryCoupling = false;
  input.refreshCoupling();
  assert.deepEqual(values.head, { x: 30, y: 30, z: 1 });
  options.secondaryCoupling = true;
  input.refreshCoupling();
  assert.deepEqual(values.head, { x: 30, y: 30, z: -5 });
  move(5, 20);
  assert.equal(input.tick(180), true);
  assert.deepEqual(values.head, { x: -30, y: 30, z: 7 });
  assert.equal(baseRoll, 1);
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
  const model = validateBodyNineAxis({
    version: 2, kind: 'body-nine-axis', levels: [{ id: 'body', includes: ['body'] }], deformers: [],
    parts: [{ id: 'torso', texture: 'layers/torso.png', level: 'body', bbox: [0, 0, 20, 20], textureBounds: [0, 0, 20, 20], cols: 1, rows: 1,
      keyforms: { 0: rest, ...forms }, keyformsY: forms, keyformsZ: forms }],
    parameters: ['X', 'Y', 'Z'].map(axis => ({ id: 'ParamBodyAngle' + axis, min: -10, max: 10, keys: [-10, 0, 10] })),
    headCoupling: { gain: { x: .8, y: .3, z: .6 }, lagMs: 40 },
    secondaryCoupling: { headXYToZ: .4, bodyXToZ: { gain: .25, lagMs: 200 } },
  });
  const stop = { x: 0, y: 0, z: 0 };
  const values = { head: stop, body: stop, channels: { inducedHeadZ: 0, bodyZPrimary: 0, bodyZSecondary: 0 } };
  const options = { coupleHead: true, secondaryCoupling: true };
  const headInput = { ...stop };
  const pose = () => evaluateBodyCoupledPose(model, undefined, { head: headInput }, options);
  const input = new NineAxisFollow({ wake() {}, blocked: () => false,
    read: () => [{ id: 'body', pose: values.body, channels: values.channels, bodyZ: { min: -10, max: 10 },
      axes: { x: { min: -30, max: 30 }, y: { min: -25, max: 25 }, plane: true }, roll: { min: -15, max: 15 },
      evaluate(xy: Partial<BodyPose> | undefined, delta: number, bodyXY: BodyPose): BodyCoupledPose {
        Object.assign(headInput, xy);
        headInput.z += delta;
        return evaluateBodyCoupledPose(model, undefined, { head: headInput, ...(xy ? {} : { x: bodyXY.x, y: bodyXY.y }) }, options);
      },
    }],
    apply: (patch: Partial<typeof values>) => Object.assign(values, patch),
  });
  input.configure('body-nine-axis', {}, true);
  const move = (x: number, y: number) => input.pointerMove({ target: root, pointerType: 'mouse', buttons: 0, clientX: x, clientY: y });
  const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' vs ' + expected);

  move(995, 20);
  assert.equal(input.tick(100), true);
  const target = pose();
  assert.deepEqual(values.head, target.head);
  const primaryStep = 1 - Math.exp(-16 / 40), secondaryStep = 1 - Math.exp(-16 / 200);
  close(values.body.x, target.x * primaryStep);
  close(values.body.y, target.y * primaryStep);
  close(values.channels.bodyZPrimary, target.channels.bodyZPrimary * primaryStep);
  close(values.channels.bodyZSecondary, target.channels.bodyZSecondary * secondaryStep);
  close(values.body.z, values.channels.bodyZPrimary + values.channels.bodyZSecondary);

  let now = 100;
  const finish = () => { for (let i = 0; i < 120 && input.pending; i++) input.tick(now += 16); };
  finish();
  assert.equal(input.pending, false);
  assert.deepEqual(values.body, { x: target.x, y: target.y, z: target.z });
  assert.deepEqual(values.channels, target.channels);
  options.secondaryCoupling = false;
  input.refreshCoupling();
  assert.deepEqual(values.head, pose().head);
  assert.equal(values.body.z, pose().z);
  assert.equal(values.channels.bodyZSecondary, 0);
  options.secondaryCoupling = true;
  input.refreshCoupling();

  input.keyDown({ key: 'd', preventDefault() {} });
  input.keyUp({ key: 'd' });
  input.tick(now += 16);
  finish();
  assert.equal(headInput.z, 1);
  assert.deepEqual([values.body.x, values.body.y], [target.x, target.y]);
  assert.equal(values.body.z, pose().z);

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

test('shared roll applies the same tap and hold to all authored Z ranges and stops in controls', t => {
  const { input, values, press, block } = followFixture(t, true);
  assert.equal(press('d', { ctrlKey: true }), false);
  assert.equal(press('d', { target: { isContentEditable: true } }), false);
  assert.equal(press('A'), true);
  input.keyUp({ key: 'a' });
  input.tick(0);
  assert.deepEqual([values.head.z, values.body.z], [-1, -1]);
  assert.equal(press('D', { shiftKey: true }), true);
  input.tick(10);
  assert.deepEqual([values.head.z, values.body.z], [4, 4]);
  assert.equal(press('d', { repeat: true }), true);
  input.tick(60);
  assert.deepEqual([values.head.z, values.body.z], [7.6, 7.6]);
  input.tick(110);
  assert.deepEqual([values.head.z, values.body.z], [11.2, 10]);
  block();
  assert.equal(input.tick(160), false);
  assert.equal(input.pending, false);
  assert.equal(press('d'), false);
  assert.deepEqual([values.head.z, values.body.z], [11.2, 10]);
});
