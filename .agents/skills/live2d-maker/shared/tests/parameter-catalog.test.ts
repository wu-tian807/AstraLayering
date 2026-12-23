import assert from 'node:assert/strict';
import { test } from 'node:test';
import { standardParameter } from '../deformer/parameter-defaults.ts';
import { buildParameterCatalog, clampParameter, PARAMETER_GROUPS, STANDARD_PARAM_IDS, standardParameterIds } from '../deformer/parameter-catalog.js';
import type { ParameterDocument, PhysicsDocument, PhysicsGroupDef, VTubeParameterSetting } from '../deformer/types.js';
import { knowledgeSteps } from '../knowledge-steps.ts';
import { stepKnowledge } from '../knowledge.ts';
import { ToolCatalog } from '../harness/tool-config.ts';

const params = (...ids: string[]): ParameterDocument => ({
  kind: 'parameters', version: 1, bindings: [],
  parameters: ids.map(id => ({ id, min: -4, max: 17, default: 2 })),
});
const setting = (target: string): VTubeParameterSetting => ({
  Input: 'FaceAngleX', OutputLive2D: target, InputRangeLower: -25, InputRangeUpper: 25,
  OutputRangeLower: -4, OutputRangeUpper: 17, Smoothing: 15,
});
const chain = (param: string, output: string): PhysicsGroupDef => ({
  id: output, inputs: [{ param, type: 'x', weight: 100 }],
  outputs: [{ param: output, type: 'angle', weight: 100, scale: 1, vertexIndex: 1 }],
  normalization: { position: { minimum: -1, maximum: 1, default: 0 }, angle: { minimum: -30, maximum: 30, default: 0 } },
  vertices: [
    { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
    { position: [0, 5], mobility: 1, delay: 1, acceleration: 1, radius: 5 },
  ],
});

test('every registered ID has a default for first use and excludes synthetic pose drivers', () => {
  const ids = Object.values(standardParameterIds()).flat();
  assert.deepEqual(new Set(ids), STANDARD_PARAM_IDS);
  assert.deepEqual(standardParameterIds('position').position, ['ParamBodyPosX', 'ParamBodyPosZ']);
  for (const id of ids) assert.equal(standardParameter(id, [])?.id, id);
  assert.equal(standardParameter('ParamHeadInputX', []), undefined);
  assert.equal(standardParameter('ParamBodyInputX', []), undefined);
  assert.equal(standardParameter('ParamBodyPosInputX', []), undefined);
  assert.equal(standardParameter('ParamEyeLOpen', [])?.default, 1);
  assert.equal(standardParameter('ParamMadeUp', []), undefined);
});

test('only present standard IDs have fixed groups, ranges come from the snapshot', () => {
  const parameters = params('ParamBodyCustom', 'ParamBodyPosZ', 'ParamBodyPosX', 'ParamAngleZ',
    'ParamAngleX', 'ParamBodyAngleY', 'ParamEyeLOpen', 'ParamSwing_Test_0');
  const catalog = buildParameterCatalog({ parameters });
  assert.deepEqual(catalog.groups.map(g => [g.key, g.items.map(p => p.spec.id)]), [
    ['face', ['ParamEyeLOpen']], ['head', ['ParamAngleX', 'ParamAngleZ']], ['body', ['ParamBodyAngleY']],
    ['position', ['ParamBodyPosX', 'ParamBodyPosZ']],
    ['other', ['ParamBodyCustom', 'ParamSwing_Test_0']],
  ]);
  assert.deepEqual(catalog.inputs[0].spec, { id: 'ParamEyeLOpen', min: -4, max: 17, default: 2 });
  assert.equal(catalog.inputs.length, parameters.parameters.length);
  assert.equal(catalog.signals.size, 0);
  const schema = new ToolCatalog().get('inspect_paramaters').inputSchema as { properties: { group: { enum: string[] } } };
  assert.deepEqual(schema.properties.group.enum, Object.keys(PARAMETER_GROUPS).filter(k => k !== 'vtube'));
});

test('physics outputs and locks are dynamic, and legacy pose-drive graphs resolve drivers from physics groups', () => {
  const parameters = params('ParamAngleX', 'ParamHeadInputX', 'ParamBodyAngleX', 'custom', 'locked');
  const vtube = { ParameterSettings: ['ParamAngleX', 'locked', 'missing', 'ParamHeadInputX', 'ParamBodyAngleX'].map(setting) };
  const physics: PhysicsDocument = { version: 2, kind: 'physics3', groups: [
    chain('ParamHeadInputX', 'ParamAngleX'), chain('ParamAngleX', 'custom'),
  ] };
  const catalog = buildParameterCatalog({ parameters, physics, vtube }, ['locked']);
  assert.deepEqual(catalog.inputs.map(p => p.spec.id), ['ParamBodyAngleX', 'ParamHeadInputX']);
  assert.deepEqual(catalog.inputs.filter(p => p.physicsInput).map(p => p.spec.id), ['ParamHeadInputX']);
  assert.deepEqual([...catalog.outputs], ['ParamAngleX', 'custom']);
  assert.deepEqual(catalog.views.outputs.groups.map(g => [g.key, g.items.map(e => e.spec.id)]),
    [['head', ['ParamAngleX']], ['other', ['custom']]]);
  assert.equal(catalog.views.inputs.count, 2);
  assert.equal(catalog.views.outputs.count, 2);
  assert.equal(catalog.views.all.count, 5);
  assert.equal(catalog.byId.get('ParamAngleX')?.group, 'head');
  assert.equal(catalog.byId.get('ParamAngleX')?.driver, 'ParamHeadInputX');
  assert.equal(catalog.byId.get('ParamAngleX')?.physicsInput, undefined);
  assert.equal(catalog.byId.get('ParamAngleX')?.mappings.length, 0);
  assert.deepEqual(catalog.signals.get('FaceAngleX'), vtube.ParameterSettings.slice(3));
  assert.deepEqual(catalog.inactive.map(p => p.reason), ['物理输出', '本轮锁定', '目标不存在']);
  const unlocked = buildParameterCatalog({ parameters, vtube });
  assert.equal(unlocked.inputs.length, 5);
  assert.equal(unlocked.views.outputs.count, 0);
  assert.equal(unlocked.byId.get('ParamAngleX')?.driver, undefined);
  assert.ok(unlocked.views.inputs.groups.some(g => g.items.some(e => e.spec.id === 'custom')));
  assert.equal(unlocked.signals.get('FaceAngleX')?.length, 4);
});

test('every rig preview step grants the read-only parameter query alongside it', () => {
  for (const { section, step } of knowledgeSteps) {
    const tools = stepKnowledge(section, step).toolNames('main');
    assert.equal(tools.includes('inspect_paramaters'), tools.includes('view_rig'), section + '/' + step);
  }
});

test('clampParameter clamps normal parameters and wraps repeat parameters modulo their span', () => {
  const normal = { id: 'ParamPinwheel', min: 0, max: 4, default: 0 };
  assert.equal(clampParameter(normal, -1), 0);
  assert.equal(clampParameter(normal, 2.5), 2.5);
  assert.equal(clampParameter(normal, 9.5), 4);

  const repeated = { id: 'ParamPinwheel', min: 0, max: 4, default: 0, repeat: true };
  assert.equal(clampParameter(repeated, 0), 0);
  assert.equal(clampParameter(repeated, 4), 4);
  assert.equal(clampParameter(repeated, 4.5), 0.5);
  assert.equal(clampParameter(repeated, 80), 0);
  assert.equal(clampParameter(repeated, 81.25), 1.25);
  assert.equal(clampParameter(repeated, -0.5), 3.5);
});
