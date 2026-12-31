import { seedModel, mockRequest } from '../../shared/tests/managed-task.ts';
import { delivery } from '../../workflow/delivery.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog, resolveStepKraPath } from '../../shared/deformer/materials.ts';
import { resolveGroup } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { StepSnapshot as FixtureSnapshot } from '../../shared/deformer/types.js';
import type { AgentResult, AgentTask } from '../../shared/agents/dispatcher.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { ToolCatalog } from '../../shared/harness/tool-config.ts';
import { shadowBindingsPath } from '../../nine-axis/angle-artwork.ts';
import { initialAngleSnapshot } from '../../nine-axis/tests/head-fixture.ts';
import { readFacialSnapshot } from '../preparation.ts';
import { runWorkflow as start } from '../run.ts';

function fixtureBindings(snapshot: FixtureSnapshot, stage: 'mouth' | 'brows') {
  const plans = stage === 'mouth' ? [
    { source: 'facial-mouth', id: 'mouth-in', parameterId: 'ParamMouthOpenY', pose: 'mouth-open-a' },
  ] : ['l', 'r'].map(side => ({ source: 'facial-brow-' + (side === 'l' ? 'left' : 'right'),
    id: 'brow-' + side, parameterId: 'ParamBrow' + side.toUpperCase() + 'Y', pose: 'raised' }));
  return plans.map(({ id, source, parameterId, pose }) => {
    assert.equal(snapshot.parameters.version, 2);
    snapshot.parameters.objects[id] ??= { grid: { source,
      axes: [{ parameterId, keys: [0, 1], outOfRange: 'clamp' }], keyforms: { 0: 'rest', 1: pose } } };
    return { id, source, poses: [pose] };
  });
}

/** 在临时任务里准备上游九轴快照，供 runWorkflow 发现。 */
async function prepareUpstream(root: string, t: import('node:test').TestContext) {
  await mkdir(root, { recursive: true });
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
  await saveStepSnapshot(root, '.', initialAngleSnapshot(canvas, layers));
  await writeFile(join(root, 'shadows.json'), JSON.stringify({ version: 2, shadows: [] }));
  const managed = await seedModel(t, root);
  const runWorkflow = (options: Parameters<typeof start>[0], deps: Parameters<typeof start>[1]) => managed.run(() =>
    start(options, { ...deps, agents: { async run(task, signal) {
      const finish = await mockRequest(task, task.assignment!.sessionId);
      const result = await deps!.agents!.run(task, signal);
      return finish(result.text);
    } } }));
  const completed = async (key: string) => (await managed.execution(key)).units.filter(u => u.state === 'completed').map(u => u.id);
  return { managed, completed, runWorkflow };
}

const kraStageAgents = (task: string, onClean?: (kraPath: string) => Promise<void>) => ({
  async run(agent: AgentTask) {
    if (agent.step === 'facial_rig_artwork') {
      return { text: '检查完成', harness: 'claude', threadId: 'artwork-fixture' } as AgentResult;
    }
    if (agent.step === 'facial_rig_eye_detail') {
      return { text: '检查完成', harness: 'claude', threadId: 'eye-detail-fixture' } as AgentResult;
    }
    assert.equal(agent.step, 'facial_rig_clean_overlays');
    if (onClean) await onClean(join(task, 'character.kra'));
    return { text: '检查完成', harness: 'claude', threadId: 'clean-fixture' } as AgentResult;
  },
});

test('五官专用工具不进入共享目录，眼部三轮独立装配', () => {
  const shared = new ToolCatalog();
  const head = stepKnowledge('nine-axis', 'step02_angles');
  for (const name of ['fit_facial_aperture', 'review_facial_pose']) {
    assert.ok(!shared.names().includes(name));
    assert.ok(!head.toolNames('main').includes(name));
  }
  const eyes = stepKnowledge('facial-rig', 'step06_eyes');
  assert.deepEqual(eyes.rounds('main').map(round => round.id), ['initial', 'smile', 'gaze']);
  for (const round of eyes.rounds('main')) {
    assert.ok(eyes.files('main', undefined, round).length > 0, round.id);
  }
  const mouth = stepKnowledge('facial-rig', 'step03_mouth');
  assert.ok(mouth.files('main').length > 0);
});

test('step01_artwork 与 step02_clean-overlays 自动传递累计表且不新增五官参数，step03_mouth 直接承接并制作 自选嘴形', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'facial-rig-run-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const { managed, completed, runWorkflow } = await prepareUpstream(task, t);
  const empty = { version: 1, kind: 'motions', motions: [] };
  await writeFile(join(task, 'motions.json'), JSON.stringify(empty));

  const artSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step01_artwork' }, { agents: kraStageAgents(task) });
  assert.match(artSummary, /step01_artwork/);
  const artDir = task;
  for (const name of ['character.kra', 'deformers.json', 'parameters.json', 'shadows.json', 'facial_parts_manifest.json']) {
    assert.ok((await stat(join(artDir, name))).size > 0, name);
  }
  assert.equal(JSON.parse(await readFile(join(artDir, 'parameters.json'), 'utf8')).parameters.some((spec: { id: string }) => spec.id === 'ParamMouthOpenY'), false);

  const cleanSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step02_clean-overlays' }, { agents: kraStageAgents(task) });
  assert.match(cleanSummary, /step02_clean-overlays/);
  const cleanDir = task;
  for (const name of ['character.kra', 'deformers.json', 'parameters.json', 'shadows.json', 'facial_parts_manifest.json']) {
    assert.ok((await stat(join(cleanDir, name))).size > 0, name);
  }
  assert.equal(JSON.parse(await readFile(join(cleanDir, 'parameters.json'), 'utf8')).parameters.some((spec: { id: string }) => spec.id === 'ParamMouthOpenY'), false);
  assert.equal(shadowBindingsPath(task, 'facial-rig/step03_mouth'), 'shadows.json');

  // step03_mouth 直接继承 step02_clean-overlays，只新增 ParamMouthOpenY + ParamMouthForm，不写 vtube.json。
  const mouthSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step03_mouth' }, {
    agents: {
      async run() {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'character.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const [plan] = fixtureBindings(snapshot, 'mouth');
        const group = resolveGroup(snapshot.forms, plan.source, { createLocal: true });
        snapshot.forms.set(plan.source, {
          ...group,
          poses: Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])),
        });
        await saveStepSnapshot(task, '.', snapshot);
        return { text: '检查完成' } as AgentResult;
      },
    },
  });
  assert.match(mouthSummary, /step03_mouth/);
  const mouthParams = JSON.parse(await readFile(join(task, 'parameters.json'), 'utf8'));
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamMouthOpenY').length, 1);
  assert.equal(mouthParams.parameters.filter((spec: { id: string }) => spec.id === 'ParamMouthForm').length, 1);
  assert.equal(mouthParams.parameters.some((spec: { id: string }) => spec.id === 'ParamEyeLOpen'), false);
  await assert.rejects(stat(join(task, 'vtube.json')), { code: 'ENOENT' });

  // step04_brows 继承 step03_mouth，仅新增六轴眉部参数（ParamBrowLY/RY、Angle、Form），不写 vtube.json。
  const browsSummary = await runWorkflow({ name: 'demo', dir: root, step: 'step04_brows' }, {
    agents: {
      async run() {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step04_brows', 'character.kra');
        for (const plan of fixtureBindings(snapshot, 'brows')) {
          const uuid = plan.source === 'facial-brow-left' ? 'brow-l' : 'brow-r';
          const layer = snapshot.layers.find(item => item.uuid === uuid)!;
          const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
          const group = resolveGroup(snapshot.forms, plan.source, { createLocal: true });
          const poses = { ...group.poses };
          for (const pose of plan.poses) poses[pose] = { [uuid]: { cols: 2, rows: 2, points } };
          snapshot.forms.set(plan.source, { ...group, poses });
        }
        await saveStepSnapshot(task, '.', snapshot);
        return { text: '检查完成' } as AgentResult;
      },
    },
  });
  assert.match(browsSummary, /step04_brows/);
  const browsParams = JSON.parse(await readFile(join(task, 'parameters.json'), 'utf8'));
  assert.equal(browsParams.parameters.filter((spec: { id: string }) => spec.id.startsWith('ParamBrow')).length, 6);
  assert.equal(browsParams.parameters.some((spec: { id: string }) => spec.id === 'ParamEyeLOpen'), false);
  await assert.rejects(stat(join(task, 'vtube.json')), { code: 'ENOENT' });

  assert.deepEqual(JSON.parse(await readFile(join(task, 'motions.json'), 'utf8')), empty);
  assert.equal((await managed.execution('facial-rig/step02_clean-overlays')).sources?.['facial-rig/step01_artwork'],
    managed.state.executions!['facial-rig/step01_artwork']);
});

test('单步运行会按 needs 解析已完成的前置步骤', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'facial-rig-step-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const { managed, completed, runWorkflow } = await prepareUpstream(task, t);
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step02_clean-overlays' } }, { agents: kraStageAgents(task) });

  // 前置已完成时，单步运行必须进入制作阶段，而不是在 needs 解析处报缺少步骤。
  const agents = { run: async () => { throw Error('fake agent stop'); } };
  await assert.rejects(
    () => runWorkflow({ name: 'demo', dir: root, step: 'step03_mouth' }, { agents: agents as never }),
    /fake agent stop/,
  );
});

test('同一模型更新嘴部后保留已完成眉毛的关键形', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'facial-rebase-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const { managed, completed, runWorkflow } = await prepareUpstream(task, t);
  const document = 'character.kra';
  const taskOptions = { name: 'demo', dir: root };
  const makePoses = async (step: string, stage: 'mouth' | 'brows', shift = 3) => {
    const relative = 'facial-rig/' + step;
    const { snapshot } = await readFacialSnapshot(task, relative, document);
    for (const plan of fixtureBindings(snapshot, stage)) {
      const targetUuid = stage === 'mouth' ? 'mouth-in' : (plan.id.startsWith('brow-r') ? 'brow-r' : 'brow-l');
      const layer = snapshot.layers.find(item => item.uuid === targetUuid)!;
      const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (value, index) => value + (index % 2 ? shift : 0));
      const group = resolveGroup(snapshot.forms, plan.source, { createLocal: true });
      const poses = { ...group.poses };
      for (const pose of plan.poses) poses[pose] = { [targetUuid]: { cols: 2, rows: 2, points } };
      snapshot.forms.set(plan.source, { ...group, poses });
    }
    await saveStepSnapshot(task, '.', snapshot);
  };
  const calls: string[] = [];
  const agents = { async run(agent: AgentTask) {
    calls.push(agent.step!);
    if (agent.step === 'facial_rig_artwork' || agent.step === 'facial_rig_clean_overlays') {
      assert.ok(agent.tools!.some(tool => tool.name === 'krita'));
      assert.ok(agent.tools!.some(tool => tool.name === 'view_bitmap'));
      assert.equal(agent.tools!.some(tool => tool.name === 'edit_shadows'), agent.step === 'facial_rig_artwork');
      const dir = agent.step === 'facial_rig_artwork' ? 'step01_artwork' : 'step02_clean-overlays';
      return { text: '检查完成' } as AgentResult;
    }
    assert.ok(agent.tools!.some(tool => tool.name === 'inspect_paramaters'));
    assert.ok(agent.tools!.some(tool => tool.name === 'view_bitmap'));
    assert.ok(agent.prompt.includes(task));
    if (agent.step === 'facial_rig_mouth') await makePoses('step03_mouth', 'mouth', 3);
    else if (agent.step === 'facial_rig_brows') await makePoses('step04_brows', 'brows', 3);
    else throw Error(`unexpected agent step: ${agent.step}`);
    return { text: '检查完成' } as AgentResult;
  } };
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step01_artwork', toStep: 'step04_brows' } }, { agents });
  const final = 'facial-rig/step04_brows';
  const output = await readFacialSnapshot(task, final, document);
  assert.equal(output.snapshot.parameters.version, 2);
  const headSource = Object.values(output.snapshot.parameters.objects).find(o =>
    o.grid?.axes.some(a => a.parameterId === 'ParamAngleX'))!.grid!.source;
  assert.equal(headSource, 'head-xy');
  await stat(join(task, 'forms', headSource + '.json'));

  // 修改上游 step03_mouth 后，同一套文件保留已制作的眉毛关键形，无需重新调用 agent。
  await makePoses('step03_mouth', 'mouth', 6);
  calls.length = 0;
  await runWorkflow({ ...taskOptions, selection: { fromStep: 'step01_artwork', toStep: 'step04_brows' } }, { agents });
  const updated = await readFacialSnapshot(task, final, document);
  assert.deepEqual(calls, []);
  assert.deepEqual(updated.snapshot.forms.get('facial-brow-left'), output.snapshot.forms.get('facial-brow-left'));
  assert.deepEqual(updated.snapshot.forms.get('facial-brow-right'), output.snapshot.forms.get('facial-brow-right'));
  assert.notDeepEqual(updated.snapshot.forms.get('facial-mouth'), output.snapshot.forms.get('facial-mouth'));
});

test('step01_artwork 拦截未挂入上游父变形器的新建可见五官图层，用 edit_deformer 挂回后放行', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'facial-rig-attach-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const { runWorkflow } = await prepareUpstream(task, t);
  const { snapshot: upSnap } = await readFacialSnapshot(task, '.', kraTaskPaths.characterAssembled);
  upSnap.deformers = {
    version: 3,
    kind: 'deformer-tree',
    deformers: [{ id: 'HeadFace', kind: 'warp', parent: null, bbox: [0, 0, 24, 20] }],
    parents: Object.fromEntries(upSnap.layers.map(layer => [layer.uuid, 'HeadFace'])),
  };
  await saveStepSnapshot(task, '.', upSnap);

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
          const kraPath = join(task, 'character.kra');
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
          const layersDir = join(task, 'layers');
          await mkdir(layersDir, { recursive: true });
          const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
          for (const uuid of [
            'eye-l-lid', 'eye-l-lash', 'eye-l-lash-new', 'eye-l-sclera', 'eye-l-iris',
            'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris',
            'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l',
          ]) {
            await writeFile(join(layersDir, `${uuid}.png`), png1x1);
          }
          return { text: '检查完成', harness: 'claude', threadId: 'attach-fixture' } as AgentResult;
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
        // 为新建图层挂回上游父变形器。
        const reparented = await editDeformer.execute({
          revision: inspected.revision,
          operations: [{ op: 'reparent', targetId: 'eye-l-lash-new', parent: 'HeadFace', preserveWorld: false }],
        }, signal);
        assert.equal(reparented.success, true);
        return { text: '检查完成', harness: 'claude', threadId: 'attach-fixture' } as AgentResult;
      },
    },
  });
  assert.match(summary, /step01_artwork/);
  assert.equal(turns, 2);
  assert.match(repairPrompt, /图层_99/);
  assert.match(repairPrompt, /eye-l-lash-new/);
  const saved = JSON.parse(await readFile(join(task, 'deformers.json'), 'utf8'));
  assert.equal(saved.parents['eye-l-lash-new'], 'HeadFace');
  assert.equal(saved.parents['eye-l-lid'], 'HeadFace');
});

test('step03_mouth 可用 edit_parameter 自主调整 ParamMouthOpenY 默认值与 rest 格，同时保护上游参数', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'facial-rig-mouth-param-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const { managed, completed, runWorkflow } = await prepareUpstream(task, t);
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step02_clean-overlays' } }, { agents: kraStageAgents(task) });

  const signal = new AbortController().signal;
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_mouth' }, {
    agents: {
      async run(agent: AgentTask) {
        const layersDir = join(task, 'layers');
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

        // 内置标准参数不能被删除，且工具应返回结构化错误而非抛出异常。
        const forbidden = await editParam.execute({
          revision: inspected.revision,
          operations: [{ op: 'remove_parameter', id: 'ParamAngleX' }],
        }, signal);
        assert.equal(forbidden.success, false);
        assert.match(JSON.stringify(forbidden.contentItems), /内置标准参数.*ParamAngleX.*不可删除/);

        // 自由命名独立的关键形文件（如 mouth-shape-custom）应自动创建并正常落盘。
        const freeForm = await editParam.execute({
          revision: inspected.revision,
          operations: [{
            op: 'set_grid', targetIds: ['mouth-in'],
            grid: {
              source: 'mouth-shape-custom',
              axes: [{ parameterId: 'ParamMouthForm', keys: [0, 1] }],
              keyforms: { '0': 'rest', '1': 'smile' },
            },
          }],
        }, signal);
        assert.equal(freeForm.success, true);
        const freeRevision = JSON.parse((freeForm.contentItems[0] as { text: string }).text).revision;
        const cleaned = await editParam.execute({
          revision: freeRevision,
          operations: [{ op: 'remove_grid', targetIds: ['mouth-in'] }],
        }, signal);
        assert.equal(cleaned.success, true);
        const currentRevision = JSON.parse((cleaned.contentItems[0] as { text: string }).text).revision;

        // 未在 parameter-catalog.js 注册的参数 ID 应返回结构化错误而非抛出异常。
        const unregistered = await editParam.execute({
          revision: currentRevision,
          operations: [{ op: 'set_parameter', parameter: { id: 'ParamMadeUpThing', min: 0, max: 1, default: 0 } }],
        }, signal);
        assert.equal(unregistered.success, false);
        assert.match(JSON.stringify(unregistered.contentItems), /未注册|标准参数目录/);

        // 自主将微张原画的 rest 放到 OpenY=0.25，并把 OpenY=0 设为闭口关键形。
        const updated = await editParam.execute({
          revision: currentRevision,
          operations: [
            { op: 'set_parameter', parameter: { id: 'ParamMouthOpenY', name: '嘴部开合', min: 0, max: 1, default: 0.25 } },
            {
              op: 'set_grid', targetIds: ['mouth-in'],
              grid: {
                source: 'facial-mouth',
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

        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'character.kra');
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
        await saveStepSnapshot(task, '.', snapshot);
        return { text: '检查完成' } as AgentResult;
      },
    },
  });

  const savedParams = JSON.parse(await readFile(join(task, 'parameters.json'), 'utf8'));
  assert.equal(savedParams.parameters.find((p: { id: string }) => p.id === 'ParamMouthOpenY').default, 0.25);
  assert.equal(savedParams.objects['mouth-in'].grid.keyforms['1,1'], 'rest');
});

test('step05_eye-detail 继承 step04_brows 后交接 step06_eyes 三轮自由眼部几何并支持分轮续跑', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'facial-step05-06-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const { managed, completed, runWorkflow } = await prepareUpstream(task, t);

  const setup = {
    async run(agent: AgentTask) {
      if (agent.step === 'facial_rig_mouth') {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step03_mouth', 'character.kra');
        const layer = snapshot.layers.find(item => item.uuid === 'mouth-in')!;
        const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
        const [plan] = fixtureBindings(snapshot, 'mouth');
        const group = resolveGroup(snapshot.forms, plan.source, { createLocal: true });
        snapshot.forms.set(plan.source, { ...group, poses: Object.fromEntries(plan.poses.map(pose => [pose, { 'mouth-in': { cols: 2, rows: 2, points } }])) });
        await saveStepSnapshot(task, '.', snapshot);
        return { text: '检查完成' } as AgentResult;
      }
      if (agent.step === 'facial_rig_brows') {
        const { snapshot } = await readFacialSnapshot(task, 'facial-rig/step04_brows', 'character.kra');
        for (const plan of fixtureBindings(snapshot, 'brows')) {
          const uuid = plan.source === 'facial-brow-left' ? 'brow-l' : 'brow-r';
          const layer = snapshot.layers.find(item => item.uuid === uuid)!;
          const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (v, i) => v + (i % 2 ? 3 : 0));
          const group = resolveGroup(snapshot.forms, plan.source, { createLocal: true });
          const poses = { ...group.poses };
          for (const pose of plan.poses) poses[pose] = { [uuid]: { cols: 2, rows: 2, points } };
          snapshot.forms.set(plan.source, { ...group, poses });
        }
        await saveStepSnapshot(task, '.', snapshot);
        return { text: '检查完成' } as AgentResult;
      }
      if (agent.step === 'facial_rig_eye_detail') {
        assert.ok(agent.tools!.some(tool => tool.name === 'edit_shadows'));
        assert.ok(agent.tools!.some(tool => tool.name === 'upscale_image'));
        return { text: '检查完成' } as AgentResult;
      }
      return kraStageAgents(task).run(agent);
    },
  };
  await runWorkflow({ name: 'demo', dir: root, selection: { fromStep: 'step01_artwork', toStep: 'step05_eye-detail' } }, { agents: setup });

  const eyeStep = 'facial-rig/step06_eyes';
  const eyeKra = 'character.kra';
  const detailCommit = await managed.history.head();
  const originalKra = await managed.history.read(detailCommit, eyeKra);
  const entries = unzipSync(originalKra);
  const xml = strFromU8(entries['maindoc.xml']).replace(/<layer uuid="\{eye-([lr])-sclera\}"[^>]*\/>/g,
    '<layer uuid="{group-$1}" name="eye-$1" nodetype="grouplayer"><layers>$&</layers></layer>');
  assert.equal(parseKraCatalog(originalKra).layers.filter(layer => layer.uuid.startsWith('group-')).length, 0);
  const grouped = Buffer.from(zipSync({ ...entries, 'maindoc.xml': strToU8(xml) }));
  assert.equal(parseKraCatalog(grouped).layers.filter(layer => layer.uuid.startsWith('group-')).length, 2);
  const roundNames: string[] = [];
  const eyeAgents = {
    async run(agent: AgentTask) {
      roundNames.push(agent.name);
      const signal = new AbortController().signal;
      if (roundNames.length === 1) {
        await writeFile(join(task, eyeKra), grouped);
        const layersDir = join(task, 'layers');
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
              op: 'set_grid', targetIds: ['eye-l-lid'],
              grid: {
                source: 'facial-eye-left',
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
        await saveStepSnapshot(task, '.', snapshot);
      } else if (roundNames.length === 3) {
      }
      return { text: '检查完成', harness: 'claude', threadId: 'step06-fixture' } as AgentResult;
    },
  };

  // 先停在第一轮，验证分轮 checkpoint 与续跑保护。
  await runWorkflow({ name: 'demo', dir: root, step: 'step06_eyes', toEyeRound: 'initial' }, { agents: eyeAgents });
  assert.deepEqual(await completed(eyeStep), ['initial']);
  assert.notEqual((await managed.execution(eyeStep)).state, 'completed');

  // 续跑完成 smile 与 gaze 两轮。
  await runWorkflow({ name: 'demo', dir: root, step: 'step06_eyes', resume: true }, { agents: eyeAgents });
  assert.deepEqual(await completed(eyeStep), ['initial', 'smile', 'gaze']);
  assert.equal((await managed.execution(eyeStep)).state, 'completed');
  const params = JSON.parse(await readFile(join(task, 'parameters.json'), 'utf8'));
  assert.equal(params.parameters.find((p: { id: string }) => p.id === 'ParamEyeLOpen').max, 1.25);
  assert.equal(params.objects['eye-l-lid'].grid.keyforms['2,1'], 'rest');
  const eyesCommit = await managed.history.head();
  assert.deepEqual(await managed.history.read(eyesCommit, eyeKra), grouped);
  assert.deepEqual(await managed.history.read(detailCommit, eyeKra), originalKra);
  assert.equal(await resolveStepKraPath(task, 'facial-rig/step04_brows'), join(task, 'character.kra'));
  assert.equal(await resolveStepKraPath(task, 'facial-rig/step05_eye-detail'), join(task, 'character.kra'));
  assert.equal(await resolveStepKraPath(task, 'facial-rig/step06_eyes'), join(task, 'character.kra'));
  assert.equal(shadowBindingsPath(task, 'facial-rig/step04_brows'), 'shadows.json');
  assert.equal(shadowBindingsPath(task, 'facial-rig/step05_eye-detail'), 'shadows.json');
  assert.equal(shadowBindingsPath(task, 'facial-rig/step06_eyes'), 'shadows.json');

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
        const layersDir = join(task, 'layers');
        await mkdir(layersDir, { recursive: true });
        const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
        for (const uuid of ['eye-l-lid', 'eye-l-lash', 'eye-l-sclera', 'eye-l-iris', 'eye-r-lid', 'eye-r-lash', 'eye-r-sclera', 'eye-r-iris', 'brow-l', 'brow-r', 'mouth-in', 'lip-u', 'lip-l']) {
          await writeFile(join(layersDir, `${uuid}.png`), png1x1);
        }
        const inspectPhysics = agent.tools!.find(tool => tool.name === 'inspect_physics')!;
        const editPhysics = agent.tools!.find(tool => tool.name === 'edit_physics')!;
        const editParam = agent.tools!.find(tool => tool.name === 'edit_parameter')!;
        const editForm = agent.tools!.find(tool => tool.name === 'edit_form')!;
        const inspectedItem = (await inspectPhysics.execute({}, signal)).contentItems[0];
        if (inspectedItem.type !== 'inputText') throw Error('expected text');
        const inspected = JSON.parse(inspectedItem.text);
        const paramRes = await editParam.execute({
          revision: inspected.revision,
          operations: [
            { op: 'create_parameter', parameter: { id: 'ParamEyeSparklePhys', kind: 'blend_shape', name: '眼部星芒明灭', min: -1, max: 1, default: 0 } },
            {
              op: 'set_blend_shape', targetIds: ['eye-l-iris', 'eye-l-lash'],
              blendShape: {
                source: 'facial-eye-physics', parameterId: 'ParamEyeSparklePhys',
                deltas: [{ value: -1, pose: 'sparkle-dim' }, { value: 1, pose: 'sparkle-dim' }],
              },
            },
          ],
        }, signal);
        assert.equal(paramRes.success, true);
        const afterParam = JSON.parse((paramRes.contentItems[0] as { text: string }).text);
        const physRes = await editPhysics.execute({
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
        // 允许在眼部图层同时写入 opacity 与网格形变。
        const okForm = await editForm.execute({
          revision: afterPhys.revision,
          source: 'facial-eye-physics',
          pose: 'sparkle-dim',
          operations: [
            { op: 'set_appearance', targetId: 'eye-l-iris', appearance: { opacity: 0.35 } },
            { op: 'transform', targetId: 'eye-l-lash', translate: [0, -2] },
          ],
        }, signal);
        assert.equal(okForm.success, true);
        // 第一轮顺利交卷，进入第二轮 inner。
        return { text: '检查完成', harness: 'claude', threadId: 'step07-fixture' } as AgentResult;
      }
      if (physAttempt === 2) {
        // 模拟第二轮 inner 中途中断，验证 执行记录已保留 initial 进度。
        throw Error('模拟眼部物理第二轮中断');
      }
      return { text: '检查完成', harness: 'claude', threadId: 'step07-fixture' } as AgentResult;
    },
  };
  await assert.rejects(
    runWorkflow({ name: 'demo', dir: root, step: 'step07_eye-physics' }, { agents: physAgents }),
    /模拟眼部物理第二轮中断/,
  );
  assert.deepEqual(await completed(physStep), ['initial']);
  assert.notEqual((await managed.execution(physStep)).state, 'completed');

  // 续跑：跳过已验收的 initial，直接完成 inner 轮次并保留第一轮已写入的物理与关键形。
  await runWorkflow({ name: 'demo', dir: root, step: 'step07_eye-physics', resume: true }, { agents: physAgents });
  assert.deepEqual(await completed(physStep), ['initial', 'inner']);
  assert.equal((await managed.execution(physStep)).state, 'completed');
  const eyePhysDoc = JSON.parse(await readFile(join(task, 'physics.json'), 'utf8'));
  assert.ok(eyePhysDoc.groups.some((g: { id: string }) => g.id === 'EyeSparkle'));
  const eyePhysForm = JSON.parse(await readFile(join(task, 'forms/facial-eye-physics.json'), 'utf8'));
  assert.equal(eyePhysForm.poses['sparkle-dim']['eye-l-iris'].opacity, 0.35);
  assert.equal(await resolveStepKraPath(task, physStep), join(task, 'character.kra'));
  assert.equal(shadowBindingsPath(task, physStep), 'shadows.json');

  // step08_facial-vtube：继承 step07_eye-physics 与上游头身映射，用通用 edit_vtube 校准五官映射并保护上游规则。
  // 先在 step07_eye-physics 上写入一条模拟上游头身映射以验证保留逻辑。
  await writeFile(join(task, 'vtube.json'), JSON.stringify({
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
        const layersDir = join(task, 'layers');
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
      return { text: '检查完成', harness: 'claude', threadId: 'step08-fixture' } as AgentResult;
    },
  };
  await assert.rejects(
    runWorkflow({ name: 'demo', dir: root, step: 'step08_facial-vtube' }, { agents: vtubeAgents }),
    /模拟五官面捕步骤中途中断/,
  );
  await runWorkflow({ name: 'demo', dir: root, step: 'step08_facial-vtube', resume: true }, { agents: vtubeAgents });
  assert.equal((await managed.execution(vtubeStep)).state, 'completed');
  const finalVtube = JSON.parse(await readFile(join(task, 'vtube.json'), 'utf8'));
  assert.equal(finalVtube.ParameterSettings.length, 3);
  assert.equal(finalVtube.ParameterSettings[0].OutputLive2D, 'ParamAngleX');
  assert.ok(finalVtube.ParameterSettings.some((s: { OutputLive2D: string }) => s.OutputLive2D === 'ParamEyeLOpen'));
  assert.ok(finalVtube.ParameterSettings.some((s: { OutputLive2D: string }) => s.OutputLive2D === 'ParamMouthOpenY'));
  assert.equal(shadowBindingsPath(task, vtubeStep), 'shadows.json');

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
        const layersDir = join(task, 'layers');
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
      return { text: '检查完成', harness: 'claude', threadId: 'step09-fixture' } as AgentResult;
    },
  };
  await assert.rejects(
    runWorkflow({ name: 'demo', dir: root, step: 'step09_expressions' }, { agents: exprAgents }),
    /模拟基础表情步骤中途中断/,
  );
  assert.ok((await managed.execution(exprStep)).drafts?.['expressions/smile.exp3.json']);
  await runWorkflow({ name: 'demo', dir: root, step: 'step09_expressions', resume: true }, { agents: exprAgents });
  assert.equal((await managed.execution(exprStep)).state, 'completed');
  const finalExprIndex = JSON.parse(await readFile(join(task, 'expressions.json'), 'utf8'));
  assert.equal(finalExprIndex.expressions.length, 1);
  assert.equal(finalExprIndex.expressions[0].id, 'smile');
  const smileExp3 = JSON.parse(await readFile(join(task, 'expressions/smile.exp3.json'), 'utf8'));
  assert.equal(smileExp3.Type, 'Live2D Expression');
  assert.equal(smileExp3.Parameters.length, 3);
  assert.ok(smileExp3.Parameters.some((p: { Id: string }) => p.Id === 'ParamBrowLY'));
  // 继承 step08_facial-vtube 的 vtube.json 不丢失。
  const inheritedVtube = JSON.parse(await readFile(join(task, 'vtube.json'), 'utf8'));
  assert.equal(inheritedVtube.ParameterSettings.length, 3);
  assert.equal(shadowBindingsPath(task, exprStep), 'shadows.json');
  // A later draft must not replace the committed eye groups in either export path.
  await writeFile(join(task, eyeKra), 'uncommitted draft');
  const published = await managed.run(() => delivery(task, { ...managed.state, from: 'facial-rig', to: 'facial-rig' }));
  assert.deepEqual(await published.read(eyeKra), grouped);
  assert.deepEqual(await readFile(join(published.modelRoot, eyeKra)), grouped);
  await writeFile(join(task, eyeKra), grouped);
  await managed.recover(eyeStep, 'retry');
  assert.deepEqual(await readFile(join(task, eyeKra)), originalKra);
  assert.deepEqual(await managed.history.read(eyesCommit, eyeKra), grouped);
});
