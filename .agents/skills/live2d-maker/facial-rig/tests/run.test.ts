import { authorFacialTonguePoses } from './tongue-fixture.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { resolveGroup } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { facialBindingsForStage, type FacialRigStage } from '../../shared/facial-rig.ts';
import type { AgentResult, AgentTask } from '../../shared/agents/dispatcher.ts';
import { defaultKnowledgeDirectory, stepKnowledge } from '../../shared/knowledge.ts';
import { ToolCatalog } from '../../shared/harness/tool-config.ts';
import { shadowBindingsPath } from '../../nine-axis/angle-artwork.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { validateFacialDelivery } from '../delivery.ts';
import { readFacialSnapshot } from '../preparation.ts';
import { runWorkflow } from '../run.ts';

/** 在临时任务里准备上游九轴快照，供 runWorkflow 发现。 */
async function prepareUpstream(root: string, withTongue = false): Promise<string> {
  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  const specs = [
    ['eye-l-lid', 'face/eyes/eye_left/upper_eyelid'],
    ['eye-l-lash', 'face/eyes/eye_left/upper_eyelashes'],
    ['eye-l-sclera', 'face/eyes/eye_left/sclera'],
    ['eye-l-iris', 'face/eyes/eye_left/iris'],
    ['eye-r-lid', 'face/eyes/eye_right/upper_eyelid'],
    ['eye-r-lash', 'face/eyes/eye_right/upper_eyelashes'],
    ['eye-r-sclera', 'face/eyes/eye_right/sclera'],
    ['eye-r-iris', 'face/eyes/eye_right/iris'],
    ['brow-l', 'face/eyebrows/eyebrow_left'],
    ['brow-r', 'face/eyebrows/eyebrow_right'],
    ['mouth-in', 'face/mouth/mouth_interior'],
    ['lip-u', 'face/mouth/upper_lip'],
    ['lip-l', 'face/mouth/lower_lip'],
  ];
  const entries = specs.map(([id, name]) => `<layer uuid="{${id}}" name="${name}" nodetype="paintlayer"/>`);
  if (withTongue) entries.unshift('<layer uuid="{native-outer}" name="face/mouth/tongue_out" nodetype="paintlayer" visible="0"/>');
  if (withTongue) entries.push('<layer uuid="{tongue}" name="face/mouth/tongue" nodetype="paintlayer" filename="layer1" visible="1"/>');
  const kra = zipSync({
    'maindoc.xml': strToU8(`<DOC><IMAGE width="24" height="20"><layers>${entries.join('')}</layers></IMAGE></DOC>`),
    ...(withTongue ? { 'layers/layer1': strToU8('tongue-pixels') } : {}),
  });
  await writeFile(join(root, kraTaskPaths.characterAssembled), kra);
  const { canvas, layers } = parseKraCatalog(kra);
  await saveStepSnapshot(root, upstream, initialAngleSnapshot(canvas, layers));
  await writeFile(join(root, upstream, '.completed'), '');
  return upstream;
}

const kraStageAgents = (task: string, onClean?: (kraPath: string) => Promise<void>) => ({
  async run(agent: AgentTask) {
    if (agent.step === 'facial_rig_artwork') {
      await writeFile(join(task, 'facial-rig/step01_artwork/notes.md'), '基础五官与嘴唇构型齐全，无需补绘。\n');
      return { text: '{"error":null}', harness: 'claude', threadId: 'artwork-fixture' } as AgentResult;
    }
    assert.equal(agent.step, 'facial_rig_clean_overlays');
    if (onClean) await onClean(join(task, 'facial-rig/step02_clean-overlays/character-facial.kra'));
    await writeFile(join(task, 'facial-rig/step02_clean-overlays/notes.md'), '已确认所有非基础特殊表情图案在 KRA 中关闭默认开关。\n');
    return { text: '{"error":null}', harness: 'claude', threadId: 'clean-fixture' } as AgentResult;
  },
});

test('五官专用工具不进入共享目录，视线轮独立装配', () => {
  const shared = new ToolCatalog();
  const head = stepKnowledge('nine-axis', 'step03_angles');
  for (const name of ['fit_facial_aperture', 'review_facial_pose']) {
    assert.ok(!shared.names().includes(name));
    assert.ok(!head.toolNames('main').includes(name));
  }
  const eyes = stepKnowledge('facial-rig', 'step92_legacy-eyes');
  const [left, right, gaze] = eyes.rounds('main').map(round => eyes.files('main', undefined, round));
  assert.ok(left.some(path => right.includes(path)));
  assert.ok(gaze.length && gaze.every(path => !left.includes(path) && !right.includes(path)));
  const mouth = stepKnowledge('facial-rig', 'step03_mouth');
  assert.ok(mouth.files('main').length > 0);
});

test('step01_artwork 与 step02_clean-overlays 自动传递累计表且不新增五官参数，step03_mouth 直接承接并制作 4×4 嘴形', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-run-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task, true);
  await mkdir(join(task, 'shadow/step01_mask'), { recursive: true });
  await writeFile(join(task, 'shadow/step01_mask/shadows.json'), '{"version":1,"bindings":[]}\n');

  const artSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step01_artwork' }, { agents: kraStageAgents(task) });
  assert.match(artSummary, /step01_artwork/);
  const artDir = join(task, 'facial-rig/step01_artwork');
  for (const name of ['character-facial.kra', 'deformers.json', 'parameters.json', 'shadows.json', 'source.json', 'facial_parts_manifest.json', 'notes.md']) {
    assert.ok((await stat(join(artDir, name))).size > 0, name);
  }
  assert.equal(JSON.parse(await readFile(join(artDir, 'parameters.json'), 'utf8')).parameters.some((spec: { id: string }) => spec.id === 'ParamMouthOpenY'), false);

  const cleanSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step02_clean-overlays' }, { agents: kraStageAgents(task) });
  assert.match(cleanSummary, /step02_clean-overlays/);
  const cleanDir = join(task, 'facial-rig/step02_clean-overlays');
  for (const name of ['character-facial.kra', 'deformers.json', 'parameters.json', 'shadows.json', 'source.json', 'facial_parts_manifest.json', 'notes.md']) {
    assert.ok((await stat(join(cleanDir, name))).size > 0, name);
  }
  assert.equal(JSON.parse(await readFile(join(cleanDir, 'parameters.json'), 'utf8')).parameters.some((spec: { id: string }) => spec.id === 'ParamMouthOpenY'), false);
  assert.equal(shadowBindingsPath(task, 'facial-rig/step03_mouth'), 'facial-rig/step02_clean-overlays/shadows.json');

  // step03_mouth 直接继承 step02_clean-overlays，新增 ParamMouthOpenY × ParamMouthForm（4×4）与 ParamTongue，不写 vtube.json。
  const mouthSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step03_mouth' }, {
    agents: {
      async run() {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'facial-rig/step02_clean-overlays/character-facial.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const [plan] = facialBindingsForStage('mouth', 0);
        const group = resolveGroup(snapshot.forms, plan.source);
        snapshot.forms.set(plan.source, {
          ...group,
          poses: { ...group.poses, ...Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])) },
        });
        await saveStepSnapshot(task, 'facial-rig/step03_mouth', authorFacialTonguePoses(snapshot));
        await writeFile(join(task, 'facial-rig/step03_mouth/notes.md'), '4x4 mouth ok');
        return { text: '{"error":null}' } as AgentResult;
      },
    },
  });
  assert.match(mouthSummary, /step03_mouth/);
  await validateFacialDelivery(task, 'facial-rig/step03_mouth');
  const mouth = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'facial-rig/step02_clean-overlays/character-facial.kra');
  const extended = resolveGroup(mouth.snapshot.forms, 'facial-mouth').poses['mouth-tongue-full-0_5'];
  assert.equal(extended.tongue.visible, false);
  assert.equal(extended['native-outer'].visible, true);
  assert.equal(mouth.snapshot.layers.some(layer => layer.name.endsWith('tongue_outer')), false);
  assert.equal(Object.values(extended).filter(form => form.visible === true).length, 1);
  const mouthParams = JSON.parse(await readFile(join(task, 'facial-rig/step03_mouth/parameters.json'), 'utf8'));
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamMouthOpenY').length, 1);
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamMouthForm').length, 1);
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamTongue').length, 1);
  assert.equal(mouthParams.parameters.some((spec: { id: string }) => spec.id === 'ParamEyeLOpen'), false);
  await assert.rejects(stat(join(task, 'facial-rig/step03_mouth/vtube.json')), { code: 'ENOENT' });

  // step04_brows 继承 step03_mouth，仅新增六轴眉部参数（ParamBrowLY/RY、Angle、Form），不写 vtube.json。
  const browsSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step04_brows' }, {
    agents: {
      async run() {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step04_brows', 'facial-rig/step02_clean-overlays/character-facial.kra');
        for (const plan of facialBindingsForStage('brows')) {
          const uuid = plan.source === 'facial-brow-left' ? 'brow-l' : 'brow-r';
          const layer = snapshot.layers.find(item => item.uuid === uuid)!;
          const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
          const group = resolveGroup(snapshot.forms, plan.source);
          const poses = { ...group.poses };
          for (const pose of plan.poses) poses[pose] = { [uuid]: { cols: 2, rows: 2, points } };
          snapshot.forms.set(plan.source, { ...group, poses });
        }
        await saveStepSnapshot(task, 'facial-rig/step04_brows', snapshot);
        await writeFile(join(task, 'facial-rig/step04_brows/notes.md'), '6-axis brows ok');
        return { text: '{"error":null}' } as AgentResult;
      },
    },
  });
  assert.match(browsSummary, /step04_brows/);
  await validateFacialDelivery(task, 'facial-rig/step04_brows');
  const browsParams = JSON.parse(await readFile(join(task, 'facial-rig/step04_brows/parameters.json'), 'utf8'));
  assert.equal(browsParams.parameters.filter((spec: { id: string }) => spec.id.startsWith('ParamBrow')).length, 6);
  assert.equal(browsParams.parameters.some((spec: { id: string }) => spec.id === 'ParamEyeLOpen'), false);
  await assert.rejects(stat(join(task, 'facial-rig/step04_brows/vtube.json')), { code: 'ENOENT' });

  const summary = await runWorkflow({ name: 'demo', dir: root, step: 'step91_legacy-preparation' });
  assert.match(summary, /step91_legacy-preparation/);

  // 交付文件必须落在 facial-rig/<step>，不能写进任务根目录。
  const step = join(task, 'facial-rig/step91_legacy-preparation');
  for (const name of ['deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md']) {
    assert.ok((await stat(join(step, name))).size > 0, name);
  }
  const source = JSON.parse(await readFile(join(step, 'source.json'), 'utf8'));
  assert.equal(source.document, 'facial-rig/step02_clean-overlays/character-facial.kra');
  assert.equal(source.shadows, 'facial-rig/step02_clean-overlays/shadows.json');
  const parameters = JSON.parse(await readFile(join(step, 'parameters.json'), 'utf8'));
  assert.equal(parameters.parameters.filter((spec: { id: string }) => spec.id === 'ParamEyeLOpen').length, 1);
});

test('单步运行会按 needs 解析已完成的前置步骤', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-step-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step02_clean-overlays' } }, { agents: kraStageAgents(task) });

  // 前置已完成时，单步运行必须进入制作阶段，而不是在 needs 解析处报缺少步骤。
  const agents = { run: async () => { throw Error('fake agent stop'); } };
  await assert.rejects(
    () => runWorkflow({ name: 'demo', dir: root, step: 'step03_mouth' }, { agents: agents as never }),
    /fake agent stop/,
  );
});

test('眼部可停在指定轮次，继续时保护已验收的实际落盘成果', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-eye-rounds-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  const setupAgents = {
    async run(agent: AgentTask) {
      if (agent.step === 'facial_rig_mouth') {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'facial-rig/step02_clean-overlays/character-facial.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const [plan] = facialBindingsForStage('mouth', 0);
        const group = resolveGroup(snapshot.forms, plan.source);
        snapshot.forms.set(plan.source, { ...group, poses: { ...group.poses, ...Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])) } });
        await saveStepSnapshot(task, 'facial-rig/step03_mouth', snapshot);
        await writeFile(join(task, 'facial-rig/step03_mouth/notes.md'), 'mouth ok');
        return { text: '{"error":null}' } as AgentResult;
      }
      if (agent.step === 'facial_rig_brows') {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step04_brows', 'facial-rig/step02_clean-overlays/character-facial.kra');
        for (const plan of facialBindingsForStage('brows')) {
          const uuid = plan.source === 'facial-brow-left' ? 'brow-l' : 'brow-r';
          const layer = snapshot.layers.find(item => item.uuid === uuid)!;
          const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
          const group = resolveGroup(snapshot.forms, plan.source);
          const poses = { ...group.poses };
          for (const pose of plan.poses) poses[pose] = { [uuid]: { cols: 2, rows: 2, points } };
          snapshot.forms.set(plan.source, { ...group, poses });
        }
        await saveStepSnapshot(task, 'facial-rig/step04_brows', snapshot);
        await writeFile(join(task, 'facial-rig/step04_brows/notes.md'), 'brows ok');
        return { text: '{"error":null}' } as AgentResult;
      }
      return kraStageAgents(task).run(agent);
    },
  };
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step91_legacy-preparation' } }, { agents: setupAgents });
  const eyes = { name: 'demo', dir: root, step: 'step92_legacy-eyes' };
  const step = 'facial-rig/step92_legacy-eyes';
  const facialKra = 'facial-rig/step02_clean-overlays/character-facial.kra';
  const writePoses = async (ids: string[], delta = 3) => {
    const { snapshot } = await readFacialSnapshot(task, step, facialKra);
    const layer = snapshot.layers.find(item => item.uuid === 'eye-l-lid')!;
    const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (coordinate, index) => coordinate + (index % 2 ? delta : 0));
    for (const plan of facialBindingsForStage('eyes').filter(plan => ids.includes(plan.id))) {
      const group = resolveGroup(snapshot.forms, plan.source);
      const targetUuid = plan.id === 'eye-r-open' ? 'eye-r-lid' : 'eye-l-lid';
      snapshot.forms.set(plan.source, { ...group, poses: { ...group.poses, ...Object.fromEntries(plan.poses.map(pose =>
        [pose, { [targetUuid]: { cols: 2, rows: 2, points } }])) } });
    }
    await saveStepSnapshot(task, step, snapshot);
  };
  const success = { text: '{"error":null}', harness: 'claude', threadId: 'fixture' } as AgentResult;
  let authored = 0;
  await runWorkflow({ ...eyes, toEyeRound: 'initial' }, { agents: { async run() {
    authored++;
    await writePoses(['eye-l-open']);
    return success;
  } } });
  assert.equal(authored, 1);
  await assert.rejects(stat(join(task, step, '.completed')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(join(task, step, 'rounds.json'), 'utf8')), ['initial']);
  await assert.rejects(() => runWorkflow(eyes, { agents: { async run() {
    await writePoses(['eye-l-open'], 8);
    return success;
  } } }), /forms\..*facial-eye-left/);
  assert.deepEqual(JSON.parse(await readFile(join(task, step, 'rounds.json'), 'utf8')), ['initial']);
  await writePoses(['eye-l-open']);
  const calls: string[] = [];
  await runWorkflow({ ...eyes, resume: true }, { agents: { async run(agent) {
    calls.push(agent.name);
    const right = calls.length === 1;
    await writePoses(right ? ['eye-r-open'] : ['eye-ball-x', 'eye-ball-y']);
    if (!right) await writeFile(join(task, step, 'notes.md'), 'fixture notes');
    return success;
  } } });
  assert.deepEqual(JSON.parse(await readFile(join(task, step, 'rounds.json'), 'utf8')), ['initial', 'right', 'gaze']);
  assert.equal(calls.length, 2);
  await stat(join(task, step, '.completed'));
  assert.equal(JSON.parse(await readFile(join(task, step, 'validation.json'), 'utf8')).bindings.length, 4);
});

test('上游眼部变化时重新继承，眉毛和嘴形保留已制作结果', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rebase-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const upstream = await prepareUpstream(task);
  const document = 'facial-rig/step02_clean-overlays/character-facial.kra';
  const taskOptions = { name: 'demo', dir: root };
  const makePoses = async (step: string, stage: FacialRigStage, ids?: string[], shift = 3) => {
    const relative = 'facial-rig/' + step;
    const { snapshot } = await readFacialSnapshot(task, relative, document);
    const layer = snapshot.layers.find(item => item.uuid === 'eye-l-lid')!;
    const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (value, index) => value + (index % 2 ? shift : 0));
    for (const plan of facialBindingsForStage(stage).filter(plan => plan.id !== 'mouth-tongue' && (!ids || ids.includes(plan.id)))) {
      const group = resolveGroup(snapshot.forms, plan.source);
      const targetUuid = stage === 'brows' ? (plan.id.startsWith('brow-r') ? 'brow-r' : 'brow-l')
        : stage === 'mouth' ? 'mouth-in'
          : plan.id.includes('-r-') ? 'eye-r-lid' : 'eye-l-lid';
      const poses = { ...group.poses };
      for (const pose of plan.poses) poses[pose] = { [targetUuid]: { cols: 2, rows: 2, points } };
      snapshot.forms.set(plan.source, { ...group, poses });
    }
    await saveStepSnapshot(task, relative, snapshot);
    await writeFile(join(task, relative, 'notes.md'), 'fixture receipt');
  };
  const eyeCalls = [['eye-l-open'], ['eye-r-open'], ['eye-ball-x', 'eye-ball-y']];
  const stages: Record<string, [string, FacialRigStage]> = {
    facial_rig_mouth: ['step03_mouth', 'mouth'],
    facial_rig_brows: ['step04_brows', 'brows'],
    facial_rig_eyes: ['step92_legacy-eyes', 'eyes'],
    facial_rig_smile: ['step94_legacy-smile', 'smile'],
  };
  const calls: string[] = [];
  const agents = { async run(agent: AgentTask) {
    calls.push(agent.step!);
    if (agent.step === 'facial_rig_artwork' || agent.step === 'facial_rig_clean_overlays') {
      assert.ok(agent.tools!.some(tool => tool.name === 'krita'));
      const dir = agent.step === 'facial_rig_artwork' ? 'step01_artwork' : 'step02_clean-overlays';
      await writeFile(join(task, 'facial-rig', dir, 'notes.md'), 'fixture kra ok');
      return { text: '{"error":null}' } as AgentResult;
    }
    assert.ok(agent.tools!.some(tool => tool.name === 'inspect_paramaters'));
    const [step, stage] = stages[agent.step!];
    assert.ok(agent.prompt.includes(task));
    await makePoses(step, stage, stage === 'eyes' ? eyeCalls.shift() : undefined);
    return { text: '{"error":null}' } as AgentResult;
  } };
  await runWorkflow(taskOptions, { agents });
  const final = 'facial-rig/step95_legacy-verify';
  const output = await readFacialSnapshot(task, final, document);
  const headSource = output.snapshot.parameters.bindings.find(binding => binding.id === 'headXY')!.source;
  assert.ok(headSource.startsWith(upstream + '/forms/'));
  await assert.rejects(stat(join(task, final, 'forms', headSource.split('/').at(-1)!)), { code: 'ENOENT' });
  calls.length = 0;
  await writeFile(join(task, final, 'parameters.json'), '{');
  await runWorkflow(taskOptions, { agents });
  assert.deepEqual(calls, []);
  assert.deepEqual((await readFacialSnapshot(task, final, document)).snapshot.parameters, output.snapshot.parameters);
  await rm(join(task, final, 'forms/facial-eye-left.json'));
  await runWorkflow(taskOptions, { agents });
  assert.deepEqual(calls, []);
  assert.deepEqual((await readFacialSnapshot(task, final, document)).snapshot.forms, output.snapshot.forms);
  await makePoses('step92_legacy-eyes', 'eyes', ['eye-r-open'], 6);
  calls.length = 0;
  await runWorkflow(taskOptions, { agents });
  const updated = await readFacialSnapshot(task, final, document);
  assert.deepEqual(calls, ['facial_rig_smile'], '笑眼复核变化后的闭合姿势');
  assert.deepEqual(updated.snapshot.forms.get('facial-mouth'), output.snapshot.forms.get('facial-mouth'));
  assert.deepEqual(updated.snapshot.forms.get('facial-brow-left'), output.snapshot.forms.get('facial-brow-left'));
  assert.notDeepEqual(updated.snapshot.forms.get('facial-eye-right'), output.snapshot.forms.get('facial-eye-right'));
});

test('step01_artwork 拦截未挂入上游父变形器的新建可见五官图层，用 edit_deformer 挂回后放行', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-attach-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const upstream = await prepareUpstream(task);
  const { snapshot: upSnap } = await readFacialSnapshot(task, upstream, kraTaskPaths.characterAssembled);
  upSnap.deformers = {
    version: 3,
    kind: 'deformer-tree',
    deformers: [{ id: 'HeadFace', kind: 'warp', parent: null, bbox: [0, 0, 24, 20] }],
    parents: Object.fromEntries(upSnap.layers.map(layer => [layer.uuid, 'HeadFace'])),
  };
  await saveStepSnapshot(task, upstream, upSnap);

  let turns = 0;
  let repairPrompt = '';
  const signal = new AbortController().signal;
  const summary = await runWorkflow({ name: 'demo', dir: root, step: 'step01_artwork' }, {
    agents: {
      async run(agent: AgentTask) {
        turns++;
        const inspectRig = agent.tools!.find(tool => tool.name === 'inspect_rig')!;
        const editDeformer = agent.tools!.find(tool => tool.name === 'edit_deformer')!;
        assert.ok(inspectRig && editDeformer);
        if (turns === 1) {
          // 模拟 Krita 新拆分出一条可见睫毛图层但尚未挂回上游父变形器。
          const kraPath = join(task, 'facial-rig/step01_artwork/character-facial.kra');
          const baseXml = `<layer uuid="{eye-l-lid}" name="face/eyes/eye_left/upper_eyelid" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-l-lash}" name="face/eyes/eye_left/upper_eyelashes" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-l-lash-new}" name="图层_99" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-l-sclera}" name="face/eyes/eye_left/sclera" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-l-iris}" name="face/eyes/eye_left/iris" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-r-lid}" name="face/eyes/eye_right/upper_eyelid" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-r-lash}" name="face/eyes/eye_right/upper_eyelashes" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-r-sclera}" name="face/eyes/eye_right/sclera" nodetype="paintlayer"/>`
            + `<layer uuid="{eye-r-iris}" name="face/eyes/eye_right/iris" nodetype="paintlayer"/>`
            + `<layer uuid="{brow-l}" name="face/eyebrows/eyebrow_left" nodetype="paintlayer"/>`
            + `<layer uuid="{brow-r}" name="face/eyebrows/eyebrow_right" nodetype="paintlayer"/>`
            + `<layer uuid="{mouth-in}" name="face/mouth/mouth_interior" nodetype="paintlayer"/>`
            + `<layer uuid="{lip-u}" name="face/mouth/upper_lip" nodetype="paintlayer"/>`
            + `<layer uuid="{lip-l}" name="face/mouth/lower_lip" nodetype="paintlayer"/>`;
          await writeFile(kraPath, zipSync({ 'maindoc.xml': strToU8(`<DOC><IMAGE width="24" height="20"><layers>${baseXml}</layers></IMAGE></DOC>`) }));
          const layersDir = join(task, 'facial-rig/step01_artwork/layers');
          await mkdir(layersDir, { recursive: true });
          const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
          for (const uuid of [
            'eye-l-lid', 'eye-l-lash', 'eye-l-lash-new', 'eye-l-sclera', 'eye-l-iris',
            'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris',
            'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l',
          ]) {
            await writeFile(join(layersDir, `${uuid}.png`), png1x1);
          }
          await writeFile(join(task, 'facial-rig/step01_artwork/notes.md'), '已拆分睫毛图层。\n');
          return { text: '{"error":null}', harness: 'claude', threadId: 'attach-fixture' } as AgentResult;
        }
        repairPrompt = agent.prompt;
        const inspectOut = await inspectRig.execute({}, signal);
        const textBlock = inspectOut.contentItems.find(item => item.type === 'inputText');
        assert.ok(textBlock && textBlock.type === 'inputText');
        const inspected = JSON.parse(textBlock.text);
        const query = agent.tools!.find(tool => tool.name === 'inspect_paramaters');
        assert.ok(query);
        const [answer] = (await query.execute({ group: 'head' }, signal)).contentItems;
        assert.equal(answer.type, 'inputText');
        const { revision, head } = JSON.parse(answer.text);
        assert.equal(revision, inspected.revision);
        assert.ok(head.some((entry: { id: string }) => entry.id === 'ParamAngleX'));
        // 不能改动已有图层的父变形器归属。
        const forbidden = await editDeformer.execute({
          revision: inspected.revision,
          operations: [{ op: 'reparent', targetId: 'eye-l-lid', parent: null, preserveWorld: false }],
        }, signal).catch(error => ({ success: false, contentItems: [{ type: 'inputText' as const, text: String(error) }] }));
        assert.equal(forbidden.success, false);
        const forbiddenText = forbidden.contentItems.find(item => item.type === 'inputText');
        assert.ok(forbiddenText && forbiddenText.type === 'inputText');
        assert.match(forbiddenText.text, /不能改动已有图层/);
        // 为新建图层挂回上游父变形器。
        const reparented = await editDeformer.execute({
          revision: inspected.revision,
          operations: [{ op: 'reparent', targetId: 'eye-l-lash-new', parent: 'HeadFace', preserveWorld: false }],
        }, signal);
        assert.equal(reparented.success, true);
        return { text: '{"error":null}', harness: 'claude', threadId: 'attach-fixture' } as AgentResult;
      },
    },
  });
  assert.match(summary, /step01_artwork/);
  assert.equal(turns, 2);
  assert.match(repairPrompt, /图层_99/);
  assert.match(repairPrompt, /eye-l-lash-new/);
  const saved = JSON.parse(await readFile(join(task, 'facial-rig/step01_artwork/deformers.json'), 'utf8'));
  assert.equal(saved.parents['eye-l-lash-new'], 'HeadFace');
  assert.equal(saved.parents['eye-l-lid'], 'HeadFace');
});

test('step03_mouth 可用 edit_parameter 自主调整 ParamMouthOpenY 默认值与 rest 格，同时保护上游参数', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-mouth-param-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step02_clean-overlays' } }, { agents: kraStageAgents(task) });

  const signal = new AbortController().signal;
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_mouth' }, {
    agents: {
      async run(agent: AgentTask) {
        const layersDir = join(task, 'facial-rig/step03_mouth/layers');
        await mkdir(layersDir, { recursive: true });
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
        for (const uuid of [
          'eye-l-lid', 'eye-l-lash', 'eye-l-sclera', 'eye-l-iris',
          'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris',
          'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l',
        ]) {
          await writeFile(join(layersDir, `${uuid}.png`), png1x1);
        }
        const inspectParameters = agent.tools!.find(tool => tool.name === 'inspect_paramaters')!;
        const editParam = agent.tools!.find(tool => tool.name === 'edit_parameter')!;
        const inspectOut = await inspectParameters.execute({ include: ['parameters'] }, signal);
        const textBlock = inspectOut.contentItems.find(item => item.type === 'inputText');
        assert.ok(textBlock && textBlock.type === 'inputText');
        const inspected = JSON.parse(textBlock.text);

        // 不能修改上游头部参数，且工具应返回结构化错误而非抛出异常。
        const forbidden = await editParam.execute({
          revision: inspected.revision,
          operations: [{ op: 'set_parameter', parameter: { id: 'ParamAngleX', min: -40, max: 40, default: 0 } }],
        }, signal);
        assert.equal(forbidden.success, false);
        assert.match(JSON.stringify(forbidden.contentItems), /ParamAngleX/);

        // 未在 parameter-catalog.js 注册的参数 ID 应返回结构化错误而非抛出异常。
        const unregistered = await editParam.execute({
          revision: inspected.revision,
          operations: [{ op: 'set_parameter', parameter: { id: 'ParamMadeUpThing', min: 0, max: 1, default: 0 } }],
        }, signal);
        assert.equal(unregistered.success, false);
        assert.match(JSON.stringify(unregistered.contentItems), /未注册|标准参数目录/);

        // 自主将微张原画的 rest 放到 OpenY=0.25，并把 OpenY=0 设为闭口关键形。
        const updated = await editParam.execute({
          revision: inspected.revision,
          operations: [
            { op: 'set_parameter', parameter: { id: 'ParamMouthOpenY', name: '嘴部开合', min: 0, max: 1, default: 0.25 } },
            {
              op: 'set_binding',
              binding: {
                id: 'mouth-shape',
                source: 'facial-mouth',
                mode: 'primary',
                axes: [
                  { parameterId: 'ParamMouthForm', keys: [-1, 0, 1] },
                  { parameterId: 'ParamMouthOpenY', keys: [0, 0.25, 1] },
                ],
                keyforms: {
                  '0,0': 'mouth-closed-frown', '1,0': 'mouth-closed-neutral', '2,0': 'mouth-closed-smile',
                  '0,1': 'mouth-parted-frown', '1,1': 'rest', '2,1': 'mouth-parted-smile',
                  '0,2': 'mouth-open-frown', '1,2': 'mouth-open-a', '2,2': 'mouth-open-smile',
                },
              },
            },
          ],
        }, signal);
        assert.equal(updated.success, true);

        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'facial-rig/step02_clean-overlays/character-facial.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const group = resolveGroup(snapshot.forms, 'facial-mouth');
        snapshot.forms.set('facial-mouth', {
          ...group,
          poses: {
            ...group.poses,
            'mouth-closed-frown': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-closed-neutral': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-closed-smile': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-parted-frown': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-parted-smile': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-open-frown': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-open-a': { 'mouth-in': { cols: 2, rows: 2, points } },
            'mouth-open-smile': { 'mouth-in': { cols: 2, rows: 2, points } },
          },
        });
        await saveStepSnapshot(task, 'facial-rig/step03_mouth', snapshot);
        await writeFile(join(task, 'facial-rig/step03_mouth/notes.md'), '自由设定 rest=0.25 并完成嘴形。\n');
        return { text: '{"error":null}' } as AgentResult;
      },
    },
  });

  const savedParams = JSON.parse(await readFile(join(task, 'facial-rig/step03_mouth/parameters.json'), 'utf8'));
  assert.equal(savedParams.parameters.find((p: { id: string }) => p.id === 'ParamMouthOpenY').default, 0.25);
  assert.equal(savedParams.bindings.find((b: { id: string }) => b.id === 'mouth-shape').keyforms['1,1'], 'rest');
});
