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
import { facialRigSteps } from '../../shared/facial-rig.ts';
import { stepContentVersion } from '../../facial-rig/preparation.ts';
import type { Diagnostic } from '../sources.ts';
import type { NodePoseForm, StepSnapshot } from '../../shared/deformer/types.js';
import { prepareRigPoses } from '../rig-poses.ts';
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
  await writeFile(join(root, sourceStep, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  const base: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: { version: 1, kind: 'parameters', parameters: [{ id: 'ParamAngleX', min: -30, max: 30, default: 0 }], bindings: [] },
    forms: new Map(),
  };
  await saveStepSnapshot(root, sourceStep, base);

  // 半成品：step92 已写参数但尚未通过 step95 验收。
  const midStep = 'facial-rig/step92_legacy-eyes';
  await saveStepSnapshot(root, midStep, {
    ...base,
    parameters: { ...base.parameters, parameters: [...base.parameters.parameters,
      { id: 'ParamEyeLOpen', min: 0, max: 1, default: 1 }] },
  });
  await writeFile(join(root, midStep, '.completed'), '');
  await mkdir(join(root, 'facial-rig/step91_legacy-preparation'), { recursive: true });
  await writeFile(join(root, 'facial-rig/step91_legacy-preparation/source.json'), JSON.stringify({
    version: 1, step: sourceStep, document: `${sourceStep}/character.kra`, canvas: [64, 64], preparedAt: '',
  }));

  const run = {
    version: 1 as const, from: 'part-layering' as const, to: 'nine-axis' as const, status: 'completed' as const,
    standard: false, jobs: 1, createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'completed' as const, updatedAt: '' } },
  };
  const mid = await readCubismSources(root, run);
  assert.ok(mid.rig, '仍可读取上游九轴模型');
  assert.equal(mid.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'), false, '半成品不能抢占导出源');
  assert.ok(mid.document.replaceAll('\\', '/').endsWith('nine-axis/step01_model/character.kra'));

  // step95 验收完成后才作为正式来源。
  const finalStep = 'facial-rig/step95_legacy-verify';
  await saveStepSnapshot(root, finalStep, {
    ...base,
    parameters: { ...base.parameters, parameters: [...base.parameters.parameters,
      { id: 'ParamEyeLOpen', min: 0, max: 1, default: 1 }] },
  });
  await writeFile(join(root, finalStep, '.completed'), '');
  const done = await readCubismSources(root, run);
  assert.equal(done.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'), true, '验收完成的五官快照进入导出');
  assert.ok(done.document.replaceAll('\\', '/').endsWith('nine-axis/step01_model/character.kra'), '仍使用 source.json 记录的上游 KRA');

  const document = `${sourceStep}/character.kra`;
  const provenance = join(root, 'facial-rig/step91_legacy-preparation/source.json');
  await rm(provenance);
  for (const invalid of [undefined, '{']) {
    if (invalid) await writeFile(provenance, invalid);
    const fallback = await readCubismSources(root, run);
    assert.ok(fallback.diagnostics.some(item => item.code === 'FACIAL_RIG_STALE'));
    assert.ok(!fallback.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'));
  }
  await writeFile(join(root, 'facial-rig/step91_legacy-preparation/source.json'), JSON.stringify({
    version: 1, step: sourceStep, document, inputVersion: await stepContentVersion(root, sourceStep, document),
  }));
  let previous: string | undefined;
  for (const id of facialRigSteps) {
    const step = `facial-rig/${id}`;
    await mkdir(join(root, step), { recursive: true });
    if (step !== midStep && step !== finalStep) await saveStepSnapshot(root, step, base);
    await writeFile(join(root, step, '.completed'), '');
    if (previous && id !== 'step02_clean-overlays' && id !== 'step91_legacy-preparation') await writeFile(join(root, step, 'inheritance.json'), JSON.stringify({
      version: await stepContentVersion(root, previous), artwork: document,
    }));
    previous = step;
  }
  await writeFile(join(root, finalStep, 'validation.json'), JSON.stringify({
    stage: 'all', outputVersion: await stepContentVersion(root, finalStep),
  }));
  const current = await readCubismSources(root, run);
  assert.ok(current.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'));
  await saveStepSnapshot(root, midStep, base);
  const stale = await readCubismSources(root, run);
  assert.ok(stale.diagnostics.some(diagnostic => diagnostic.code === 'FACIAL_RIG_STALE'));
  assert.equal(stale.rig!.parameters.parameters.some(spec => spec.id === 'ParamEyeLOpen'), false);
});

test('modern completed step09_expressions exports cleanly using upstreamDoc inputVersion', async t => {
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
  const upstreamDoc = `${sourceStep}/character.kra`;
  await writeFile(join(root, upstreamDoc), kraBytes);
  const base: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
        { id: 'ParamMouthForm', min: -1, max: 1, default: 0 },
      ],
      bindings: [],
    },
    forms: new Map(),
  };
  await saveStepSnapshot(root, sourceStep, base);

  const facialDoc = 'facial-rig/step01_artwork/character-facial.kra';
  const modernSteps = facialRigSteps.slice(0, facialRigSteps.indexOf('step09_expressions') + 1);
  let previous: string | undefined;
  for (const id of modernSteps) {
    const step = `facial-rig/${id}`;
    await mkdir(join(root, step), { recursive: true });
    if (id === 'step01_artwork') {
      await writeFile(join(root, facialDoc), kraBytes);
      await writeFile(join(root, step, 'source.json'), JSON.stringify({
        version: 1,
        step: sourceStep,
        document: facialDoc,
        upstreamDocument: upstreamDoc,
        inputVersion: await stepContentVersion(root, sourceStep, upstreamDoc),
      }));
    }
    const snap: StepSnapshot = id === 'step09_expressions'
      ? {
          ...base,
          expressions: { version: 1, kind: 'expressions', expressions: [{ id: 'smile', name: '微笑', source: 'smile' }] },
          expressionDocs: new Map([['smile', { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: 0.5, Blend: 'Add' }] }]]),
        }
      : base;
    await saveStepSnapshot(root, step, snap, id === 'step09_expressions' ? { writeExpressions: true } : undefined);
    await writeFile(join(root, step, '.completed'), '');
    if (previous && id !== 'step02_clean-overlays' && id !== 'step05_eye-detail') {
      await writeFile(join(root, step, 'inheritance.json'), JSON.stringify({
        version: await stepContentVersion(root, previous),
        artwork: facialDoc,
      }));
    }
    previous = step;
  }

  const run = {
    version: 1 as const, from: 'part-layering' as const, to: 'nine-axis' as const, status: 'completed' as const,
    standard: false, jobs: 1, createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'completed' as const, updatedAt: '' } },
  };
  const sources = await readCubismSources(root, run);
  assert.equal(sources.diagnostics.some(d => d.code === 'FACIAL_RIG_STALE'), false);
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
  assert.equal(poses.deformers[0].name.includes('ParamBodyAngleX'), true, 'outer ancestor body deformer wraps inner head deformer');
  assert.equal(refTarget.mesh.forms.length, 0, 'hidden layers skip keyform baking');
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
