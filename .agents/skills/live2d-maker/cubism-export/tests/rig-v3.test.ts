import { seedModel } from '../../shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { fixtureTracking } from '../../shared/tests/tracking-fixture.ts';
import { seedBodyDrives } from '../../body-nine-axis/body-drives.ts';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import { initialAngleSnapshot } from '../../nine-axis/tests/head-fixture.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { Motion3Document, NodePoseForm, StepSnapshot } from '../../shared/deformer/types.js';
import { assignDeformerParts, buildCubismIR, normalizeDrawOrders } from '../ir-builder.ts';
import { lowerModelForMoc3V5, packageRuntime, packageZipzi, processModel, runtimeVtube } from '../export-cubism.ts';
import { prepareRigPoses } from '../rig-poses.ts';
import { runtimeIcon } from '../runtime-icon.ts';
import { readCubismSources, type Diagnostic } from '../sources.ts';
import { runCubismWasm } from '../wasm-runner.ts';

test('completed v3 KRA, group masking, native parameters and physics reach the Cubism encoder', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-rig-v3-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const step = '.';
  const [group, hair, mask] = [randomUUID(), randomUUID(), randomUUID()];
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${group}}" name="Group" nodetype="grouplayer"><layers>
      <layer uuid="{${mask}}" name="Group Mask" nodetype="transparencymask"/>
      <layer uuid="{${hair}}" name="Hair" nodetype="paintlayer"/>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  const shift = (x: number): NodePoseForm => ({ cols: 1, rows: 1, points: [[x, 0], [64 + x, 0], [x, 64], [64 + x, 64]] });
  const snapshot: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree',
      deformers: [{ id: 'head', kind: 'warp', bbox: [0, 0, 64, 64], parent: null }],
      parents: { [hair]: 'head' },
    },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', min: -30, max: 25, default: 0 },
        { id: 'ParamHairSway', min: -2, max: 6, default: 1 },
        { id: 'ParamHairLift', min: -2, max: 6, default: 0 },
      ],
      bindings: [
        { id: 'turn', mode: 'primary', source: 'motion', axes: [{ parameterId: 'ParamAngleX', keys: [0, 25] }],
          keyforms: { '0': 'rest', '1': 'turn' } },
        { id: 'sway', mode: 'blend', source: 'motion', axes: [{ parameterId: 'ParamHairSway', keys: [-2, 1, 3, 6] }],
          baseKeyIndex: 1, keyforms: { '0': 'left', '1': 'rest', '2': 'middle', '3': 'right' } },
        { id: 'lift', mode: 'blend', source: 'motion', axes: [{ parameterId: 'ParamHairLift', keys: [-2, 0, 3, 6] }],
          baseKeyIndex: 1, keyforms: { '0': 'left', '1': 'rest', '2': 'middle', '3': 'right' } },
      ],
    },
    forms: new Map([['motion', { version: 1, kind: 'form-group', id: 'motion',
      poses: { turn: { head: shift(4) }, left: { [hair]: shift(-3) }, middle: { [hair]: shift(2) }, right: { [hair]: shift(5) } },
    }]]),
    physics: {
      version: 2, kind: 'physics3', fps: 60,
      groups: [{
        id: 'fringe', normalization: {
          position: { minimum: -3, default: 0, maximum: 3 }, angle: { minimum: -20, default: 0, maximum: 20 },
        },
        inputs: [{ param: 'ParamAngleX', type: 'angle', weight: 60 }, { param: 'ParamAngleX', type: 'y', weight: 20 }],
        outputs: [{ param: 'ParamHairSway', vertexIndex: 1, type: 'angle', scale: 3, weight: 80 }],
        vertices: [
          { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
          { position: [0, 8], mobility: 0.8, delay: 1, acceleration: 0.7, radius: 8 },
        ],
      }],
    },
  };
  for (const id of ['ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ',
    'ParamBodyPosX', 'ParamBodyPosZ', 'ParamBreath']) {
    snapshot.parameters.parameters.push({ id, min: -10, max: 10, default: 0 });
  }
  for (const id of ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBodyPosX']) {
    snapshot.parameters.bindings.push({
      id: 'bind_' + id, mode: 'blend', source: 'motion',
      axes: [{ parameterId: id, keys: [-10, 0, 10] }], baseKeyIndex: 1, keyforms: { '0': 'rest', '1': 'rest', '2': 'rest' },
    });
  }
  const driven = seedBodyDrives(snapshot);
  driven.vtube = fixtureTracking(driven.parameters, { reverseX: false, reverseZ: true, movement: 'model' });
  const lift = driven.parameters.bindings.find(b => b.id === 'lift')!;
  assert.ok(lift.mode === 'blend');
  lift.constraints = [{ parameterId: 'ParamAngleX', keys: [-30, 0, 25], weights: [0, 0.25, 1] }];
  await mkdir(join(root, step), { recursive: true });
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#f8c3aa' } }).png().toBuffer();
  const document = join(root, step, 'character.kra');
  await writeFile(document, zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  const motion = (Id: string, Duration: number): Motion3Document => ({
    Version: 3, Meta: { Duration, Fps: 30, Loop: true, AreBeziersRestricted: true, CurveCount: 1,
      TotalSegmentCount: 2, TotalPointCount: 3, UserDataCount: 0, TotalUserDataSize: 0 },
    Curves: [{ Target: 'Parameter', Id, Segments: [0, 0, 0, Duration / 2, 5, 0, Duration, 0] }],
  });
  const wave = motion('ParamAngleX', 1);
  const existing = { Action: 'ToggleExpression', File: 'smile.exp3.json' };
  driven.vtube.Hotkeys = [existing];
  driven.motions = { version: 1, kind: 'motions', motions: [
    { id: 'breath', source: 'breath', role: 'idle' }, { id: 'glance', source: 'glance', role: 'idle' },
    { id: 'wave', source: 'wave', role: 'trigger', name: 'Wave' },
  ] };
  driven.animations = new Map([['breath', motion('ParamBreath', 4)], ['glance', motion('ParamAngleX', 2)], ['wave', wave]]);
  const angryExp = { Type: 'Live2D Expression' as const, FadeInTime: 0.25, FadeOutTime: 0.25,
    Parameters: [{ Id: 'ParamAngleX', Value: -5, Blend: 'Add' as const }] };
  driven.expressions = { version: 1, kind: 'expressions', expressions: [
    { id: 'angry', source: 'angry', name: 'Angry', fadeIn: 0.8, fadeOut: 0.6 },
  ] };
  driven.expressionDocs = new Map([['angry', angryExp]]);
  await saveStepSnapshot(root, step, driven);
  const sources = await readCubismSources(root, (await seedModel(t, root)).state);
  assert.equal(sources.document, document);
  assert.ok(sources.rig);
  const ir = await buildCubismIR(sources, 'hybrid', false);
  assert.deepEqual(ir.diagnostics.filter(item => item.severity !== 'info'), []);
  const rebuilt = await buildCubismIR(sources, 'hybrid', false);
  const partId = 'Part_' + group.replaceAll('-', '');
  assert.equal(ir.model.parts.find(p => p.name === 'Group')?.runtime_id, partId);
  assert.equal(rebuilt.model.parts.find(p => p.name === 'Group')?.runtime_id, partId);
  const packaged = JSON.parse(JSON.stringify(runtimeVtube('physics', ir.vtube!, true)));
  assert.equal(packaged.FileReferences.Model, 'physics.model3.json');
  assert.deepEqual(packaged.ParameterSettings, driven.vtube.ParameterSettings);
  assert.deepEqual(packaged.ModelPositionMovement, driven.vtube.ModelPositionMovement);
  assert.deepEqual(ir.vtube?.ModelPositionMovement, {
    Use: false, X: 0, Y: 0, Z: 0, SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20,
  });
  for (const id of ['ParamBodyPosX', 'ParamBodyPosInputX', 'ParamBodyPosZ']) {
    assert.ok(ir.model.parameters.some(p => p.runtime_id === id), id);
  }
  const hairMesh = ir.model.meshes.find(mesh => mesh.name === 'Hair')!;
  const maskMesh = ir.model.meshes.find(mesh => mesh.name === 'Group Mask')!;
  assert.equal(ir.model.offscreens[0].masks[0], maskMesh.id);
  const target = { bounds: [0, 0, 64, 64] as const, paintBounds: [0, 0, 64, 64] as const, hidden: false };
  // Use the material pass with known KRA bounds, independent of a local Krita install.
  const poses = prepareRigPoses(sources.rig, [], 'bake');
  ir.model.parameters = poses.parameters;
  ir.model.physics = poses.physics?.persistent;
  poses.bake(new Map([
    [hair, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: hairMesh, groupMask: false }],
    [mask, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: maskMesh, groupMask: true, anchor: hair, hidden: true }],
  ]), true);
  const angleAxis = hairMesh.axes.findIndex(axis => axis.parameter === poses.parameters[0].id);
  const swayAxis = hairMesh.axes.findIndex(axis => axis.parameter === poses.parameters[1].id);
  assert.equal(poses.parameters[1].default_value, 1);
  assert.ok(swayAxis >= 0);
  const turned = (form: { keys: number[] }) => form.keys[angleAxis] === 25 && form.keys[swayAxis] === 1;
  const movedHair = hairMesh.forms.find(turned)!;
  const movedMask = maskMesh.forms.find(turned)!;
  assert.deepEqual(movedHair.positions[0], [-28, 32]);
  assert.deepEqual(movedMask.positions[0], movedHair.positions[0]);
  assert.deepEqual(hairMesh.morphs[0].keys, [-2, 0, 3, 6]);
  assert.equal(hairMesh.morphs[0].baseIndex, 1);
  // The runtime applies the 0.25 rest weight. Baking it here would attenuate twice.
  assert.equal(hairMesh.morphs[0].positions[2][0][0], 2);
  assert.deepEqual(hairMesh.morphs[0].constraints, [
    { parameter: poses.parameters[0].id, keys: [-30, 0, 25], weights: [0, 0.25, 1] },
  ]);
  assert.deepEqual(maskMesh.morphs[0].constraints, hairMesh.morphs[0].constraints);
  const mixed = structuredClone(driven);
  mixed.parameters.bindings.push({ ...lift, id: 'independent-lift', constraints: [] });
  const mixedDiagnostics: Diagnostic[] = [];
  prepareRigPoses(mixed, mixedDiagnostics, 'bake').bake(new Map([
    [hair, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: { ...hairMesh }, groupMask: false }],
  ]), false);
  assert.ok(mixedDiagnostics.some(d => d.code === 'RIG_V3_BLEND_CONSTRAINT' && d.severity === 'loss'));
  assert.equal(poses.physics?.wire.PhysicsSettings.at(-1)!.Input[1].Type, 'Y');
  for (const asset of ir.model.assets) asset.bytes = png.length;
  const textures = ir.model.assets.map(() => png);
  const request = { name: 'physics', model: ir.model };
  await t.test('Zipzi project keeps Y physics, masks, independent clips and content-addressed textures', async () => {
    const options = { format: 'zipzi', name: 'physics' } as const;
    const draft = structuredClone(ir.model);
    for (const asset of draft.assets) asset.bytes = 0;
    const preflight = await processModel('inspect', options, { ...ir, model: draft });
    assert.deepEqual(preflight.diagnostics, []);
    const pngs = new Map(ir.model.assets.map(asset => [asset.id, png]));
    const encoded = await processModel('encode', options, { ...ir, pngs });
    assert.deepEqual(encoded.diagnostics, []);
    const files = unzipSync(packageZipzi(pngs, encoded));
    const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
    const image = 'assets/' + hash(png) + '.png';
    assert.deepEqual(Object.keys(files).sort(), [image, 'format.json', 'project.json']);
    assert.ok(png.equals(files[image]));
    const json = (path: string) => JSON.parse(Buffer.from(files[path]).toString());
    assert.deepEqual(json('format.json'), { format: 'zipzi-project-package', container_version: 1,
      document: 'project.json', document_sha256: hash(files['project.json']), required_features: [] });
    const project = json('project.json'), doc = project.document;
    assert.equal(project.format, 'zipzi-project');
    assert.equal(project.format_version, 47);
    const palette = doc.display_info;
    const head = palette.parameter_groups.find((group: { runtime_id: string }) => group.runtime_id === 'Group_head');
    const angle = palette.parameters.find((entry: { parameter_id: string }) => entry.parameter_id === poses.parameters[0].id);
    assert.equal(angle.group_id, head.id);
    assert.equal(palette.parameters.length, ir.model.parameters.length);
    assert.equal(doc.assets.length, ir.model.assets.length);
    for (const asset of doc.assets) {
      assert.equal(asset.content.source, image);
      assert.equal(asset.content.sha256, hash(png));
    }
    assert.equal(doc.meshes.length, ir.model.meshes.length);
    assert.deepEqual(doc.offscreens[0].masks, [maskMesh.id]);
    assert.equal(doc.blend_constraints.length, 2);
    assert.ok(doc.physics.data.settings.find((g: { external_id: string }) => g.external_id === 'fringe')
      .inputs.some((input: { kind: string }) => input.kind === 'Y'));
    assert.deepEqual(doc.motions.map((clip: { name: string }) => clip.name), ['breath', 'glance', 'Wave']);
    assert.equal(doc.motion_roots.length, 3);
    assert.equal(doc.motions[2].looping, false);
    assert.equal(doc.expressions[0].name, 'Angry');
    assert.equal(doc.expressions[0].fade_in, 0.8);
    assert.equal(doc.expressions[0].entries[0].blend, 'add');
    assert.equal(doc.expressions[0].entries[0].value, -5);
  });
  await t.test('cmo3 physics channels', async () => {
    const blocked = await runCubismWasm({ ...request, format: 'cmo3', operation: 'encode' }, textures);
    assert.ok(blocked.diagnostics?.some(item => item.code === 'PHYSICS_Y'));
    assert.equal(blocked.bytes.length, 0);
    // Separate supported CMO3 fixture. The runtime model below still has the Y channel.
    const editable = structuredClone(ir.model);
    const fringe = editable.physics!.data.settings.find(group => group.external_id === 'fringe')!;
    fringe.inputs = fringe.inputs.filter(input => input.kind !== 'Y');
    const cmo = await runCubismWasm({ ...request, model: editable, format: 'cmo3', operation: 'encode' }, textures);
    const cmoRead = await runCubismWasm<{ physicsGroups: unknown; blendShapes: number; blendConstraints: number }>(
      { operation: 'roundtrip', format: 'cmo3', name: '' }, [cmo.bytes],
    );
    assert.equal((cmoRead.physicsGroups as unknown[]).length, driven.physics!.groups.length);
    assert.deepEqual((cmoRead.physicsGroups as unknown[]).slice(-1), [{ id: 'fringe', inputs: 1, outputs: 1, vertices: 2 }]);
    assert.equal(cmoRead.blendShapes, 2);
    assert.equal(cmoRead.blendConstraints, 2);
  });
  lowerModelForMoc3V5(request.model);
  const moc = await runCubismWasm({ ...request, format: 'moc3', operation: 'encode' }, textures);
  assert.equal(moc.bytes.toString('ascii', 0, 4), 'MOC3');
  assert.equal(moc.bytes[4], 5);
  const mocRead = await runCubismWasm<{ blendConstraints: number }>(
    { operation: 'roundtrip', format: 'moc3', name: '' }, [moc.bytes],
  );
  assert.equal(mocRead.blendConstraints, 2);
  for (const asset of ir.model.assets) ir.pngs.set(asset.id, png);
  const runtime = packageRuntime('physics', ir, moc, png);
  assert.ok(runtime.report.diagnostics.some(d => d.code === 'VTS_HOTKEY_FADE'));
  const zip = unzipSync(runtime.bytes);
  const json = (path: string) => JSON.parse(Buffer.from(zip[path]).toString());
  const cdi = json('physics.cdi3.json');
  assert.ok(cdi.ParameterGroups.some((g: { Id: string }) => g.Id === 'Group_head'));
  assert.equal(cdi.Parameters.find((p: { Id: string }) => p.Id === 'ParamAngleX').GroupId, 'Group_head');
  assert.equal(cdi.Parameters.find((p: { Id: string }) => p.Id === 'ParamHairSway').GroupId, 'Group_physics');
  const idleFile = 'animations/idle.motion3.json', waveFile = 'animations/wave.motion3.json';
  assert.equal(json(idleFile).Meta.Duration, 4);
  assert.equal(json(idleFile).Meta.TotalSegmentCount, 6);
  assert.deepEqual(json(waveFile), { ...wave, Meta: { ...wave.Meta, Loop: false } });
  assert.equal(wave.Meta.Loop, true); // do not mutate the source document
  const withTriggers = {
    ...ir,
    motions: [
      { ref: { id: 'pose', source: 'wave', role: 'trigger' as const }, doc: wave },
      { ref: { id: 'hit', source: 'wave', role: 'trigger' as const, fadeIn: .1, fadeOut: .2 },
        doc: { ...wave, Meta: { ...wave.Meta, UserDataCount: 1, TotalUserDataSize: 3 }, UserData: [{ Time: .25, Value: '击' }] } },
    ],
    vtube: { ...ir.vtube!, Hotkeys: [
      { Action: 'TriggerAnimation', File: 'pose.motion3.json', HotkeyID: 'held', StopsOnLastFrame: true },
      { Action: 'TriggerAnimation', File: 'hit.motion3.json', HotkeyID: 'action', StopsOnLastFrame: false },
    ] },
  };
  const output = packageRuntime('poses', withTriggers, moc, png).files;
  const read = (file: string) => JSON.parse(Buffer.from(output[file]).toString());
  const action = read('animations/hit.motion3.json');
  assert.deepEqual(action.UserData, [{ Time: .25, Value: '击' }]);
  assert.equal(action.Meta.UserDataCount, 1);
  assert.equal(action.Meta.TotalUserDataSize, 3);
  assert.deepEqual(read('poses.vtube.json').Hotkeys.slice(0, 2), withTriggers.vtube.Hotkeys.map((key, i) => ({ ...key, FadeSecondsAmount: i ? .1 : 1 })));
  assert.equal(read('animations/pose.motion3.json').UserData, undefined);
  assert.deepEqual(read('poses.model3.json').FileReferences.Motions.Tap[1],
    { File: 'animations/hit.motion3.json', FadeInTime: .1, FadeOutTime: .2 });
  for (const path of Object.keys(output)) {
    assert.match(path, /^(?:poses\.(?:moc3|(?:cdi3|model3|physics3|vtube)\.json)|animations\/[^/]+\.motion3\.json|expressions\/[^/]+\.exp3\.json|(?:[^/]+\/)?[^/]+\.png)$/);
  }
  assert.deepEqual(json('physics.model3.json').FileReferences.Motions, {
    Idle: [{ File: idleFile }], Tap: [{ File: waveFile }],
  });
  const angryFile = 'expressions/angry.exp3.json';
  assert.deepEqual(json(angryFile), { ...angryExp, FadeInTime: 0.8, FadeOutTime: 0.6,
    Parameters: [{ Id: 'ParamAngleX', Value: -5, Blend: 'VTS_Add' }] });
  assert.equal(angryExp.Parameters[0].Blend, 'Add');
  assert.deepEqual(json('physics.model3.json').FileReferences.Expressions, [
    { Name: 'Angry', File: angryFile },
  ]);
  const vts = json('physics.vtube.json');
  const depth = driven.vtube.ParameterSettings.findIndex(s => s.Input === 'FacePositionZ');
  assert.equal(vts.ParameterSettings[depth]?.OutputLive2D, 'ParamBodyPosZ');
  assert.equal(vts.FileReferences.Icon, 'icon.png');
  assert.deepEqual(Buffer.from(zip[vts.FileReferences.Icon]), png);
  await t.test('Chromium 启动失败时仍交付 MOC3，不引用图标或改用 KRA 合成图', async t => {
    const launch = t.mock.method(chromium, 'launch', async () => { throw Error('Chromium unavailable'); });
    const icon = await runtimeIcon(sources, new Map());
    // macOS may retry with software rendering after the Metal launch fails.
    assert.ok(launch.mock.callCount() > 0, '图标渲染应实际尝试启动 Chromium');
    assert.equal(icon, undefined);
    const result = packageRuntime('physics', ir, moc, icon);
    assert.ok(result.report.ok && result.report.diagnostics.some(item => item.code === 'ICON_SKIPPED'));
    const files = unzipSync(result.bytes);
    assert.ok(!('icon.png' in files));
    assert.deepEqual(JSON.parse(Buffer.from(files['physics.vtube.json']).toString()),
      { ...vts, FileReferences: { ...vts.FileReferences, Icon: '' } });
    for (const [path, bytes] of Object.entries(zip)) {
      if (path !== 'icon.png' && path !== 'physics.vtube.json') assert.deepEqual(files[path], bytes, path);
    }
    assert.throws(() => packageRuntime('physics', ir, { ...moc, bytes: Buffer.alloc(0) }, icon), /MOC3/);
  });
  assert.equal(vts.FileReferences.IdleAnimation, 'idle.motion3.json');
  assert.deepEqual(vts.Hotkeys[0], existing);
  assert.equal(vts.Hotkeys[1].Action, 'TriggerAnimation');
  assert.equal(vts.Hotkeys[1].File, 'wave.motion3.json');
  assert.equal(vts.Hotkeys[2].Action, 'ToggleExpression');
  assert.equal(vts.Hotkeys[2].File, 'angry.exp3.json');
  assert.equal(vts.Hotkeys[2].Name, 'Angry');
  assert.equal(vts.Hotkeys[2].FadeSecondsAmount, 0.8);
  assert.equal(vts.PhysicsSettings.Live2DPhysicsFPS, 1);
  const previous = { ...vts.Hotkeys[1], File: 'Folder\\WAVE.Motion3.JSON', Name: 'Existing shortcut', IsActive: false, FadeSecondsAmount: .3 };
  const updated = runtimeVtube('physics', { ...ir.vtube!, Hotkeys: [existing, previous] }, true,
    { triggers: [{ file: waveFile, name: 'Wave' }] });
  assert.deepEqual(updated.Hotkeys, [existing, { ...previous, File: 'wave.motion3.json' }]);
  assert.equal(previous.File, 'Folder\\WAVE.Motion3.JSON');
  assert.equal(vts.Hotkeys[1].Name, 'Wave');
  assert.deepEqual(driven.vtube.Hotkeys, [existing]);
  for (const id of ['ParamBodyPosX', 'ParamBodyPosInputX', 'ParamBodyPosZ']) {
    assert.ok(moc.bytes.includes(Buffer.from(id + '\0')), id);
  }

  // A pendulum on a turning head must swing in the rotating local frame.
  const rotated = structuredClone(driven);
  rotated.deformers.deformers[0].parent = 'Roll';
  rotated.deformers.deformers[0].name = '头部整体';
  rotated.deformers.deformers.push({ id: 'Roll', kind: 'rotation', parent: null, pivot: [28, 45] });
  rotated.parameters.bindings.push({ id: 'headZ', mode: 'primary', source: 'motion',
    axes: [{ parameterId: 'ParamAngleZ', keys: [-10, 0, 10] }],
    keyforms: { 0: 'negative', 1: 'rest', 2: 'positive' } });
  Object.assign(rotated.forms.get('motion')!.poses, {
    negative: { Roll: { rotation: { angle: -15 } } }, positive: { Roll: { rotation: { angle: 15 } } },
  });
  const hybrid = prepareRigPoses(rotated, [], 'hybrid');
  const localHair: typeof hairMesh = { ...hairMesh, morphs: [], axes: [], forms: [] };
  const localMask: typeof maskMesh = { ...maskMesh, morphs: [], axes: [], forms: [] };
  hybrid.bake(new Map([
    [hair, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: localHair, groupMask: false }],
    [mask, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: localMask, groupMask: true, anchor: hair, hidden: true }],
  ]), true);
  const roll = hybrid.deformers[0];
  assert.ok(roll.kind === 'rotation');
  const head = hybrid.deformers[1];
  assert.ok(head.kind === 'warp');
  assert.equal(head.name, '头部整体');
  assert.equal(head.parentId, roll.id);
  assert.equal(localHair.parentId, head.id);
  assert.equal(localMask.parentId, head.id);
  assert.deepEqual(head.forms[1].positions[0], [-28, 45]);
  assert.deepEqual(head.forms[2].positions[0], [-24, 45]);
  assert.equal(head.axes[0].parameter, hybrid.parameters[0].id);
  assert.ok([localMask, localHair].every(mesh => mesh.axes.every(a => a.parameter !== head.axes[0].parameter)));
  assignDeformerParts(ir.model.parts, [localHair, localMask], hybrid.deformers);
  assert.ok(localHair.partId);
  assert.equal(roll.partId, localHair.partId);
  assert.equal(head.partId, localHair.partId);
  assert.deepEqual(roll.forms[1].origin, [-4, -13]);
  assert.ok(Math.abs(roll.forms[2].angle + 15) < 1e-6);
  assert.deepEqual(localHair.vertices[0], [0, 0]);
  assert.deepEqual(localHair.morphs[0].positions, hairMesh.morphs[0].positions.map(
    points => points.map(([x, y]) => [x / 64, -y / 64 || 0])));
  assert.ok(localHair.axes.every(axis => axis.parameter !== roll.axes[0].parameter));
  const hybridModel = { ...request.model, meshes: [localHair, localMask], parameters: hybrid.parameters,
    deformers: hybrid.deformers, physics: hybrid.physics?.persistent };
  const native = await runCubismWasm({ ...request, model: hybridModel, format: 'moc3', operation: 'encode' }, textures);
  assert.equal(native.bytes[4], 5);
  assert.ok(native.bytes.includes(Buffer.from(roll.runtimeId + '\0')));

  // Author a child before its parent. Its translation rotates with the
  // parent and a pure additive joint has just one rest form.
  const joints = structuredClone(rotated);
  joints.deformers.deformers[0].parent = 'Wrist';
  joints.deformers.deformers.unshift({ id: 'Wrist', parent: 'Roll', kind: 'rotation', pivot: [36, 33] });
  joints.parameters.parameters.push({ id: 'Drive', min: 0, max: 1, default: 0 });
  joints.parameters.bindings.push({ id: 'drive', mode: 'blend', source: 'motion',
    axes: [{ parameterId: 'Drive', keys: [0, 1] }], keyforms: { 0: 'rest', 1: 'forward' } });
  joints.forms.get('motion')!.poses.forward = { Wrist: { rotation: { translate: [7, 5], angle: -30 } } };
  const chain = prepareRigPoses(joints, [], 'hybrid');
  const tip: typeof hairMesh = { ...hairMesh, parentId: '', morphs: [], axes: [], forms: [], clipBy: [] };
  chain.bake(new Map([[hair, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds],
    mesh: tip, groupMask: false }]]), true);
  const [shoulder, wrist] = chain.deformers;
  assert.ok(shoulder.kind === 'rotation' && wrist.kind === 'rotation');
  assert.equal(wrist.parentId, shoulder.id);
  const tipWarp = chain.deformers[2];
  assert.ok(tipWarp.kind === 'warp');
  assert.equal(tipWarp.parentId, wrist.id);
  assert.equal(tip.parentId, tipWarp.id);
  assert.deepEqual(wrist.forms[0].origin, [8, 12]);
  assert.deepEqual(wrist.morphs![0].deltas[1].origin, [7, -5]);
  assert.ok(Math.abs(wrist.morphs![0].deltas[1].angle - 30) < 1e-6);
  assert.deepEqual(tipWarp.forms[1].positions[0], [-36, 33]);
  assert.deepEqual(tip.vertices[0], [0, 0]);
  const encodedChain = await runCubismWasm({ ...request, format: 'moc3', operation: 'encode',
    model: { ...hybridModel, meshes: [tip], parameters: chain.parameters, deformers: chain.deformers,
      physics: chain.physics?.persistent } }, textures);
  assert.ok(encodedChain.bytes.includes(Buffer.from(wrist.runtimeId + '\0')));

  // A moving aperture and its contents must share the same native root even
  // when an independent BlendShape changes the pivot in parent coordinates.
  const offset = structuredClone(rotated);
  offset.parameters.parameters.push({ id: 'Offset', min: -1, max: 1, default: 0 });
  offset.parameters.bindings.push({ id: 'offset', mode: 'blend', source: 'motion',
    axes: [{ parameterId: 'Offset', keys: [-1, 0, 1] }], baseKeyIndex: 1,
    keyforms: { 0: 'rest', 1: 'rest', 2: 'offset' } });
  offset.forms.get('motion')!.poses.offset = { Roll: { rotation: { translate: [8, 3], angle: 2, scale: 1.1 } } };
  for (const kind of ['rotation', 'warp'] as const) {
    if (kind === 'warp') {
      offset.deformers.deformers[1] = { id: 'Roll', kind, parent: null, bbox: [0, 0, 64, 64], quad: true };
      Object.assign(offset.forms.get('motion')!.poses, {
        negative: { Roll: shift(-2) }, positive: { Roll: shift(2) }, offset: { Roll: shift(8) },
      });
    }
    const plan = prepareRigPoses(offset, [], 'hybrid');
    const panel: typeof hairMesh = { ...localHair, morphs: [] }, aperture: typeof maskMesh = { ...localMask, morphs: [] };
    plan.bake(new Map([
      [hair, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: panel, groupMask: false }],
      [mask, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: aperture, groupMask: true, anchor: hair, hidden: true }],
    ]), true);
    const parent = plan.deformers[0];
    assert.equal(parent.kind, kind);
    const shared = parent.kind === 'rotation' ? plan.deformers[1] : parent;
    if (parent.kind === 'rotation') assert.equal(shared.parentId, parent.id);
    assert.equal(panel.parentId, shared.id);
    assert.equal(aperture.parentId, shared.id);
    assert.equal(parent.forms.length, 3);
    const parameter = plan.parameters.find(p => p.runtime_id === 'Offset')!.id;
    assert.equal(parent.morphs?.[0].parameter, parameter);
    assert.ok([panel, aperture].every(m => m.morphs.every(morph => morph.parameter !== parameter)));
    if (parent.kind === 'rotation') {
      const delta = parent.morphs![0].deltas[2];
      assert.deepEqual(delta.origin, [8, -3]);
      assert.ok(Math.abs(delta.angle + 2) < 1e-6 && Math.abs(delta.scale - 0.1) < 1e-6);
    } else {
      assert.deepEqual(panel.vertices[0], [0, 0]);
      assert.deepEqual(parent.morphs![0].deltas[2], Array(4).fill([8, 0]));
    }
    const model = { ...hybridModel, meshes: [panel, aperture], parameters: plan.parameters,
      deformers: plan.deformers, physics: plan.physics?.persistent };
    const { bytes } = await runCubismWasm({ ...request, model, format: 'moc3', operation: 'encode' }, textures);
    assert.equal(bytes[4], 5);
    const counts = bytes.readUInt32LE(64);
    assert.equal(bytes.readUInt32LE(counts + 4 * (kind === 'rotation' ? 33 : 27)), 1);
  }

  // Multiple independent fades must not turn into a product of opacity and motion keys.
  const fading = structuredClone(snapshot);
  fading.parameters.bindings = fading.parameters.bindings.slice(0, 1);
  const shade = fading.forms.get('motion')!.poses;
  for (let i = 0; i < 12; i++) {
    const id = 'Fade' + i;
    fading.parameters.parameters.push({ id, min: -1, max: 1, default: 0 });
    shade[id] = { [hair]: { opacity: 0.98, ...(i ? {} : shift(1)) } };
    fading.parameters.bindings.push({ id, source: 'motion', mode: 'blend',
      axes: [{ parameterId: id, keys: [-1, 0, 1] }], keyforms: { '0': 'rest', '1': 'rest', '2': id } });
  }
  const opacityPose = prepareRigPoses(fading, [], 'hybrid');
  const translucent: typeof hairMesh = { ...hairMesh, parentId: '', axes: [], forms: [], morphs: [] };
  opacityPose.bake(new Map([[hair, { mesh: translucent, bounds: [...target.bounds], paintBounds: [...target.paintBounds],
    hidden: false, groupMask: false }]]), true);
  assert.equal(translucent.forms.length, 3);
  assert.equal(translucent.morphs.length, 12);
  assert.ok(translucent.morphs.every(m => m.opacityDeltas?.[1] === 0 && Math.abs(m.opacityDeltas[2] + 0.02) < 1e-6));
  assert.equal(translucent.morphs[0].positions[2][0][0], 1);
  assert.equal(translucent.morphs[1].positions[2][0][0], 0);

  const corrected = structuredClone(snapshot);
  corrected.parameters.bindings.push({ id: 'cheek-correction', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamAngleX', keys: [0, 12.5, 25] }],
          keyforms: { '0': 'rest', '1': 'middle', '2': 'rest' } });
  const sampled = prepareRigPoses(corrected, [], 'bake');
  const correctedMesh = { ...hairMesh, parentId: '', morphs: [] };
  sampled.bake(new Map([[hair, { mesh: correctedMesh, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64],
    hidden: false, groupMask: false }]]), true);
  const axis = correctedMesh.axes.find(a => a.parameter === sampled.parameters[0].id)!;
  assert.deepEqual(axis.keys, [-30, 0, 12.5, 25]);

  // 65 authored head keys plus the clamped minimum, each with 9 × 9 physics keys.
  const layered = structuredClone(snapshot);
  const [turn, sway] = layered.parameters.bindings;
  const keys = Array.from({ length: 65 }, (_, i) => i * 25 / 64);
  turn.axes[0].keys = keys;
  turn.axes[0].outOfRange = 'clamp';
  turn.keyforms = Object.fromEntries(keys.map((_, i) => [i, i ? 'turn' : 'rest']));
  layered.parameters.parameters[1].default = 0;
  layered.physics!.groups[0].outputs.push({ ...layered.physics!.groups[0].outputs[0], param: 'ParamHairLift' });
  const values = [-2, -1, 0, 1, 2, 3, 4, 5, 6];
  layered.parameters.bindings = [turn, {
    id: sway.id, mode: 'blend', source: 'motion',
    axes: ['ParamHairSway', 'ParamHairLift'].map(parameterId => ({ parameterId, keys: values })),
    keyforms: Object.fromEntries(values.flatMap((x, i) => values.map((y, j) =>
      [i + ',' + j, x && y ? 'right' : 'rest']))),
  }];
  // Two independent offsets each depend on turn. Holding both at rest must
  // leave one turn, even if the offsets share the same view key.
  const conditioned = structuredClone(layered);
  conditioned.parameters.bindings = [structuredClone(turn), ...['ParamHairSway', 'ParamHairLift'].map(parameterId => ({
    id: parameterId, mode: 'blend' as const, source: 'motion',
    axes: [{ parameterId, keys: [-2, 0, 6] }, { parameterId: 'ParamAngleX', keys: [0, 25] }],
    keyforms: { '0,0': 'left', '1,0': 'rest', '2,0': 'middle', '0,1': 'left', '1,1': 'rest', '2,1': 'right' },
  }))];
  const fan = prepareRigPoses(conditioned, [], 'hybrid');
  const ribbon: typeof hairMesh = { ...hairMesh, parentId: '', axes: [], forms: [], morphs: [] };
  fan.bake(new Map([[hair, { mesh: ribbon, bounds: [...target.bounds], paintBounds: [...target.paintBounds],
    hidden: false, groupMask: false }]]), true);
  assert.equal(ribbon.forms.length, 66);
  assert.equal(fan.deformers.length, 2);
  for (const warp of fan.deformers) {
    assert.ok(warp.kind === 'warp');
    const dx = (key: number) => warp.forms.find(f => f.keys[0] === key && f.keys[1] === 25)!.positions[0][0];
    const scale = warp.parentId ? 64 : 1;
    assert.equal(dx(0), warp.parentId ? 0 : -32);
    assert.equal((dx(6) - dx(0)) * scale, 5);
  }
  // A translated view belongs to the outer surface exactly once. The
  // nested driver and dense ArtMesh must still sample it at their rest UVs.
  const dense = structuredClone(conditioned);
  dense.deformers.layerOverrides = { [hair]: { mesh: [2, 2] } };
  const rebased = prepareRigPoses(dense, [], 'hybrid');
  const panel = { ...hairMesh, parentId: '', morphs: [] };
  rebased.bake(new Map([[hair, { bounds: [...target.bounds], paintBounds: [...target.paintBounds], hidden: false, groupMask: false, mesh: panel }]]), true);
  const [outside, inside] = rebased.deformers;
  assert.ok(outside.kind === 'warp' && inside.kind === 'warp');
  assert.equal(inside.parentId, outside.id);
  assert.equal(panel.parentId, inside.id);
  const posed = (k: number) => outside.forms.find(f => f.keys[0] === k && f.keys[1] === 25)!;
  assert.equal(posed(0).positions[4][0], 4);
  assert.equal(posed(6).positions[4][0], 9);
  const nested = inside.forms.find(f => f.keys[0] === 6 && f.keys[1] === 25)!;
  assert.ok(Math.abs(nested.positions[4][0] - (32 + 5) / 64) < 1e-6);
  assert.deepEqual(panel.forms.at(-1)!.positions[4], [.5, .5]);

  const grouped = prepareRigPoses(layered, [], 'hybrid');
  const child = { ...hairMesh, parentId: '', morphs: [] };
  grouped.bake(new Map([[hair, { mesh: child, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64],
    hidden: false, groupMask: false }]]), true);
  assert.equal(grouped.deformers.length, 1);
  assert.equal(child.parentId, grouped.deformers[0].id);
  assert.equal(grouped.deformers[0].forms.length, 66);
  assert.equal(grouped.deformers[0].axes[0].keys[0], -30);
  const warp = grouped.deformers[0];
  assert.ok(warp.kind === 'warp');
  assert.deepEqual(warp.forms[0].positions, warp.forms[1].positions);
  assert.equal(child.forms.length, 81);
  assert.deepEqual(child.forms.at(-1)!.positions[0], [5 / 64, 0]);
  // An independent physics output can control opacity. It must remain on
  // the mesh when another output grid is moved to a parent warp.
  const shaded = structuredClone(layered);
  shaded.parameters.parameters.push({ id: 'Weight', min: -10, default: 0, max: 10 });
  shaded.physics!.groups[0].outputs.push({ ...shaded.physics!.groups[0].outputs[0], param: 'Weight' });
  shaded.parameters.bindings.unshift({ id: 'weight', mode: 'primary', source: 'motion',
    axes: [{ parameterId: 'Weight', keys: [-10, 0, 10] }], keyforms: { '0': 'shade', '1': 'rest', '2': 'rest' } });
  shaded.forms.get('motion')!.poses.shade = { [hair]: { opacity: .8 } };
  shaded.layers.find(l => l.uuid === hair)!.opacity = 0;
  const withShade = prepareRigPoses(shaded, [], 'bake');
  const shadowMesh = { ...hairMesh, parentId: '', morphs: [] };
  withShade.bake(new Map([[hair, { mesh: shadowMesh, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64],
    hidden: false, groupMask: false }]]), true);
  assert.deepEqual(shadowMesh.axes.map(axis => axis.parameter), [withShade.parameters.at(-1)!.id]);
  assert.deepEqual(shadowMesh.forms.map(f => f.opacity), [.8, 0, 0]);
  const draft = prepareRigPoses(shaded, [], 'bake');
  const placeholder = { ...hairMesh, axes: [], forms: [], parentId: '', morphs: [] } as typeof hairMesh;
  draft.bake(new Map([[hair, { mesh: placeholder, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64],
    hidden: false, groupMask: false }]]), false);
  assert.deepEqual(placeholder.forms.map(f => f.opacity), shadowMesh.forms.map(f => f.opacity));
  assert.equal(draft.deformers.length, 0);
  // A local shape can close at the center while its four corners stay fixed.
  const detail = structuredClone(shaded);
  detail.deformers.layerOverrides = { [hair]: { mesh: [2, 2] } };
  detail.forms.get('motion')!.poses.right = { [hair]: {
    cols: 2, rows: 2, points: [[0, 0], [32, 0], [64, 0], [0, 32], [32, 37], [64, 32], [0, 64], [32, 64], [64, 64]],
  } };
  const detailed = prepareRigPoses(detail, [], 'hybrid');
  detailed.bake(new Map([[hair, { mesh: structuredClone(placeholder), bounds: [0, 0, 64, 64],
    paintBounds: [0, 0, 64, 64], hidden: false, groupMask: false }]]), true);
  const surface = detailed.deformers.find(d => d.kind === 'warp' && d.axes.length === 2);
  assert.ok(surface?.kind === 'warp' && surface.columns === 2 && surface.rows === 2);
  const rest = surface.forms.find(f => f.keys.every(k => k === 0))!;
  const changed = surface.forms.find(f => f.keys.every(k => k === 6))!;
  assert.deepEqual(rest.positions[0], changed.positions[0]);
  assert.notDeepEqual(rest.positions[4], changed.positions[4]);
  // A sibling can use the same physics output in a joint grid. That must
  // not force this small curved parent through a four-corner approximation.
  const compact = structuredClone(snapshot);
  compact.deformers.layerOverrides = { [hair]: { mesh: [2, 2] } };
  compact.deformers.deformers.push({ id: 'sibling', kind: 'warp', parent: null, bbox: [0, 0, 64, 64] });
  const compactPoses = compact.forms.get('motion')!.poses;
  compactPoses.turn = { head: detail.forms.get('motion')!.poses.right[hair] };
  compactPoses.sibling = { sibling: shift(3) };
  compact.parameters.bindings = [compact.parameters.bindings[0],
    { id: 'offset', mode: 'primary', source: 'motion',
      axes: [{ parameterId: 'ParamHairSway', keys: [-2, 1, 6] }],
      keyforms: { 0: 'left', 1: 'rest', 2: 'right' } },
    { id: 'coupled', mode: 'blend', source: 'motion',
      axes: [{ parameterId: 'ParamHairSway', keys: [1, 6] }, { parameterId: 'ParamHairLift', keys: [0, 6] }],
      keyforms: { '0,0': 'rest', '0,1': 'rest', '1,0': 'rest', '1,1': 'sibling' } }];
  const compactPlan = prepareRigPoses(compact, [], 'hybrid');
  const strand = structuredClone(placeholder);
  compactPlan.bake(new Map([[hair, { mesh: strand, bounds: [0, 0, 64, 64],
    paintBounds: [0, 0, 64, 64], hidden: false, groupMask: false }]]), true);
  const turnIndex = strand.axes.findIndex(a => a.parameter === compactPlan.parameters[0].id);
  const bent = strand.forms.find(f => f.keys[turnIndex] === 25 && f.keys[1 - turnIndex] === 1);
  assert.ok(bent);
  assert.deepEqual(bent.positions[0], [-32, 32]);
  assert.deepEqual(bent.positions[4], [0, -5]);
  // Without a physics boundary the same grid must remain fully materialized.
  const flat = prepareRigPoses({ ...layered, physics: undefined }, [], 'bake');
  const unparented = { ...hairMesh, parentId: '', morphs: [] };
  flat.bake(new Map([[hair, { mesh: unparented, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64],
    hidden: false, groupMask: false }]]), true);
  assert.equal(unparented.forms.length, 5346);
  assert.deepEqual(unparented.forms.at(-1)!.positions[0], [-23, 32]);
});

test('high-order v3 snapshots normalize Part, ArtMesh, and form draw orders to [0, 1000]', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-rig-order-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const step = '.';
  const fillerIds = Array.from({ length: 13 }, () => randomUUID());
  const [group, face, bangs] = [randomUUID(), randomUUID(), randomUUID()];
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${bangs}}" name="Bangs" nodetype="paintlayer"/>
    <layer uuid="{${group}}" name="FaceGroup" nodetype="grouplayer" opacity="200"><layers>
      <layer uuid="{${face}}" name="Face" nodetype="paintlayer"/>
    </layers></layer>
    ${fillerIds.map((id, i) => `<layer uuid="{${id}}" name="Base${i}" nodetype="paintlayer"/>`).join('\n    ')}
  </layers></IMAGE></DOC>`;
  const shift = (x: number): NodePoseForm => ({ cols: 1, rows: 1, points: [[x, 0], [64 + x, 0], [x, 64], [64 + x, 64]] });
  const snapshot: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
        { id: 'ParamHairSway', min: -1, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'turn', mode: 'primary', source: 'motion', axes: [{ parameterId: 'ParamAngleX', keys: [0, 30] }],
          keyforms: { '0': 'rest', '1': 'turn' } },
        { id: 'sway', mode: 'blend', source: 'motion', axes: [{ parameterId: 'ParamHairSway', keys: [-1, 0, 1] }],
          baseKeyIndex: 1, keyforms: { '0': 'swayNeg', '1': 'rest', '2': 'swayPos' } },
      ],
    },
    forms: new Map([['motion', { version: 1, kind: 'form-group', id: 'motion',
      poses: {
        turn: { [bangs]: { ...shift(4), drawOrder: 2100 } },
        swayNeg: { [bangs]: shift(-3) },
        swayPos: { [bangs]: shift(3) },
      },
    }]]),
  };
  await mkdir(join(root, step), { recursive: true });
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#f8c3aa' } }).png().toBuffer();
  await writeFile(join(root, step, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  await saveStepSnapshot(root, step, snapshot);
  const sources = await readCubismSources(root, (await seedModel(t, root)).state);
  const ir = await buildCubismIR(sources, 'hybrid', false);
  const offscreenPart = ir.model.parts.find(part => part.name === 'FaceGroup')!;
  const faceMesh = ir.model.meshes.find(mesh => mesh.name === 'Face')!;
  const bangsMesh = ir.model.meshes.find(mesh => mesh.name === 'Bangs')!;
  assert.ok(faceMesh.drawOrder < offscreenPart.draw_order && offscreenPart.draw_order < bangsMesh.drawOrder);
  assert.ok([offscreenPart.draw_order, faceMesh.drawOrder, bangsMesh.drawOrder].every(
    order => Number.isInteger(order) && order >= 0 && order <= 1000,
  ));

  const poses = prepareRigPoses(sources.rig!, [], 'bake');
  ir.model.parameters = poses.parameters;
  offscreenPart.draw_order = sources.rig!.layers.find(layer => layer.uuid === group)!.order * 100;
  const targets = new Map(ir.model.meshes.map(mesh => {
    const uuid = mesh.runtimeId.replace(/^ArtMesh_/, '').replace(
      /^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5',
    );
    return [uuid, {
      mesh, bounds: [0, 0, 64, 64] as [number, number, number, number],
      paintBounds: [0, 0, 64, 64] as [number, number, number, number],
      hidden: false, groupMask: false,
    }];
  }));
  poses.bake(targets, true);
  normalizeDrawOrders(ir.model.parts, ir.model.meshes, ir.diagnostics);

  const turnedForm = bangsMesh.forms.find(form => form.keys[0] === 30)!;

  for (const part of ir.model.parts) {
    assert.ok(Number.isInteger(part.draw_order) && part.draw_order >= 0 && part.draw_order <= 1000);
  }
  for (const mesh of ir.model.meshes) {
    assert.ok(Number.isInteger(mesh.drawOrder) && mesh.drawOrder >= 0 && mesh.drawOrder <= 1000);
    for (const form of mesh.forms) {
      assert.ok(form.drawOrder !== undefined && Number.isInteger(form.drawOrder) && form.drawOrder >= 0 && form.drawOrder <= 1000);
    }
  }
  assert.ok(faceMesh.drawOrder < offscreenPart.draw_order);
  assert.ok(offscreenPart.draw_order < bangsMesh.drawOrder);
  assert.ok(bangsMesh.drawOrder < turnedForm.drawOrder!);

  for (const asset of ir.model.assets) asset.bytes = png.length;
  const textures = ir.model.assets.map(() => png);
  const request = { name: 'order-check', model: ir.model };
  const cmo = await runCubismWasm({ ...request, format: 'cmo3', operation: 'encode' }, textures);
  lowerModelForMoc3V5(request.model);
  const moc = await runCubismWasm({ ...request, format: 'moc3', operation: 'encode' }, textures);
  assert.ok(!cmo.diagnostics?.some(item => item.code === 'FRACTIONAL_DRAW_ORDER'));
  assert.ok(!moc.diagnostics?.some(item => item.code === 'FRACTIONAL_DRAW_ORDER'));
});

test('normalizeDrawOrders preserves in-range values, prevents affine collisions, and warns over 1001 distinct values', () => {
  const diagnostics: Diagnostic[] = [];
  const untouchedParts = [{ draw_order: 0 }, { draw_order: 500 }, { draw_order: 1000 }];
  const untouchedMeshes = [{ drawOrder: 250, forms: [{ keys: [0], positions: [], drawOrder: 750 }] }];
  normalizeDrawOrders(untouchedParts, untouchedMeshes, diagnostics);
  assert.deepEqual(untouchedParts.map(p => p.draw_order), [0, 500, 1000]);
  assert.equal(untouchedMeshes[0].drawOrder, 250);
  assert.equal(untouchedMeshes[0].forms[0].drawOrder, 750);
  assert.equal(diagnostics.length, 0);

  const clusteredParts = [{ draw_order: 0 }, { draw_order: 10000 }];
  const clusteredMeshes = [{ drawOrder: 10001, forms: [{ keys: [0], positions: [], drawOrder: 20000 }] }];
  normalizeDrawOrders(clusteredParts, clusteredMeshes, diagnostics);
  const clusteredOrders = [
    clusteredParts[0].draw_order,
    clusteredParts[1].draw_order,
    clusteredMeshes[0].drawOrder,
    clusteredMeshes[0].forms[0].drawOrder!,
  ];
  assert.ok(clusteredOrders.every(v => Number.isInteger(v) && v >= 0 && v <= 1000));
  assert.ok(clusteredOrders.every((v, i) => i === 0 || v > clusteredOrders[i - 1]));
  assert.equal(diagnostics.length, 0);

  const denseParts = Array.from({ length: 1051 }, (_, i) => ({ draw_order: i }));
  normalizeDrawOrders(denseParts, [], diagnostics);
  const denseOrders = denseParts.map(p => p.draw_order);
  assert.ok(denseOrders.every((v, i) => Number.isInteger(v) && v >= 0 && v <= 1000 && (i === 0 || v >= denseOrders[i - 1])));
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].code, 'DRAW_ORDER_COMPRESSED');
  assert.equal(diagnostics[0].severity, 'loss');
});

test('Cubism uses the completed model even when current parameters are missing or dirty', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-rig-step03-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const step = '.';
  const face = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${face}}" name="face/face_base" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#f8c3aa' } }).png().toBuffer();
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png });

  const assembly = join(root, kraTaskPaths.characterAssembled);
  const shadow = join(root, kraTaskPaths.characterShadowed);
  await mkdir(join(assembly, '..'), { recursive: true });
  await mkdir(join(shadow, '..'), { recursive: true });
  await writeFile(assembly, kra);
  await writeFile(shadow, kra);

  const snapshot = initialAngleSnapshot([64, 64], parseRigCatalog(xml).layers);
  await saveStepSnapshot(root, step, snapshot);

  const task = await seedModel(t, root);
  await assert.rejects(readCubismSources(root, { ...task.state, to: 'nine-axis' }), /物理模型/);
  const sources = await readCubismSources(root, task.state);
  assert.equal(sources.document, assembly);
  assert.equal(sources.rig?.parameters.bindings[0].id, 'headXY');
  assert.ok(sources.rig?.forms.has('head-xy'));
  const files = ['character.kra', 'deformers.json', 'parameters.json', 'forms/head-xy.json'];
  const archive = { ...task.state, archive: true };
  const manifest = () => writeFile(join(root, 'manifest.json'), JSON.stringify({
    format: 'live2d-export', files: Object.fromEntries(files.map(path => [path, {}])),
  }));
  await manifest();
  await writeFile(join(root, 'motions.json'), 'unlisted draft');
  assert.deepEqual((await readCubismSources(root, archive)).rig?.parameters, sources.rig?.parameters);
  files.pop();
  await manifest();
  await assert.rejects(readCubismSources(root, archive), /published snapshot/);
  await rm(join(root, 'motions.json'));
  await rm(join(root, 'parameters.json'));
  const saved = await readCubismSources(root, task.state);
  assert.deepEqual(saved.rig?.parameters, sources.rig?.parameters);
  assert.notEqual(saved.document, assembly);
  await writeFile(join(root, 'parameters.json'), '{}');
  assert.deepEqual((await readCubismSources(root, task.state)).rig?.parameters, sources.rig?.parameters);
});
