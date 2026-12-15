import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createVTubeMapper } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';

const { CameraFocus } = await import(new URL('../studio/camera-focus.js', import.meta.url).href);
const { NineAxisFollow, defaultTrackingInputs, pointerSignal } = await import(new URL('../studio/nine-axis-follow.js', import.meta.url).href);

test('shared framing eases for 260 ms across free, half and full presets, switches back to free on interrupt, and gates fit to free mode', () => {
  const home = { zoom: 2, pan: [-0.5, 0] }, halfTarget = { zoom: 8, pan: [0.5, 0.4] }, fullTarget = { zoom: 4, pan: [0, 0] };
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
  assert.deepEqual(interrupted.pan, [0, 0.2]);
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

function followFixture(t: TestContext) {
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
  const owner = {};
  let applied = 0;
  let lastParams: Record<string, number> = {};
  let blocked = false;
  const input = new NineAxisFollow({
    wake() {},
    blocked: () => blocked,
    apply: (params: Record<string, number>) => { applied++; lastParams = params; },
    clearRoll: () => { delete lastParams.ParamAngleZ; },
    createVTubeMapper,
  });
  input.configure(owner, true);
  const move = (x: number, y: number, extra = {}) => input.pointerMove({
    target: root, pointerType: 'mouse', buttons: 0, clientX: x, clientY: y, ...extra,
  });
  return { doc, root, win, input, move, owner, count: () => applied, params: () => lastParams, block: () => { blocked = true; } };
}

test('preset and custom mouse keep full horizontal tracking at intermediate pitch', () => {
  for (const x of [-1, 1]) for (const y of [-.5, .5]) {
    const inputs = defaultTrackingInputs(x, y, 0, true);
    for (const [Input, scale] of [['FaceAngleX', 30], ['EyeLeftX', 1], ['EyeRightX', 1]] as const) {
      assert.equal(inputs[Input], x * scale);
      assert.equal(pointerSignal([{ Input }], 'x', { x, y }), inputs[Input]);
    }
    assert.equal(inputs.FaceAngleY, y * 30);
  }
});

test('NineAxisFollow uses only the configured mouse mappings and freezes on pointer interruption', t => {
  const f = followFixture(t);
  f.move(968, 32);
  assert.equal(f.input.tick(0), false);
  f.input.setVTube({ ParameterSettings: [
    { Input: 'MousePositionX', OutputLive2D: 'ParamAngleX', InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -30, OutputRangeUpper: 30 },
    { Input: 'MousePositionY', OutputLive2D: 'ParamAngleY', InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -25, OutputRangeUpper: 25 },
  ] });
  // At intermediate pitch a full mouse X input still reaches the X endpoint.
  f.move(968, 216);
  assert.equal(f.count(), 0);
  assert.equal(f.input.tick(10), true);
  assert.equal(f.count(), 1);
  assert.ok(Math.abs(f.params().ParamAngleX - 30) < 1e-6);
  assert.ok(Math.abs(f.params().ParamAngleY - 12.5) < 1e-6);
  assert.equal(f.input.tick(20), false);
  // Pointerdown interrupts follow
  f.move(32, 400);
  f.doc.dispatchEvent(new Event('pointerdown'));
  assert.equal(f.input.tick(30), false);
});

test('independent head roll keeps manual Z while the mouse moves diagonally', t => {
  const f = followFixture(t);
  const settings = ['X', 'Y', 'Z'].map(axis => ({
    Input: axis === 'Z' ? 'FaceAngleZ' : 'MousePosition' + axis, OutputLive2D: 'ParamAngle' + axis,
    InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -30, OutputRangeUpper: 30,
  }));
  f.input.setVTube({ ParameterSettings: settings }, {
    version: 1, kind: 'parameters',
    parameters: settings.map(s => ({ id: s.OutputLive2D, min: -30, max: 30, default: 0 })),
    bindings: [{ id: 'headZ', source: 'head-z', mode: 'primary', axes: [{ parameterId: 'ParamAngleZ', keys: [-30, 0, 30] }],
      keyforms: { 0: 'negative', 1: 'rest', 2: 'positive' } }],
  });
  f.move(968, 32);
  assert.equal(f.input.tick(10), true);
  assert.deepEqual(f.params(), { ParamAngleX: 30, ParamAngleY: 30 });
});

test('mouse roll preview maps only head Z, drops it immediately and leaves the source intact', t => {
  const f = followFixture(t);
  const mapping = { ParameterSettings: [
    { Input: 'MousePositionX', OutputLive2D: 'ParamAngleX', InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -30, OutputRangeUpper: 30 },
    { Input: 'FaceAngleZ', OutputLive2D: 'ParamAngleZ', InputRangeLower: -30, InputRangeUpper: 30, OutputRangeLower: -30, OutputRangeUpper: 30 },
    { Input: 'FaceAngleZ', OutputLive2D: 'ParamBodyAngleZ', InputRangeLower: -30, InputRangeUpper: 30, OutputRangeLower: -10, OutputRangeUpper: 10 },
  ] };
  const model = {
    version: 1, kind: 'parameters',
    parameters: mapping.ParameterSettings.map(s => ({ id: s.OutputLive2D, min: -30, max: 30, default: 0 })),
    bindings: [{ id: 'headZ', source: 'head-z', mode: 'primary', axes: [{ parameterId: 'ParamAngleZ', keys: [-30, 0, 30] }],
      keyforms: { 0: 'negative', 1: 'rest', 2: 'positive' } }],
  };
  const before = structuredClone({ mapping, model });
  f.input.setVTube(mapping, model);
  f.input.setRollPreview(true);
  f.move(968, 32);
  f.input.tick(10);
  assert.deepEqual(f.params(), { ParamAngleX: 30, ParamAngleZ: -15 });
  f.move(968, 400);
  f.input.tick(20);
  assert.equal(f.params().ParamAngleZ, 0);
  f.move(32, 32);
  f.input.tick(30);
  assert.deepEqual(f.params(), { ParamAngleX: -30, ParamAngleZ: 15 });
  f.doc.dispatchEvent(new Event('pointerdown'));
  f.input.setRollPreview(false);
  assert.deepEqual(f.params(), { ParamAngleX: -30 });
  f.input.setRollPreview(true);
  f.input.setVTube(mapping, model);
  f.move(968, 32);
  f.input.tick(40);
  assert.deepEqual(f.params(), { ParamAngleX: 30 });
  assert.deepEqual({ mapping, model }, before);
  f.input.setVTube({ ParameterSettings: [] }, model);
  f.input.setRollPreview(true);
  assert.equal(f.input.rollPreview, false);
});

test('NineAxisFollow drives forward and reverse bindings through standard .vtube.json ParameterSettings', t => {
  const f = followFixture(t);
  f.input.setVTube({
    Version: '1.0',
    Name: 'ReverseBody',
    ParameterSettings: [
      {
        Input: 'FaceAngleX',
        OutputLive2D: 'ParamAngleX',
        InputRangeLower: -30,
        InputRangeUpper: 30,
        OutputRangeLower: -30,
        OutputRangeUpper: 30,
        ClampInput: true,
        ClampOutput: true,
        Smoothing: 0,
      },
      {
        Input: 'FaceAngleX',
        OutputLive2D: 'ParamBodyAngleX',
        InputRangeLower: -30,
        InputRangeUpper: 30,
        OutputRangeLower: 10,
        OutputRangeUpper: -10,
        ClampInput: true,
        ClampOutput: true,
        Smoothing: 0,
      },
    ],
  });
  f.move(968, 400); // FaceAngleX = +30 -> ParamAngleX = +30, reverse ParamBodyAngleX = -10
  assert.equal(f.input.tick(16), true);
  assert.ok(Math.abs(f.params().ParamAngleX - 30) < 1e-6);
  assert.ok(Math.abs(f.params().ParamBodyAngleX - (-10)) < 1e-6);

  f.move(32, 400); // FaceAngleX = -30 -> ParamAngleX = -30, reverse ParamBodyAngleX = +10
  assert.equal(f.input.tick(32), true);
  assert.ok(Math.abs(f.params().ParamAngleX - (-30)) < 1e-6);
  assert.ok(Math.abs(f.params().ParamBodyAngleX - 10) < 1e-6);
});

test('mapped follow freezes across interruption and resumes smoothing from the displayed value', t => {
  const f = followFixture(t);
  f.input.setVTube({ ParameterSettings: [{
    Input: 'FaceAngleX', OutputLive2D: 'ParamAngleX', InputRangeLower: -30, InputRangeUpper: 30,
    OutputRangeLower: -30, OutputRangeUpper: 30, Smoothing: 24,
  }] });
  f.move(500, 400);
  f.input.tick(0);
  f.move(968, 400);
  f.input.tick(16);
  const before = f.params().ParamAngleX;
  assert.ok(before > 0 && before < 10);
  f.doc.dispatchEvent(new Event('pointerdown'));
  assert.equal(f.input.pending, false);
  assert.equal(f.input.tick(200), false);
  f.move(32, 400);
  f.input.tick(216);
  assert.ok(f.params().ParamAngleX > -10 && f.params().ParamAngleX < before);
});

test('NineAxisFollow feeds pointer gaze into both EyeLeftX/Y and EyeRightX/Y tracking channels', t => {
  const f = followFixture(t);
  f.input.setVTube({
    ParameterSettings: [
      { Input: 'EyeLeftX', OutputLive2D: 'ParamEyeBallX', InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -1, OutputRangeUpper: 1, Smoothing: 0 },
      { Input: 'EyeRightY', OutputLive2D: 'ParamEyeBallY', InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -1, OutputRangeUpper: 1, Smoothing: 0 },
    ],
  });
  f.move(968, 24);
  assert.equal(f.input.tick(16), true);
  assert.ok(f.params().ParamEyeBallX > 0.7);
  assert.ok(f.params().ParamEyeBallY > 0.7);
});
