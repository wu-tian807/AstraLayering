import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog, resolveStepKraPath } from '../../shared/deformer/materials.ts';
import { resolveGroup } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { facialBindingsForStage, type FacialRigStage } from '../../shared/facial-rig.ts';
import type { AgentResult, AgentTask } from '../../shared/agents/dispatcher.ts';
import { defaultKnowledgeDirectory, stepKnowledge } from '../../shared/knowledge.ts';
import { ToolCatalog } from '../../shared/harness/tool-config.ts';
import { shadowBindingsPath } from '../../nine-axis/angle-artwork.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { readFacialSnapshot } from '../preparation.ts';
import { runWorkflow } from '../run.ts';

/** 在临时任务里准备上游九轴快照，供 runWorkflow 发现。 */
async function prepareUpstream(root: string): Promise<string> {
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
  const kra = zipSync({ 'maindoc.xml': strToU8(`<DOC><IMAGE width="24" height="20"><layers>${entries.join('')}</layers></IMAGE></DOC>`) });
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
    if (agent.step === 'facial_rig_eye_detail') {
      await writeFile(join(task, 'facial-rig/step05_eye-detail/notes.md'), '眼珠分层齐全，无需额外重绘。\n');
      return { text: '{"error":null}', harness: 'claude', threadId: 'eye-detail-fixture' } as AgentResult;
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
  const owner = await prepareUpstream(task);
  const empty = { version: 1, kind: 'motions', motions: [] };
  await writeFile(join(task, owner, 'motions.json'), JSON.stringify(empty));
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

  // step03_mouth 直接继承 step02_clean-overlays，只新增 ParamMouthOpenY + ParamMouthForm（4×4），不写 vtube.json。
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
          poses: Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])),
        });
        await saveStepSnapshot(task, 'facial-rig/step03_mouth', snapshot);
        await writeFile(join(task, 'facial-rig/step03_mouth/notes.md'), '4x4 mouth ok');
        return { text: '{"error":null}' } as AgentResult;
      },
    },
  });
  assert.match(mouthSummary, /step03_mouth/);
  const mouthParams = JSON.parse(await readFile(join(task, 'facial-rig/step03_mouth/parameters.json'), 'utf8'));
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamMouthOpenY').length, 1);
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamMouthForm').length, 1);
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
  for (const dir of [artDir, cleanDir, join(task, 'facial-rig/step03_mouth'), join(task, 'facial-rig/step04_brows'), step]) {
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'motions.json'), 'utf8')), empty);
  }
  const parameters = JSON.parse(await readFile(join(step, 'parameters.json'), 'utf8'));
  assert.equal(parameters.parameters.filter((spec: { id: string }) => spec.id === 'ParamEyeLOpen').length, 1);
});

test('单步运行会按 needs 解析已完成的前置步骤', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-step-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  await mkdir(join(task, 'shadow/step01_mask'), { recursive: true });
  await writeFile(join(task, 'shadow/step01_mask/shadows.json'), '{"version":1,"bindings":[]}\n');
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
  await mkdir(join(task, 'shadow/step01_mask'), { recursive: true });
  await writeFile(join(task, 'shadow/step01_mask/shadows.json'), '{"version":1,"bindings":[]}\n');
  const setupAgents = {
    async run(agent: AgentTask) {
      if (agent.step === 'facial_rig_mouth') {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'facial-rig/step02_clean-overlays/character-facial.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const [plan] = facialBindingsForStage('mouth', 0);
        const group = resolveGroup(snapshot.forms, plan.source);
        snapshot.forms.set(plan.source, { ...group, poses: Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])) });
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
      if (agent.step === 'facial_rig_eyes') {
        const stepDir = 'facial-rig/step06_eyes';
        const { snapshot } = await readFacialSnapshot(task, stepDir, 'facial-rig/step05_eye-detail/character-facial.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'eye-l-lid')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const group = resolveGroup(snapshot.forms, 'facial-eye-left');
        snapshot.forms.set('facial-eye-left', { ...group, poses: { ...group.poses, closed: { 'eye-l-lid': { cols: 2, rows: 2, points } } } });
        await saveStepSnapshot(task, stepDir, snapshot);
        await writeFile(join(task, stepDir, 'notes.md'), 'step06 eyes ok');
        return { text: '{"error":null}' } as AgentResult;
      }
      return kraStageAgents(task).run(agent);
    },
  };
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step04_brows' } }, { agents: setupAgents });
  await runWorkflow({ name: 'demo', dir: root, step: 'step91_legacy-preparation' });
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
    for (const plan of facialBindingsForStage(stage).filter(plan => !ids || ids.includes(plan.id))) {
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
    if (agent.step === 'facial_rig_artwork' || agent.step === 'facial_rig_clean_overlays' || agent.step === 'facial_rig_eye_detail') {
      assert.ok(agent.tools!.some(tool => tool.name === 'krita'));
      assert.ok(agent.tools!.some(tool => tool.name === 'view_bitmap'));
      const dir = agent.step === 'facial_rig_artwork'
        ? 'step01_artwork'
        : agent.step === 'facial_rig_eye_detail'
          ? 'step05_eye-detail'
          : 'step02_clean-overlays';
      await writeFile(join(task, 'facial-rig', dir, 'notes.md'), 'fixture kra ok');
      return { text: '{"error":null}' } as AgentResult;
    }
    assert.ok(agent.tools!.some(tool => tool.name === 'inspect_paramaters'));
    if (agent.step === 'facial_rig_eyes' && agent.outputDirectory?.endsWith('step06_eyes')) {
      assert.ok(agent.tools!.some(tool => tool.name === 'view_bitmap'));
      const stepDir = 'facial-rig/step06_eyes';
      const { snapshot } = await readFacialSnapshot(task, stepDir, 'facial-rig/step05_eye-detail/character-facial.kra');
      const layer = snapshot.layers.find(item => item.uuid === 'eye-l-lid')!;
      const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
      const group = resolveGroup(snapshot.forms, 'facial-eye-left');
      snapshot.forms.set('facial-eye-left', { ...group, poses: { ...group.poses, closed: { 'eye-l-lid': { cols: 2, rows: 2, points } } } });
      await saveStepSnapshot(task, stepDir, snapshot);
      await writeFile(join(task, stepDir, 'notes.md'), 'step06 fixture');
      return { text: '{"error":null}' } as AgentResult;
    }
    const [step, stage] = stages[agent.step!];
    assert.equal(agent.tools!.some(tool => tool.name === 'view_bitmap'), stage === 'mouth' || stage === 'brows');
    assert.ok(agent.prompt.includes(task));
    await makePoses(step, stage, stage === 'eyes' ? eyeCalls.shift() : undefined);
    return { text: '{"error":null}' } as AgentResult;
  } };
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step01_artwork', toStep: 'step04_brows' } }, { agents });
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step91_legacy-preparation', toStep: 'step95_legacy-verify' } }, { agents });
  const final = 'facial-rig/step95_legacy-verify';
  const output = await readFacialSnapshot(task, final, document);
  const headSource = output.snapshot.parameters.bindings.find(binding => binding.id === 'headXY')!.source;
  assert.ok(headSource.startsWith(upstream + '/forms/'));
  await assert.rejects(stat(join(task, final, 'forms', headSource.split('/').at(-1)!)), { code: 'ENOENT' });
  calls.length = 0;
  await writeFile(join(task, final, 'parameters.json'), '{');
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step91_legacy-preparation', toStep: 'step95_legacy-verify' } }, { agents });
  assert.deepEqual(calls, []);
  assert.deepEqual((await readFacialSnapshot(task, final, document)).snapshot.parameters, output.snapshot.parameters);
  await rm(join(task, final, 'forms/facial-eye-left.json'));
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step91_legacy-preparation', toStep: 'step95_legacy-verify' } }, { agents });
  assert.deepEqual(calls, []);
  assert.deepEqual((await readFacialSnapshot(task, final, document)).snapshot.forms, output.snapshot.forms);
  await makePoses('step92_legacy-eyes', 'eyes', ['eye-r-open'], 6);
  calls.length = 0;
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step91_legacy-preparation', toStep: 'step95_legacy-verify' } }, { agents });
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
  await mkdir(join(task, 'shadow/step01_mask'), { recursive: true });
  await writeFile(join(task, 'shadow/step01_mask/shadows.json'), '{"version":1,"bindings":[]}\n');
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

test('step05_eye-detail 继承 step04_brows 后交接 step06_eyes 三轮自由眼部几何并支持分轮续跑', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-step05-06-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  await mkdir(join(task, 'shadow/step01_mask'), { recursive: true });
  await writeFile(join(task, 'shadow/step01_mask/shadows.json'), '{"version":1,"bindings":[]}\n');

  const setup = {
    async run(agent: AgentTask) {
      if (agent.step === 'facial_rig_mouth') {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'facial-rig/step02_clean-overlays/character-facial.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const [plan] = facialBindingsForStage('mouth', 0);
        const group = resolveGroup(snapshot.forms, plan.source);
        snapshot.forms.set(plan.source, { ...group, poses: Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])) });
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
      if (agent.step === 'facial_rig_eye_detail') {
        assert.ok(agent.tools!.some(tool => tool.name === 'upscale_image'));
        await writeFile(join(task, 'facial-rig/step05_eye-detail/notes.md'), '眼部精修完成。\n');
        return { text: '{"error":null}' } as AgentResult;
      }
      return kraStageAgents(task).run(agent);
    },
  };
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step05_eye-detail' } }, { agents: setup });

  const eyeStep = 'facial-rig/step06_eyes';
  const eyeKra = 'facial-rig/step05_eye-detail/character-facial.kra';
  const roundNames: string[] = [];
  const eyeAgents = {
    async run(agent: AgentTask) {
      roundNames.push(agent.name);
      const signal = new AbortController().signal;
      if (roundNames.length === 1) {
        const layersDir = join(task, eyeStep, 'layers');
        await mkdir(layersDir, { recursive: true });
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
        for (const uuid of ['eye-l-lid', 'eye-l-lash', 'eye-l-sclera', 'eye-l-iris', 'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris', 'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l']) {
          await writeFile(join(layersDir, `${uuid}.png`), png1x1);
        }
        const inspectParameters = agent.tools!.find(tool => tool.name === 'inspect_paramaters')!;
        const editParam = agent.tools!.find(tool => tool.name === 'edit_parameter')!;
        const inspectedItem = (await inspectParameters.execute({ include: ['parameters'] }, signal)).contentItems[0];
        if (inspectedItem.type !== 'inputText') throw Error('expected text');
        const inspected = JSON.parse(inspectedItem.text);
        const res = await editParam.execute({
          revision: inspected.revision,
          operations: [
            { op: 'set_parameter', parameter: { id: 'ParamEyeLOpen', name: '左眼开合', min: 0, max: 1.25, default: 1 } },
            {
              op: 'set_binding',
              binding: {
                id: 'eye-l-2d', source: 'facial-eye-left', mode: 'blend',
                axes: [
                  { parameterId: 'ParamEyeLOpen', keys: [0, 0.6, 1, 1.25] },
                  { parameterId: 'ParamEyeLSmile', keys: [0, 0.25, 1] },
                ],
                keyforms: {
                  '0,0': 'l-closed', '1,0': 'l-half', '2,0': 'l-calm', '3,0': 'l-wide',
                  '0,1': 'l-closed-soft', '1,1': 'l-half-soft', '2,1': 'rest', '3,1': 'l-wide-soft',
                  '0,2': 'l-laugh', '1,2': 'l-smile-half', '2,2': 'l-smile-open', '3,2': 'l-smile-wide',
                },
              },
            },
          ],
        }, signal);
        assert.equal(res.success, true);
        const { snapshot } = await readFacialSnapshot(task, eyeStep, eyeKra);
        const layer = snapshot.layers.find(item => item.uuid === 'eye-l-lid')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const group = resolveGroup(snapshot.forms, 'facial-eye-left');
        snapshot.forms.set('facial-eye-left', { ...group, poses: { ...group.poses, 'l-closed': { 'eye-l-lid': { cols: 2, rows: 2, points } } } });
        await saveStepSnapshot(task, eyeStep, snapshot);
      } else if (roundNames.length === 3) {
        await writeFile(join(task, eyeStep, 'notes.md'), '三轮眼部几何完成，原画定位 (1.0, 0.25)。\n');
      }
      return { text: '{"error":null}', harness: 'claude', threadId: 'step06-fixture' } as AgentResult;
    },
  };

  // 先停在第一轮，验证分轮 checkpoint 与续跑保护。
  await runWorkflow({ name: 'demo', dir: root, step: 'step06_eyes', toEyeRound: 'initial' }, { agents: eyeAgents });
  assert.deepEqual(JSON.parse(await readFile(join(task, eyeStep, 'rounds.json'), 'utf8')), ['initial']);
  await assert.rejects(stat(join(task, eyeStep, '.completed')), { code: 'ENOENT' });

  // 续跑完成 smile 与 gaze 两轮。
  await runWorkflow({ name: 'demo', dir: root, step: 'step06_eyes', resume: true }, { agents: eyeAgents });
  assert.deepEqual(JSON.parse(await readFile(join(task, eyeStep, 'rounds.json'), 'utf8')), ['initial', 'smile', 'gaze']);
  await stat(join(task, eyeStep, '.completed'));
  const params = JSON.parse(await readFile(join(task, eyeStep, 'parameters.json'), 'utf8'));
  assert.equal(params.parameters.find((p: { id: string }) => p.id === 'ParamEyeLOpen').max, 1.25);
  assert.equal(params.bindings.find((b: { id: string }) => b.id === 'eye-l-2d').keyforms['2,1'], 'rest');
  // 验证消费侧 KRA 与 shadows.json 按步骤阶段正确收束：step04 沿用 step02，step05/step06 指向 step05。
  assert.equal(await resolveStepKraPath(task, 'facial-rig/step04_brows'), join(task, 'facial-rig/step02_clean-overlays/character-facial.kra'));
  assert.equal(await resolveStepKraPath(task, 'facial-rig/step05_eye-detail'), join(task, 'facial-rig/step05_eye-detail/character-facial.kra'));
  assert.equal(await resolveStepKraPath(task, 'facial-rig/step06_eyes'), join(task, 'facial-rig/step05_eye-detail/character-facial.kra'));
  assert.equal(shadowBindingsPath(task, 'facial-rig/step04_brows'), 'facial-rig/step02_clean-overlays/shadows.json');
  assert.equal(shadowBindingsPath(task, 'facial-rig/step05_eye-detail'), 'facial-rig/step05_eye-detail/shadows.json');
  assert.equal(shadowBindingsPath(task, 'facial-rig/step06_eyes'), 'facial-rig/step05_eye-detail/shadows.json');

  // step07_eye-physics 两轮（initial 眼睑睫毛 → inner 眼内果冻与光效）：支持 opacity 物理关键形、保护上游参数/非眼图层、并支持轮次间中断续跑。
  const physStep = 'facial-rig/step07_eye-physics';
  const physRounds: string[] = [];
  let physAttempt = 0;
  const physAgents = {
    async run(agent: AgentTask) {
      physAttempt++;
      physRounds.push(agent.name);
      const signal = new AbortController().signal;
      if (physAttempt === 1) {
        assert.ok(agent.prompt.includes('eye-physics-ref-5s.mp4'));
        const layersDir = join(task, physStep, 'layers');
        await mkdir(layersDir, { recursive: true });
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
        for (const uuid of ['eye-l-lid', 'eye-l-lash', 'eye-l-sclera', 'eye-l-iris', 'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris', 'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l']) {
          await writeFile(join(layersDir, `${uuid}.png`), png1x1);
        }
        const editPhysics = agent.tools!.find(tool => tool.name === 'edit_physics')!;
        const editParam = agent.tools!.find(tool => tool.name === 'edit_parameter')!;
        const editForm = agent.tools!.find(tool => tool.name === 'edit_form')!;
        const inspectedItem = (await editPhysics.execute({ action: 'inspect' }, signal)).contentItems[0];
        if (inspectedItem.type !== 'inputText') throw Error('expected text');
        const inspected = JSON.parse(inspectedItem.text);
        const paramRes = await editParam.execute({
          revision: inspected.revision,
          operations: [
            { op: 'create_parameter', parameter: { id: 'ParamEyeSparklePhys', name: '眼部星芒明灭', min: -1, max: 1, default: 0 } },
            {
              op: 'set_binding',
              binding: {
                id: 'eye-sparkle-phys', source: 'forms/facial-eye-physics.json', mode: 'blend',
                axes: [{ parameterId: 'ParamEyeSparklePhys', keys: [-1, 0, 1] }],
                keyforms: { '0': 'sparkle-dim', '1': 'rest', '2': 'sparkle-dim' },
              },
            },
          ],
        }, signal);
        assert.equal(paramRes.success, true);
        const afterParam = JSON.parse((paramRes.contentItems[0] as { text: string }).text);
        const physRes = await editPhysics.execute({
          action: 'set',
          revision: afterParam.revision,
          groups: [{
            id: 'EyeSparkle',
            inputs: [{ param: 'ParamEyeLOpen', type: 'x', weight: 100 }],
            pendulum: [
              { length: 10, mobility: 0.95, delay: 0.85, acceleration: 1.0 },
              { length: 10, mobility: 0.95, delay: 1.0, acceleration: 1.0 },
            ],
            outputs: [{ param: 'ParamEyeSparklePhys', vertexIndex: 2, scale: 2, weight: 100 }],
          }],
        }, signal);
        assert.equal(physRes.success, true);
        const afterPhys = JSON.parse((physRes.contentItems[0] as { text: string }).text);
        // 拒绝编辑非眼部候选图层（例如 brow-l）。
        await assert.rejects(
          editForm.execute({
            revision: afterPhys.revision,
            source: 'forms/facial-eye-physics.json',
            pose: 'sparkle-dim',
            operations: [{ op: 'set_appearance', targetId: 'brow-l', appearance: { opacity: 0.5 } }],
          }, signal),
          /只能编辑候选图层的局部物理网格或透明度：brow-l/,
        );
        // 允许在眼部图层同时写入 opacity 与网格形变。
        const okForm = await editForm.execute({
          revision: afterPhys.revision,
          source: 'forms/facial-eye-physics.json',
          pose: 'sparkle-dim',
          operations: [
            { op: 'set_appearance', targetId: 'eye-l-iris', appearance: { opacity: 0.35 } },
            { op: 'transform', targetId: 'eye-l-lash', translate: [0, -2] },
          ],
        }, signal);
        assert.equal(okForm.success, true);
        // 第一轮顺利交卷，进入第二轮 inner。
        return { text: '{"error":null}', harness: 'claude', threadId: 'step07-fixture' } as AgentResult;
      }
      if (physAttempt === 2) {
        // 模拟第二轮 inner 中途中断，验证 rounds.json 已保留 initial 进度。
        throw Error('模拟眼部物理第二轮中断');
      }
      await writeFile(join(task, physStep, 'notes.md'), '两轮眼部物理完成：多节眼睑波与眼内果冻明灭。\n');
      return { text: '{"error":null}', harness: 'claude', threadId: 'step07-fixture' } as AgentResult;
    },
  };
  await assert.rejects(
    runWorkflow({ name: 'demo', dir: root, step: 'step07_eye-physics' }, { agents: physAgents }),
    /模拟眼部物理第二轮中断/,
  );
  assert.deepEqual(JSON.parse(await readFile(join(task, physStep, 'rounds.json'), 'utf8')), ['initial']);
  await assert.rejects(stat(join(task, physStep, '.completed')), { code: 'ENOENT' });

  // 续跑：跳过已验收的 initial，直接完成 inner 轮次并保留第一轮已写入的物理与关键形。
  await runWorkflow({ name: 'demo', dir: root, step: 'step07_eye-physics', resume: true }, { agents: physAgents });
  assert.deepEqual(JSON.parse(await readFile(join(task, physStep, 'rounds.json'), 'utf8')), ['initial', 'inner']);
  await stat(join(task, physStep, '.completed'));
  const eyePhysDoc = JSON.parse(await readFile(join(task, physStep, 'physics.json'), 'utf8'));
  assert.ok(eyePhysDoc.groups.some((g: { id: string }) => g.id === 'EyeSparkle'));
  const eyePhysForm = JSON.parse(await readFile(join(task, physStep, 'forms/facial-eye-physics.json'), 'utf8'));
  assert.equal(eyePhysForm.poses['sparkle-dim']['eye-l-iris'].opacity, 0.35);
  assert.equal(await resolveStepKraPath(task, physStep), join(task, 'facial-rig/step05_eye-detail/character-facial.kra'));
  assert.equal(shadowBindingsPath(task, physStep), 'facial-rig/step05_eye-detail/shadows.json');

  // step08_facial-vtube：继承 step07_eye-physics 与上游头身映射，用通用 edit_vtube 校准五官映射并保护上游规则。
  // 先在 step07_eye-physics 上写入一条模拟上游头身映射以验证保留逻辑。
  await writeFile(join(task, physStep, 'vtube.json'), JSON.stringify({
    Name: 'UpstreamHeadBody',
    ParameterSettings: [{
      Input: 'FaceAngleX', OutputLive2D: 'ParamAngleX',
      InputRangeLower: -25, InputRangeUpper: 25, OutputRangeLower: -30, OutputRangeUpper: 30,
      ClampOutput: true, Smoothing: 15,
    }],
  }, null, 2) + '\n');

  const vtubeStep = 'facial-rig/step08_facial-vtube';
  let vtubeAttempt = 0;
  const vtubeAgents = {
    async run(agentTask: AgentTask) {
      vtubeAttempt++;
      assert.equal(agentTask.step, 'facial_rig_vtube');
      const editVtube = agentTask.tools!.find(item => item.name === 'edit_vtube')!;
      assert.ok(editVtube);
      const signal = new AbortController().signal;
      if (vtubeAttempt === 1) {
        const layersDir = join(task, vtubeStep, 'layers');
        await mkdir(layersDir, { recursive: true });
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
        for (const uuid of ['eye-l-lid', 'eye-l-lash', 'eye-l-sclera', 'eye-l-iris', 'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris', 'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l']) {
          await writeFile(join(layersDir, `${uuid}.png`), png1x1);
        }
        const listItem = (await editVtube.execute({ action: 'list_mappings' }, signal)).contentItems[0];
        assert.equal(listItem.type, 'inputText');
        const listed = JSON.parse(listItem.text);
        assert.equal(listed.mappings.length, 1);
        assert.equal(listed.mappings[0].OutputLive2D, 'ParamAngleX');
        // 越界修改上游头部映射应被拒绝且返回结构化失败。
        const deniedHead = await editVtube.execute({
          action: 'set_mappings',
          revision: listed.revision,
          mappings: [{ Input: 'FaceAngleX', OutputLive2D: 'ParamAngleX', InputRangeLower: -10, InputRangeUpper: 10, OutputRangeLower: -30, OutputRangeUpper: 30 }],
        }, signal);
        assert.equal(deniedHead.success, false);
        // 物理输出不能绑定面捕信号。
        const deniedPhys = await editVtube.execute({
          action: 'set_mappings',
          revision: listed.revision,
          mappings: [{ Input: 'EyeOpenLeft', OutputLive2D: 'ParamEyeSparklePhys', InputRangeLower: 0, InputRangeUpper: 1, OutputRangeLower: -1, OutputRangeUpper: 1 }],
        }, signal);
        assert.equal(deniedPhys.success, false);
        const saved = await editVtube.execute({
          action: 'set_mappings',
          revision: listed.revision,
          mappings: [
            { Name: 'Eye Open L', Input: 'EyeOpenLeft', OutputLive2D: 'ParamEyeLOpen', InputRangeLower: 0.05, InputRangeUpper: 0.65, OutputRangeLower: 0, OutputRangeUpper: 1, Smoothing: 10 },
            { Name: 'Mouth Open', Input: 'MouthOpen', OutputLive2D: 'ParamMouthOpenY', InputRangeLower: 0, InputRangeUpper: 0.45, OutputRangeLower: 0, OutputRangeUpper: 1, Smoothing: 0 },
          ],
        }, signal);
        assert.equal(saved.success, true);
        throw Error('模拟五官面捕步骤中途中断');
      }
      await writeFile(join(task, vtubeStep, 'notes.md'), '五官面捕映射已校准并保留上游头身映射。\n');
      return { text: '{"error":null}', harness: 'claude', threadId: 'step08-fixture' } as AgentResult;
    },
  };
  await assert.rejects(
    runWorkflow({ name: 'demo', dir: root, step: 'step08_facial-vtube' }, { agents: vtubeAgents }),
    /模拟五官面捕步骤中途中断/,
  );
  await runWorkflow({ name: 'demo', dir: root, step: 'step08_facial-vtube', resume: true }, { agents: vtubeAgents });
  await stat(join(task, vtubeStep, '.completed'));
  const finalVtube = JSON.parse(await readFile(join(task, vtubeStep, 'vtube.json'), 'utf8'));
  assert.equal(finalVtube.ParameterSettings.length, 3);
  assert.equal(finalVtube.ParameterSettings[0].OutputLive2D, 'ParamAngleX');
  assert.ok(finalVtube.ParameterSettings.some((s: { OutputLive2D: string }) => s.OutputLive2D === 'ParamEyeLOpen'));
  assert.ok(finalVtube.ParameterSettings.some((s: { OutputLive2D: string }) => s.OutputLive2D === 'ParamMouthOpenY'));
  assert.equal(shadowBindingsPath(task, vtubeStep), 'facial-rig/step05_eye-detail/shadows.json');

  // step09_expressions：继承 step08_facial-vtube（含 vtube.json），用通用 edit_expression 写入基础表情，
  // 校验越界参数/物理输出被拒、merge 增量更新以及中断后 resume 保留已写表情。
  const exprStep = 'facial-rig/step09_expressions';
  let exprAttempt = 0;
  const exprAgents = {
    async run(agentTask: AgentTask) {
      exprAttempt++;
      assert.equal(agentTask.step, 'facial_rig_expressions');
      assert.ok(agentTask.prompt.includes('basic-expressions-12.jpg'));
      const editExpr = agentTask.tools!.find(item => item.name === 'edit_expression')!;
      assert.ok(editExpr);
      const signal = new AbortController().signal;
      if (exprAttempt === 1) {
        const layersDir = join(task, exprStep, 'layers');
        await mkdir(layersDir, { recursive: true });
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
        for (const uuid of ['eye-l-lid', 'eye-l-lash', 'eye-l-sclera', 'eye-l-iris', 'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris', 'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l']) {
          await writeFile(join(layersDir, `${uuid}.png`), png1x1);
        }
        const listItem = (await editExpr.execute({ action: 'list_expressions' }, signal)).contentItems[0];
        assert.equal(listItem.type, 'inputText');
        const listed = JSON.parse(listItem.text);
        assert.equal(listed.expressions.length, 0);
        // 物理输出不能写入表情预设。
        const deniedPhys = await editExpr.execute({
          action: 'set_expression',
          revision: listed.revision,
          ref: { id: 'bad-phys', name: '违规物理' },
          parameters: [{ Id: 'ParamEyeSparklePhys', Value: 1, Blend: 'Add' }],
        }, signal);
        assert.equal(deniedPhys.success, false);
        // 头部转角等非五官参数不能在基础表情步骤写入。
        const deniedHead = await editExpr.execute({
          action: 'set_expression',
          revision: listed.revision,
          ref: { id: 'bad-head', name: '违规头部' },
          parameters: [{ Id: 'ParamAngleX', Value: 15, Blend: 'Add' }],
        }, signal);
        assert.equal(deniedHead.success, false);
        const saved = await editExpr.execute({
          action: 'set_expression',
          revision: listed.revision,
          ref: { id: 'smile', name: '微笑' },
          fadeInTime: 0.35,
          fadeOutTime: 0.35,
          parameters: [
            { Id: 'ParamMouthForm', Value: 0.5, Blend: 'Add' },
            { Id: 'ParamEyeLSmile', Value: 0.4, Blend: 'Add' },
          ],
        }, signal);
        assert.equal(saved.success, true);
        const afterFirst = JSON.parse((saved.contentItems[0] as { text: string }).text);
        // 验证增量 merge：新增一条规则而不丢弃原有规则。
        const merged = await editExpr.execute({
          action: 'set_expression',
          revision: afterFirst.revision,
          merge: true,
          ref: { id: 'smile', name: '微笑' },
          parameters: [{ Id: 'ParamBrowLY', Value: 0.25, Blend: 'Add' }],
        }, signal);
        assert.equal(merged.success, true);
        throw Error('模拟基础表情步骤中途中断');
      }
      await writeFile(join(task, exprStep, 'notes.md'), '基础表情已制作并验收。\n');
      return { text: '{"error":null}', harness: 'claude', threadId: 'step09-fixture' } as AgentResult;
    },
  };
  await assert.rejects(
    runWorkflow({ name: 'demo', dir: root, step: 'step09_expressions' }, { agents: exprAgents }),
    /模拟基础表情步骤中途中断/,
  );
  await runWorkflow({ name: 'demo', dir: root, step: 'step09_expressions', resume: true }, { agents: exprAgents });
  await stat(join(task, exprStep, '.completed'));
  const finalExprIndex = JSON.parse(await readFile(join(task, exprStep, 'expressions.json'), 'utf8'));
  assert.equal(finalExprIndex.expressions.length, 1);
  assert.equal(finalExprIndex.expressions[0].id, 'smile');
  const smileExp3 = JSON.parse(await readFile(join(task, exprStep, 'expressions/smile.exp3.json'), 'utf8'));
  assert.equal(smileExp3.Type, 'Live2D Expression');
  assert.equal(smileExp3.Parameters.length, 3);
  assert.ok(smileExp3.Parameters.some((p: { Id: string }) => p.Id === 'ParamBrowLY'));
  // 继承 step08_facial-vtube 的 vtube.json 不丢失。
  const inheritedVtube = JSON.parse(await readFile(join(task, exprStep, 'vtube.json'), 'utf8'));
  assert.equal(inheritedVtube.ParameterSettings.length, 3);
  assert.equal(shadowBindingsPath(task, exprStep), 'facial-rig/step05_eye-detail/shadows.json');
});
