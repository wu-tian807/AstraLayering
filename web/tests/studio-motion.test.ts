import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createVTubeMapper } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';

const { CameraFocus } = await import(new URL('../studio/camera-focus.js', import.meta.url).href);
const { buildParameterCatalog } = await import(new URL('../studio/deformer/parameter-catalog.js', import.meta.url).href);
const { activeParameterRange, blinkParameterValue, NineAxisFollow, nineAxisPresetEntries, pointerSignal, previewInputs } = await import(new URL('../studio/nine-axis-follow.js', import.meta.url).href);

test('workflow half-body framing uses the Studio waist and headroom', async () => {
  const { artworkHalfBodyRect } = await import(new URL('../../.agents/skills/live2d-maker/shared/deformer/preview-frame.js', import.meta.url).href);
  const source = { contentBounds: { x: 50, y: 100, width: 400, height: 1000 } };
  const rect = artworkHalfBodyRect(source);
  assert.equal(rect.y, -35);
  assert.equal(rect.x + rect.width / 2, 250);
  assert.equal(rect.y + rect.height, 550);
  const largeHead = artworkHalfBodyRect(source, 610);
  assert.ok(largeHead.y + largeHead.height > 610 && largeHead.y + largeHead.height < 1100);
});

test('progress previews restrict mouse input to authored body axes or eyes, including legacy physics-driven axes', () => {
  const ids = ['ParamAngleX', 'ParamAngleY', 'ParamBodyAngleX', 'ParamBodyPosX', 'ParamEyeBallX', 'ParamEyeLOpen', 'ParamEyeROpen'];
  const all = [...ids, 'ParamBodyAngleY', 'ParamBodyInputX', 'ParamEyeBallY', 'ParamBodyAngleZ', 'ParamBodyInputZ'];
  const catalog = (withPhysics: boolean) => buildParameterCatalog({
    parameters: {
      version: 2, kind: 'parameters',
      parameters: all.map(id => ({ id, min: -1, default: 0, max: 1, kind: 'ordinary' })),
      objects: Object.fromEntries(ids.map(parameterId => [parameterId, { grid: {
        source: 'poses', axes: [{ parameterId, keys: [-1, 0, 1] }], keyforms: { 0: 'low', 1: 'rest', 2: 'high' },
      } }])),
    },
    physics: withPhysics ? { groups: [{ inputs: [{ param: 'ParamBodyInputZ', type: 'angle' }],
      outputs: [{ param: 'ParamBodyAngleZ' }] }] } : undefined,
  });
  assert.deepEqual([...previewInputs('body-nine-axis', catalog(false)).keys()], ['ParamBodyAngleX']);
  ids.push('ParamBodyAngleY', 'ParamBodyAngleZ');
  const { byId } = catalog(true);
  const body = () => previewInputs('body-nine-axis', { byId });
  assert.deepEqual([...body()], [
    ['ParamBodyAngleX', {control:'X',axis:'x'}],
    ['ParamBodyAngleY', {control:'Y',axis:'y'}],
    ['ParamBodyInputZ', {control:'Z',axis:'x'}],
  ]);
  assert.deepEqual([...previewInputs('facial-rig', {byId})], [
    ['ParamEyeBallX', {control:'gaze',axis:'x'}],
    ['ParamEyeLOpen', {control:'blink',axis:null}],
    ['ParamEyeROpen', {control:'blink',axis:null}],
  ]);
  const hostCatalog = buildParameterCatalog({
    parameters: { version: 2, kind: 'parameters', objects: {},
      parameters: [{ kind: 'ordinary', id: 'ParamAngleX', min: -30, max: 30, default: 0 }] },
    vtube: {
      ParameterSettings: [],
      ModelPositionMovement: { Use: true, X: -2, Y: 0, Z: 0, SmoothingX: 20, SmoothingY: 0, SmoothingZ: 0 },
    },
  });
  assert.ok(hostCatalog.signals.has('FacePositionX'));
  assert.equal(pointerSignal([], 'x', { x: 0.5, y: 0 }, false, 'FacePositionX'), 5);
});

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
  focus.configure(scene, { half: () => halfRect, full: () => fullRect }, true);
  assert.equal(focus.mode, 'free', 'a rig refresh preserves manual framing');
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
  preference.matches = false;
  focus.configure('next', { full: () => fullRect }, true);
  assert.equal(focus.moving, false);
  assert.deepEqual(focus.position(), fullTarget);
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
  let applied = 0;
  let lastParams: Record<string, number> = {};
  let blocked = false;
  const input = new NineAxisFollow({
    wake() {},
    blocked: () => blocked,
    apply: (params: Record<string, number>) => { applied++; lastParams = params; },
  });
  t.after(() => input.dispose());
  const configure = (ids: string[], outputs: string[] = [], groups?: { inputs: { param: string; type?: string }[]; outputs: { param: string }[] }[]) => {
    const parameters = ids.map(id => ({
      id, kind: 'ordinary', min: -30, max: 30, default: 0,
      ...(id === 'ParamAngleY' ? { min: -15, max: 25, default: 5 } : {}),
    }));
    input.configure(buildParameterCatalog({
      parameters: { version: 2, kind: 'parameters', parameters, objects: {} },
      physics: { groups: groups ?? [{ inputs: [], outputs: outputs.map(param => ({ param })) }] },
    }));
  };
  const settle = () => {
    for (let i = 0; input.pending && i < 120; i++) input.tick(i * 1000 / 60);
    assert.equal(input.pending, false);
    return lastParams;
  };
  const move = (x: number, y: number, extra = {}) => input.pointerMove({
    target: root, pointerType: 'mouse', buttons: 0, clientX: x, clientY: y, ...extra,
  });
  return { doc, root, win, input, move, configure, settle, count: () => applied, params: () => lastParams, block: () => { blocked = true; } };
}

test('flow preview follows actual model ranges without a tracking file and leaves Z independent', t => {
  const f = followFixture(t);
  f.move(968, 32);
  assert.equal(f.input.tick(0), false);
  f.configure(['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleZ']);
  f.move(968, 216);
  assert.deepEqual(f.settle(), { ParamAngleX: 30, ParamAngleY: 15 });
  f.move(32, 584);
  assert.deepEqual(f.settle(), { ParamAngleX: -30, ParamAngleY: -5 });
  f.move(500, 400);
  assert.deepEqual(f.settle(), { ParamAngleX: 0, ParamAngleY: 5 });
});

test('changing snapshots routes through physics-derived drivers and keeps ordinary pitch available', t => {
  const f = followFixture(t);
  f.configure(['ParamAngleX', 'ParamAngleY']);
  f.move(968, 32);
  f.input.tick(10);
  f.configure(
    ['ParamAngleX', 'ParamAngleY', 'ParamHeadInputX', 'ParamBodyInputX',
      'ParamBodyAngleX', 'ParamBodyPosX', 'ParamBodyPosInputX', 'ParamEyeBallX', 'ParamEyeBallY'],
    [],
    [
      { inputs: [{ param: 'ParamHeadInputX', type: 'angle' }], outputs: [{ param: 'ParamAngleX' }] },
      { inputs: [{ param: 'ParamBodyInputX', type: 'angle' }], outputs: [{ param: 'ParamBodyAngleX' }] },
      { inputs: [{ param: 'ParamBodyPosInputX', type: 'angle' }], outputs: [{ param: 'ParamBodyPosX' }] },
      { inputs: [], outputs: [{ param: 'ParamEyeBallX' }] },
    ],
  );
  assert.equal(f.input.pending, false, 'discard the previous target on a snapshot change');
  f.move(32, 32);
  assert.deepEqual(f.settle(), {
    ParamAngleY: 25, ParamHeadInputX: -30, ParamBodyInputX: -30, ParamBodyPosInputX: -30,
    ParamEyeBallY: 30,
  });
});

test('pointer interruption, blocked controls and disposal stop inline follow', t => {
  const f = followFixture(t);
  f.configure(['ParamAngleX']);
  f.move(968, 400, { pointerType: 'touch' });
  assert.equal(f.input.pending, false);
  f.move(968, 400);
  f.doc.dispatchEvent(new Event('pointerdown'));
  assert.equal(f.input.tick(30), false);
  f.move(32, 400);
  f.block();
  assert.equal(f.input.tick(40), false);
  f.input.dispose();
  assert.equal(f.input.pending, false);
  assert.equal(f.count(), 0);
});

test('explicit tracking signals retain full horizontal input at intermediate pitch', () => {
  for (const x of [-1, 1]) for (const y of [-.5, .5]) {
    for (const [Input, scale] of [['FaceAngleX', 30], ['EyeLeftX', 1], ['EyeRightX', 1]] as const) {
      assert.equal(pointerSignal([{ Input }], 'x', { x, y }), x * scale);
    }
    assert.equal(pointerSignal([{ Input: 'FaceAngleY' }], 'y', { x, y }), y * 30);
    assert.equal(pointerSignal([{ Input: 'FacePositionZ' }], 'y', { x, y }, true), -y * 10);
  }
});

test('explicit FaceAngleX signal drives forward and reverse bindings through ParameterSettings', () => {
  const mapper = createVTubeMapper({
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
  for (const x of [-1, 1]) {
    const FaceAngleX = pointerSignal([{ Input: 'FaceAngleX' }], 'x', { x, y: 0 });
    assert.deepEqual(mapper.map({ FaceAngleX }), { ParamAngleX: x * 30, ParamBodyAngleX: x * -10 });
  }
});

test('direct follow freezes across interruption and resumes smoothing from the displayed value', t => {
  const f = followFixture(t);
  f.configure(['ParamAngleX']);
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

test('mouse follow constrains parameters to primary outOfRange:disable spans without hiding partially authored rigs', t => {
  const f = followFixture(t);
  const parameters = [
    { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
    { id: 'ParamAngleY', min: -25, max: 25, default: 0 },
  ];
  const singleAxisCatalog = buildParameterCatalog({
    parameters: { version: 1, kind: 'parameters',
      parameters,
      bindings: [{
        id: 'HeadXY',
        source: 'HeadXY',
        mode: 'primary',
        axes: [
          { parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'disable' },
          { parameterId: 'ParamAngleY', keys: [0], interpolation: 'linear', outOfRange: 'disable' },
        ],
        keyforms: { '0,0': 'left', '1,0': 'rest', '2,0': 'right' },
      }],
    },
  });
  assert.deepEqual(activeParameterRange(singleAxisCatalog.byId.get('ParamAngleY')), {
    id: 'ParamAngleY', min: 0, max: 0, default: 0,
  });
  assert.deepEqual([...nineAxisPresetEntries(singleAxisCatalog).keys()], ['ParamAngleX']);
  f.input.configure(singleAxisCatalog);
  f.move(968, 32);
  assert.deepEqual(f.settle(), { ParamAngleX: 30 });
  // Even if explicitly included in entries, a zero-span disable axis stays pinned to 0.
  f.input.configure(singleAxisCatalog, new Map([['ParamAngleX', { axis: 'x' }], ['ParamAngleY', { axis: 'y' }]]));
  f.move(968, 32);
  assert.deepEqual(f.settle(), { ParamAngleX: 30, ParamAngleY: 0 });

  // Half-authored pitch (down only) follows negative Y and clamps positive Y at rest (0).
  const halfPitchCatalog = buildParameterCatalog({
    parameters: { version: 1, kind: 'parameters',
      parameters,
      bindings: [
        {
          id: 'HeadXY',
          source: 'HeadXY',
          mode: 'primary',
          axes: [
            { parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'disable' },
            { parameterId: 'ParamAngleY', keys: [-25, 0], interpolation: 'linear', outOfRange: 'disable' },
          ],
          keyforms: { '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down', '0,1': 'left', '1,1': 'rest', '2,1': 'right' },
        },
        // Blend bindings with outOfRange: 'disable' never hide targets and must not restrict follow.
        {
          id: 'HighlightBlend',
          source: 'HighlightBlend',
          mode: 'blend',
          axes: [{ parameterId: 'ParamAngleX', keys: [0, 10], interpolation: 'linear', outOfRange: 'disable' }],
          keyforms: { '0': 'rest', '1': 'on' },
        },
      ],
    },
  });
  assert.deepEqual([...nineAxisPresetEntries(halfPitchCatalog).keys()], ['ParamAngleX', 'ParamAngleY']);
  f.input.configure(halfPitchCatalog);
  f.move(968, 32);
  assert.deepEqual(f.settle(), { ParamAngleX: 30, ParamAngleY: 0 });
  f.move(32, 768);
  assert.deepEqual(f.settle(), { ParamAngleX: -30, ParamAngleY: -25 });

  // A narrower primary detail binding must not shrink a wider primary binding's active range.
  const multiPrimaryCatalog = buildParameterCatalog({
    parameters: { version: 1, kind: 'parameters',
      parameters,
      bindings: [
        {
          id: 'HeadXY',
          source: 'HeadXY',
          mode: 'primary',
          axes: [{ parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' }],
          keyforms: { '0': 'left', '1': 'rest', '2': 'right' },
        },
        {
          id: 'FrontNose',
          source: 'FrontNose',
          mode: 'primary',
          axes: [{ parameterId: 'ParamAngleX', keys: [-10, 0, 10], interpolation: 'linear', outOfRange: 'disable' }],
          keyforms: { '0': 'left', '1': 'rest', '2': 'right' },
        },
      ],
    },
  });
  assert.deepEqual(activeParameterRange(multiPrimaryCatalog.byId.get('ParamAngleX')), {
    id: 'ParamAngleX', min: -30, max: 30, default: 0,
  });
});

test('facial preview auto-blink stays inside primary outOfRange:disable spans', () => {
  const catalog = buildParameterCatalog({
    parameters: { version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamEyeLOpen', min: 0, max: 1.5, default: 1 },
        { id: 'ParamEyeROpen', min: 0, max: 1.5, default: 1 },
      ],
      bindings: [
        {
          id: 'EyeL',
          source: 'EyeL',
          mode: 'primary',
          axes: [{ parameterId: 'ParamEyeLOpen', keys: [0.2, 1], interpolation: 'linear', outOfRange: 'disable' }],
          keyforms: { '0': 'squint', '1': 'rest' },
        },
        {
          id: 'EyeR',
          source: 'EyeR',
          mode: 'primary',
          axes: [{ parameterId: 'ParamEyeROpen', keys: [1, 1.5], interpolation: 'linear', outOfRange: 'disable' }],
          keyforms: { '0': 'rest', '1': 'wide' },
        },
      ],
    },
  });
  const inputs = previewInputs('facial-rig', catalog);
  assert.deepEqual([...inputs.keys()], ['ParamEyeLOpen', 'ParamEyeROpen']);
  assert.equal(blinkParameterValue(catalog.byId.get('ParamEyeLOpen'), 1), 0.2);
  assert.equal(blinkParameterValue(catalog.byId.get('ParamEyeLOpen'), 0.5), 0.6);
  assert.equal(blinkParameterValue(catalog.byId.get('ParamEyeROpen'), 1), 1);
});
