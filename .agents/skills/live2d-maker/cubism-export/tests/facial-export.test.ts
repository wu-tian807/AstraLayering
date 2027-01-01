import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { managedTask } from '../../shared/tests/managed-task.ts';
import type { Diagnostic } from '../sources.ts';
import type { ObjectSnapshot, NodePoseForm, StepSnapshot } from '../../shared/deformer/types.js';
import { prepareRigPoses, type BakeTarget } from '../rig-poses.ts';
import { readCubismSources } from '../sources.ts';
import { lowerModelForMoc3V5, standardParameterGroups } from '../export-cubism.ts';

const shift = (x: number): NodePoseForm => ({ cols: 1, rows: 1, points: [[x, 0], [64 + x, 0], [x, 64], [64 + x, 64]] });

test('multi-axis mouth blend keeps a 2D key grid instead of a 1D blend_shape', () => {
  const mouth = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${mouth}}" name="Mouth" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  const snapshot: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamMouthOpenY', name: '嘴部开合', min: 0, max: 1, default: 0 },
        { id: 'ParamMouthForm', name: '嘴部形状', min: -1, max: 1, default: 0 },
      ],
      bindings: [{
        id: 'mouth-shape', mode: 'blend', source: 'facial-mouth',
        axes: [
          { parameterId: 'ParamMouthOpenY', keys: [0, 1], interpolation: 'linear', outOfRange: 'clamp' },
          { parameterId: 'ParamMouthForm', keys: [-1, 0, 1], interpolation: 'linear', outOfRange: 'clamp' },
        ],
        keyforms: {
          '0,0': 'mouth-closed-frown', '0,1': 'rest', '0,2': 'mouth-closed-smile',
          '1,0': 'mouth-open-frown', '1,1': 'mouth-open-natural', '1,2': 'mouth-open-smile',
        },
      }],
    },
    forms: new Map([['facial-mouth', {
      version: 1, kind: 'form-group', id: 'facial-mouth',
      poses: {
        'mouth-closed-frown': { [mouth]: shift(-1) },
        'mouth-closed-smile': { [mouth]: shift(1) },
        'mouth-open-frown': { [mouth]: shift(-2) },
        'mouth-open-natural': { [mouth]: shift(0) },
        'mouth-open-smile': { [mouth]: shift(2) },
      },
    }]]),
  };
  const diagnostics: any[] = [];
  const poses = prepareRigPoses(snapshot, diagnostics, 'bake');
  assert.equal(poses.parameters.find(item => item.runtime_id === 'ParamMouthOpenY')?.kind, undefined);
  assert.equal(poses.parameters.find(item => item.runtime_id === 'ParamMouthForm')?.kind, undefined);
  assert.equal(diagnostics.some(item => item.code === 'RIG_V3_BLEND_CONSTRAINT'), false);

  const mesh = { name: 'Mouth', vertices: [], uvs: [], triangles: [], axes: [], forms: [], morphs: [] } as any;
  const box = [0, 0, 64, 64] as [number, number, number, number];
  poses.bake(new Map([[mouth, {
    mesh, bounds: [...box] as any, paintBounds: [...box] as any, hidden: false, groupMask: false,
  }]]), true);
  assert.equal(mesh.axes.length, 2, '嘴部两个参数都进入普通关键形轴');
  assert.equal(mesh.morphs.length, 0, '不生成单轴 BlendShape');
  assert.equal(mesh.forms.length, 6, '保留开合 × 形状的六种组合');
});

test('group masks retain interior motion through grid splitting and independent visibility switches', () => {
  const anchor = randomUUID(), mask = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${randomUUID()}}" name="Group" nodetype="grouplayer"><layers>
      <layer uuid="{${mask}}" name="Opening" nodetype="transparencymask"/>
      <layer uuid="{${anchor}}" name="Base" nodetype="paintlayer"/>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  const offsets = Array.from({ length: 9 }, (_, i) => i);
  const snapshot: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: { version: 1, kind: 'parameters', parameters: [
      { id: 'Open', min: 0, max: 1, default: 0 }, { id: 'Shape', min: -1, max: 1, default: 0 },
      { id: 'Offset', min: 0, max: 8, default: 0 }, { id: 'Hide', min: 0, max: 1, default: 0 },
    ], bindings: [
      { id: 'opening', source: 'motion', mode: 'blend',
        axes: [{ parameterId: 'Open', keys: [0, .5, 1] }, { parameterId: 'Shape', keys: [-1, 0, 1] }],
        keyforms: Object.fromEntries([0, 1, 2].flatMap(i => [0, 1, 2].map(j => [`${i},${j}`, i === 2 ? 'open' : 'rest']))) },
      { id: 'offset', source: 'motion', mode: 'primary', axes: [{ parameterId: 'Offset', keys: offsets }],
        keyforms: Object.fromEntries(offsets.map(i => [i, i ? 'shift' : 'rest'])) },
      { id: 'hide', source: 'motion', mode: 'primary', axes: [{ parameterId: 'Hide', keys: [0, 1] }],
        keyforms: { 0: 'rest', 1: 'hidden' } },
    ] },
    forms: new Map([['motion', { version: 1, kind: 'form-group', id: 'motion', poses: {
      open: { [anchor]: { cols: 2, rows: 2, points: [
        [0, 0], [32, 0], [64, 0], [0, 32], [32, 37], [64, 32], [0, 64], [32, 64], [64, 64],
      ] } },
      shift: { [anchor]: shift(2) }, hidden: { [anchor]: { opacity: 0 } },
    } }]]),
  };
  // 9 opening keys × 9 offsets force a split even without the visibility track.
  for (const height of [64, 48]) {
    const plan = prepareRigPoses(snapshot, [], 'hybrid');
    const target = (id: string, h: number): BakeTarget => ({
      mesh: { id, runtimeId: id, name: id, assetId: id, partId: '', parentId: '', drawOrder: 0,
        opacity: id === mask ? 0 : 1, blend: 'normal', clipBy: [], invertMask: false,
        vertices: [], uvs: [], triangles: [], axes: [], forms: [], morphs: [] },
      bounds: [0, 0, 64, h], paintBounds: [0, 0, 64, h], hidden: id === mask, groupMask: id === mask,
      anchor: id === mask ? anchor : undefined,
    });
    const base = target(anchor, 64), aperture = target(mask, height);
    plan.bake(new Map([[anchor, base], [mask, aperture]]), true);
    const hide = plan.parameters.find(p => p.runtime_id === 'Hide')!.id;
    assert.ok(base.mesh.axes.some(a => a.parameter === hide));
    assert.ok(aperture.mesh.axes.every(a => a.parameter !== hide));
    const parent = plan.deformers.find(d => d.id === aperture.mesh.parentId);
    assert.ok(!parent || parent.kind === 'warp');
    const grid = parent?.kind === 'warp' ? parent : aperture.mesh;
    const open = grid.axes.findIndex(a => a.parameter === plan.parameters[0].id);
    assert.ok(open >= 0);
    const at = (value: number) => grid.forms.find(f => f.keys.every((k, i) => k === (i === open ? value : 0)))!.positions;
    assert.deepEqual(at(0)[0], at(1)[0]);
    assert.deepEqual(at(0)[4], [0, 0]);
    assert.deepEqual(at(1)[4], [0, -5]);
    if (height === 48) {
      // The cropped edge is halfway from the moving center to the fixed bottom.
      assert.equal(aperture.mesh.parentId, '');
      assert.equal(at(0)[7][1], -16);
      assert.equal(at(1)[7][1], -18.5);
    }
  }
});

test('standard parameter groups only include parameters present in the model', () => {
  assert.deepEqual(standardParameterGroups(['ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthOpenY']), [
    { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] },
    { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
  ]);
  assert.deepEqual(standardParameterGroups(['ParamEyeLOpen', 'ParamAngleX']), []);
});

test('incomplete facial-rig snapshots never replace the upstream model in formal export', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-facial-export-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceStep = 'nine-axis/step01_model';
  const uuid = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${uuid}}" name="Head" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  await mkdir(join(root, sourceStep), { recursive: true });
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#f8c3aa' } }).png().toBuffer();
  await writeFile(join(root, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  const base: ObjectSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: { version: 2, kind: 'parameters', parameters: [{ kind: 'ordinary', id: 'ParamAngleX', min: -30, max: 30, default: 0 }], objects: {} },
    forms: new Map(),
  };
  await saveStepSnapshot(root, '.', base);

  const manager = await managedTask(root);
  const files = ['character.kra', 'parameters.json', 'deformers.json'];
  await manager.seed('nine-axis', files, 'step01_model');
  const midStep = 'facial-rig/step06_eyes';
  await saveStepSnapshot(root, '.', {
    ...base,
    parameters: { ...base.parameters, parameters: [...base.parameters.parameters,
      { kind: 'ordinary', id: 'ParamEyeLOpen', min: 0, max: 1, default: 1 }] },
  });
  const mid = await manager.run(() => readCubismSources(root, manager.state));
  assert.equal(mid.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'), false);
  await manager.seed('facial-rig', files, 'step06_eyes');
  const done = await manager.run(() => readCubismSources(root, manager.state));
  assert.ok(done.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'));
});

test('modern completed step09_expressions exports cleanly from the accepted task version', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-facial-step09-export-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceStep = 'nine-axis/step01_model';
  const uuid = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${uuid}}" name="Head" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  await mkdir(join(root, sourceStep), { recursive: true });
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#f8c3aa' } }).png().toBuffer();
  const kraBytes = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png });
  const upstreamDoc = 'character.kra';
  await writeFile(join(root, upstreamDoc), kraBytes);
  const base: ObjectSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: {
      version: 2, kind: 'parameters',
      parameters: [
        { kind: 'ordinary', id: 'ParamAngleX', min: -30, max: 30, default: 0 },
        { kind: 'ordinary', id: 'ParamMouthForm', min: -1, max: 1, default: 0 },
      ],
      objects: {},
    },
    forms: new Map(),
  };
  await saveStepSnapshot(root, '.', base);

  const manager = await managedTask(root);
  await manager.seed('nine-axis', ['character.kra', 'parameters.json', 'deformers.json'], 'step01_model');
  await saveStepSnapshot(root, '.', { ...base,
    expressions: { version: 1, kind: 'expressions', expressions: [{ id: 'smile', name: '微笑', source: 'smile' }] },
    expressionDocs: new Map([['smile', { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: 0.5, Blend: 'Add' }] }]]),
  });
  await manager.seed('facial-rig', ['parameters.json', 'deformers.json', 'expressions.json', 'expressions/smile.exp3.json'], 'step09_expressions');
  const sources = await manager.run(() => readCubismSources(root, manager.state));
  assert.equal(sources.rig?.expressions?.expressions.length, 1);
  assert.equal(sources.rig?.expressions?.expressions[0].id, 'smile');
});

test('prepareRigPoses splits independent facial/head/body grids into parent warps and skips hidden meshes', () => {
  const eyeUuid = randomUUID(), refUuid = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${eyeUuid}}" name="eye_left/sclera" nodetype="paintlayer" visible="1"/>
    <layer uuid="{${refUuid}}" name="eye_left/ref" nodetype="paintlayer" visible="0"/>
  </layers></IMAGE></DOC>`;
  const flatPts = (dy: number): [number, number][] => [[0, dy], [64, dy], [0, 64 + dy], [64, 64 + dy]];
  const catalog = parseRigCatalog(xml);
  for (const l of catalog.layers) l.bbox = [0, 0, 64, 64];
  const bodyWarp = 'BodyWarp';
  const snapshot: StepSnapshot = {
    ...catalog,
    deformers: {
      version: 3, kind: 'deformer-tree', axis: 32,
      deformers: [{ id: bodyWarp, name: 'Body', kind: 'warp', parent: null, bbox: [0, 0, 64, 64] }],
      parents: { [eyeUuid]: bodyWarp, [refUuid]: bodyWarp },
      layerOverrides: {},
    },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
        { id: 'ParamAngleY', min: -30, max: 30, default: 0 },
        { id: 'ParamBodyAngleX', min: -10, max: 10, default: 0 },
        { id: 'ParamBodyAngleY', min: -10, max: 10, default: 0 },
        { id: 'ParamEyeLOpen', min: 0, max: 1, default: 1 },
        { id: 'ParamEyeLSmile', min: 0, max: 1, default: 0.5 },
      ],
      bindings: [
        {
          id: 'headXY', source: 'head', mode: 'primary',
          axes: [
            { parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' },
            { parameterId: 'ParamAngleY', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' },
          ],
          keyforms: Object.fromEntries([0, 1, 2].flatMap(i => [0, 1, 2].map(j => [`${i},${j}`, i === 1 && j === 1 ? 'rest' : 'shift']))),
        },
        {
          id: 'bodyXY', source: 'body', mode: 'primary',
          axes: [
            { parameterId: 'ParamBodyAngleX', keys: [-10, 0, 10], interpolation: 'linear', outOfRange: 'clamp' },
            { parameterId: 'ParamBodyAngleY', keys: [-10, 0, 10], interpolation: 'linear', outOfRange: 'clamp' },
          ],
          keyforms: Object.fromEntries([0, 1, 2].flatMap(i => [0, 1, 2].map(j => [`${i},${j}`, i === 1 && j === 1 ? 'rest' : 'shift']))),
        },
        {
          id: 'eye-open-smile', source: 'eye', mode: 'blend',
          axes: [
            { parameterId: 'ParamEyeLOpen', keys: [0, 0.5, 1], interpolation: 'linear', outOfRange: 'clamp' },
            { parameterId: 'ParamEyeLSmile', keys: [0, 0.5, 1], interpolation: 'linear', outOfRange: 'clamp' },
          ],
          keyforms: Object.fromEntries([0, 1, 2].flatMap(i => [0, 1, 2].map(j => [`${i},${j}`, i === 0 ? 'closed' : i === 2 && j === 2 ? 'smile' : 'rest']))),
        },
      ],
    },
    forms: new Map([
      ['head', { version: 1 as const, kind: 'form-group' as const, id: 'head', poses: { shift: { [eyeUuid]: { cols: 1, rows: 1, points: flatPts(2) }, [refUuid]: { cols: 1, rows: 1, points: flatPts(2) } } } as Record<string, Record<string, NodePoseForm>> }],
      ['body', { version: 1 as const, kind: 'form-group' as const, id: 'body', poses: { shift: { [bodyWarp]: { cols: 1, rows: 1, points: flatPts(1) } } } as Record<string, Record<string, NodePoseForm>> }],
      ['eye', { version: 1 as const, kind: 'form-group' as const, id: 'eye', poses: {
        closed: { [eyeUuid]: { cols: 1, rows: 1, points: flatPts(4), opacity: 0 }, [refUuid]: { cols: 1, rows: 1, points: flatPts(4) } },
        smile: { [eyeUuid]: { cols: 1, rows: 1, points: flatPts(-1) }, [refUuid]: { cols: 1, rows: 1, points: flatPts(-1) } },
      } as Record<string, Record<string, NodePoseForm>> }],
    ]),
  };
  const poses = prepareRigPoses(snapshot, [], 'hybrid');
  const makeTarget = (id: string, name: string, hidden: boolean) => ({
    mesh: {
      id, runtimeId: `ArtMesh_${id.slice(0, 8)}`, name, assetId: id, partId: 'p', parentId: '',
      drawOrder: 500, opacity: 1, blend: 'normal' as const, clipBy: [], invertMask: false,
      vertices: [], uvs: [], triangles: [], axes: [], forms: [], morphs: [],
    },
    bounds: [0, 0, 64, 64] as [number, number, number, number],
    paintBounds: [0, 0, 64, 64] as [number, number, number, number],
    hidden, groupMask: false,
  });
  const eyeTarget = makeTarget(eyeUuid, 'eye_left/sclera', false);
  const refTarget = makeTarget(refUuid, 'eye_left/ref', true);
  poses.bake(new Map([[eyeUuid, eyeTarget], [refUuid, refTarget]]), true);

  assert.equal(eyeTarget.mesh.forms.length, 9, 'appearance component (ParamEyeLOpen x ParamEyeLSmile) stays on ArtMesh');
  assert.equal(poses.deformers.length, 2, 'headXY and bodyXY each split into independent parent Warp deformers');
  const [body, head] = poses.deformers;
  assert.equal(body.name, 'Body');
  assert.deepEqual(body.axes.map(a => a.parameter), poses.parameters.slice(2, 4).map(p => p.id));
  assert.equal(head.parentId, body.id);
  assert.equal(eyeTarget.mesh.parentId, head.id);
  assert.equal(refTarget.mesh.parentId, body.id);
  assert.equal(refTarget.mesh.forms.length, 0, 'hidden layers skip keyform baking');
});

test('hybrid keeps both source lattice resolutions and applies a curved parent only at a joint pivot', () => {
  const panel = randomUUID(), hand = randomUUID();
  const catalog = parseRigCatalog(`<DOC><IMAGE width="60" height="60"><layers>
    <layer uuid="{${panel}}" name="Panel" nodetype="paintlayer"/>
    <layer uuid="{${hand}}" name="Hand" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`);
  const bend = (cols: number): NodePoseForm => ({
    cols, rows: 1, points: Array.from({ length: 2 * (cols + 1) }, (_, i): [number, number] => {
      const col = i % (cols + 1);
      return [col * 60 / cols + (col === 1 ? 6 : 0), i > cols ? 60 : 0];
    }),
  });
  const snapshot: StepSnapshot = {
    ...catalog,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [
      { id: 'surface', kind: 'warp', parent: null, bbox: [0, 0, 60, 60] },
      { id: 'wrist', kind: 'rotation', parent: 'surface', pivot: [30, 30] },
    ], parents: { [panel]: 'surface', [hand]: 'wrist' } },
    parameters: { version: 1, kind: 'parameters', parameters: [{ id: 'Bend', min: -1, max: 1, default: 0 }],
      bindings: [{ id: 'bend', mode: 'primary', source: 'move', axes: [{ parameterId: 'Bend', keys: [-1, 0, 1] }],
        keyforms: { 0: 'two', 1: 'rest', 2: 'three' } }] },
    forms: new Map([['move', { version: 1, kind: 'form-group', id: 'move',
      poses: { two: { surface: bend(2) }, three: { surface: bend(3) } } }]]),
  };
  const rig = prepareRigPoses(snapshot, [], 'hybrid');
  const targets = new Map<string, BakeTarget>();
  for (const id of [panel, hand]) targets.set(id, {
    mesh: { id, runtimeId: id, name: id, assetId: id, partId: '', parentId: '', drawOrder: 0, opacity: 1, blend: 'normal',
      clipBy: [], invertMask: false, vertices: [], uvs: [], triangles: [], axes: [], forms: [], morphs: [] },
    bounds: [0, 0, 60, 60], paintBounds: [0, 0, 60, 60], hidden: false, groupMask: false,
  });
  rig.bake(targets, true);
  const [surface] = rig.deformers;
  assert.ok(surface.kind === 'warp');
  assert.equal(surface.columns, 6);
  assert.deepEqual(surface.forms[0].positions[3], [6, 30]);
  assert.deepEqual(surface.forms[2].positions[2], [-4, 30]);
  assert.equal(targets.get(panel)!.mesh.parentId, surface.id);
  const joint = targets.get(hand)!.mesh;
  assert.equal(joint.parentId, '');
  assert.deepEqual(joint.forms[0].positions[0], [-24, 30]);
  assert.deepEqual(joint.forms[2].positions[0], [-27, 30]);
});

test('lowerModelForMoc3V5 lowers inheritAlpha shadow groups into clipBy and clears Cubism 5.3 offscreens/rawBlend', () => {
  const model: any = {
    parts: [
      { id: 'group-legs', parent_id: '' },
      { id: 'group-eye', parent_id: '' },
    ],
    offscreens: [
      { id: 'off-legs', part_id: 'group-legs', masks: [] },
      { id: 'off-eye', part_id: 'group-eye', masks: ['eye-mask'] },
    ],
    meshes: [
      { id: 'leg-l', partId: 'group-legs', drawOrder: 10, opacity: 1, blend: 'normal', clipBy: [] },
      { id: 'leg-r', partId: 'group-legs', drawOrder: 11, opacity: 1, blend: 'normal', clipBy: [] },
      { id: 'leg-shadow', partId: 'group-legs', drawOrder: 12, opacity: 0.7, blend: 'multiplicative', rawBlend: 258, clipBy: [] },
      { id: 'eye-mask', partId: 'group-eye', drawOrder: 20, opacity: 0, blend: 'normal', clipBy: [] },
      { id: 'eye-iris', partId: 'group-eye', drawOrder: 21, opacity: 1, blend: 'normal', clipBy: [] },
    ],
  };
  lowerModelForMoc3V5(model);
  assert.deepEqual(model.offscreens, []);
  const shadow = model.meshes.find((m: any) => m.id === 'leg-shadow');
  assert.deepEqual(shadow.clipBy, ['leg-l', 'leg-r'], 'inheritAlpha shadow clips to earlier base siblings in its group');
  assert.equal(shadow.blend, 'multiplicative', 'native multiplicative blend preserved');
  assert.equal(shadow.rawBlend, undefined, 'Cubism 5.3 rawBlend tag stripped');
  const iris = model.meshes.find((m: any) => m.id === 'eye-iris');
  assert.deepEqual(iris.clipBy, ['eye-mask'], 'explicit offscreen mask propagates to descendant ArtMesh');
});

test('single-axis blend physics parameter driving opacity exports as normal parameter without RIG_V3_BLEND_APPEARANCE loss', () => {
  const sparkleUuid = 'sparkle-1111-1111-1111-111111111111';
  const headWarp = 'HeadXY';
  const flatPts = (dx = 0) => [dx, 0, 64 + dx, 0, dx, 64, 64 + dx, 64];
  const snapshot: StepSnapshot = {
    canvas: [64, 64],
    layers: [
      { uuid: sparkleUuid, name: 'eye_left/highlight_accent', nodeType: 'paintlayer', parentUuid: null, alphaInherit: false, visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInheritedFrom: [], order: 1, bbox: [0, 0, 64, 64] },
    ],
    deformers: {
      version: 3, kind: 'deformer-tree',
      deformers: [{ id: headWarp, kind: 'warp', parent: null, bbox: [0, 0, 64, 64] }],
      parents: { [sparkleUuid]: headWarp },
    },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', name: '角度X', min: -30, max: 30, default: 0 },
        { id: 'ParamEyeSparklePhys', name: '眼部星芒明灭', min: -1, max: 1, default: 0 },
      ],
      bindings: [
        {
          id: 'head-x', source: 'head', mode: 'primary',
          axes: [{ parameterId: 'ParamAngleX', keys: [-30, 0, 30] }],
          keyforms: { '0': 'left', '1': 'rest', '2': 'right' },
        },
        {
          id: 'eye-sparkle-phys', source: 'eye-physics', mode: 'blend',
          axes: [{ parameterId: 'ParamEyeSparklePhys', keys: [-1, 0, 1] }],
          keyforms: { '0': 'dim', '1': 'rest', '2': 'dim' },
        },
      ],
    },
    physics: {
      version: 2, kind: 'physics3', fps: 60,
      groups: [{
        id: 'EyeSparkle',
        normalization: { position: { minimum: -10, default: 0, maximum: 10 }, angle: { minimum: -10, default: 0, maximum: 10 } },
        inputs: [{ param: 'ParamAngleX', type: 'x', weight: 100 }],
        vertices: [
          { position: [0, 0], radius: 0, mobility: 1, delay: 1, acceleration: 1 },
          { position: [0, 12], radius: 12, mobility: 0.94, delay: 0.9, acceleration: 0.9 },
        ],
        outputs: [{ param: 'ParamEyeSparklePhys', type: 'angle', vertexIndex: 1, scale: 12, weight: 100 }],
      }],
    },
    forms: new Map([
      ['head', { version: 1 as const, kind: 'form-group' as const, id: 'head', poses: {
        left: { [headWarp]: { cols: 1, rows: 1, points: flatPts(-4) } },
        right: { [headWarp]: { cols: 1, rows: 1, points: flatPts(4) } },
      } as Record<string, Record<string, NodePoseForm>> }],
      ['eye-physics', { version: 1 as const, kind: 'form-group' as const, id: 'eye-physics', poses: {
        dim: { [sparkleUuid]: { cols: 1, rows: 1, points: flatPts(1), opacity: 0.3 } },
      } as Record<string, Record<string, NodePoseForm>> }],
    ]),
  };
  const diagnostics: Diagnostic[] = [];
  const poses = prepareRigPoses(snapshot, diagnostics, 'hybrid');
  assert.equal(diagnostics.some(d => d.code === 'RIG_V3_BLEND_APPEARANCE'), false, 'no blend appearance loss diagnostic');
  const sparkleParam = poses.parameters.find(p => p.runtime_id === 'ParamEyeSparklePhys')!;
  assert.equal(sparkleParam.kind, undefined, 'appearance-driving physics blend parameter stays ordinary parameter');
  const target = {
    mesh: {
      id: sparkleUuid, runtimeId: 'ArtMesh_sparkle', name: 'eye_left/highlight_accent', assetId: sparkleUuid, partId: 'p', parentId: '',
      drawOrder: 500, opacity: 1, blend: 'normal' as const, clipBy: [], invertMask: false,
      vertices: [], uvs: [], triangles: [], axes: [], forms: [], morphs: [],
    },
    bounds: [0, 0, 64, 64] as [number, number, number, number],
    paintBounds: [0, 0, 64, 64] as [number, number, number, number],
    hidden: false, groupMask: false,
  };
  poses.bake(new Map([[sparkleUuid, target]]), true);
  const opacities = new Set(target.mesh.forms.map((f: { opacity?: number }) => Number((f.opacity ?? 1).toFixed(2))));
  assert.ok(opacities.has(0.3) && opacities.has(1), `expected baked opacity keyforms 0.3 and 1, got ${[...opacities]}`);
});
