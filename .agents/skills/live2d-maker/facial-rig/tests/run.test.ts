import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { resolveGroup } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { facialBindingsForStage, type FacialRigStage } from '../../shared/facial-rig.ts';
import type { AgentResult } from '../../shared/agents/dispatcher.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { readFacialSnapshot } from '../preparation.ts';
import { runWorkflow } from '../run.ts';

/** 在临时任务里准备上游九轴快照，供 runWorkflow 发现。 */
async function prepareUpstream(root: string): Promise<string> {
  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  await saveStepSnapshot(root, upstream, initialAngleSnapshot(canvas, layers));
  await writeFile(join(root, upstream, '.completed'), '');
  return upstream;
}

test('runWorkflow 把准备成果写入 facial-rig 步骤目录', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-run-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);

  const summary = await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  assert.match(summary, /step01_preparation/);

  // 交付文件必须落在 facial-rig/<step>，不能写进任务根目录。
  const step = join(task, 'facial-rig/step01_preparation');
  for (const name of ['deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md']) {
    assert.ok((await stat(join(step, name))).size > 0, name);
  }
  const parameters = JSON.parse(await readFile(join(step, 'parameters.json'), 'utf8'));
  assert.equal(parameters.parameters.filter((spec: { id: string }) => spec.id === 'ParamEyeLOpen').length, 1);
});

test('单步运行会按 needs 解析已完成的前置步骤', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-step-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });

  // 前置已完成时，单步运行必须进入制作阶段，而不是在 needs 解析处报缺少步骤。
  const agents = { run: async () => { throw Error('fake agent stop'); } };
  await assert.rejects(
    () => runWorkflow({ name: 'demo', dir: root, step: 'step02_eyes' }, { agents: agents as never }),
    /fake agent stop/,
  );
});

test('眼部可停在指定轮次，继续时保护已验收的实际落盘成果', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-eye-rounds-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareUpstream(task);
  const preparation = { name: 'demo', dir: root, step: 'step01_preparation' };
  const eyes = { ...preparation, step: 'step02_eyes' };
  const step = 'facial-rig/step02_eyes';
  await runWorkflow(preparation);
  const writePoses = async (ids: string[], delta = 3) => {
    const { snapshot } = await readFacialSnapshot(task, step, kraTaskPaths.characterAssembled);
    const layer = snapshot.layers.find(item => item.nodeType === 'paintlayer' && item.bbox)!;
    const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (coordinate, index) => coordinate + (index % 2 ? delta : 0));
    for (const plan of facialBindingsForStage('eyes').filter(plan => ids.includes(plan.id))) {
      const group = resolveGroup(snapshot.forms, plan.source);
      snapshot.forms.set(plan.source, { ...group, poses: { ...group.poses, ...Object.fromEntries(plan.poses.map(pose =>
        [pose, { [layer.uuid]: { cols: 2, rows: 2, points } }])) } });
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
  const document = kraTaskPaths.characterAssembled;
  const taskOptions = { name: 'demo', dir: root };
  const makePoses = async (step: string, stage: FacialRigStage, ids?: string[], shift = 3) => {
    const relative = 'facial-rig/' + step;
    const { snapshot } = await readFacialSnapshot(task, relative, document);
    const layer = snapshot.layers.find(item => item.nodeType === 'paintlayer' && item.bbox)!;
    const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (value, index) => value + (index % 2 ? shift : 0));
    for (const plan of facialBindingsForStage(stage).filter(plan => !ids || ids.includes(plan.id))) {
      const group = resolveGroup(snapshot.forms, plan.source);
      const poses = { ...group.poses };
      for (const pose of plan.poses) poses[pose] = { [layer.uuid]: { cols: 2, rows: 2, points } };
      snapshot.forms.set(plan.source, { ...group, poses });
    }
    await saveStepSnapshot(task, relative, snapshot);
    await writeFile(join(task, relative, 'notes.md'), 'fixture receipt');
  };
  const eyeCalls = [['eye-l-open'], ['eye-r-open'], ['eye-ball-x', 'eye-ball-y']];
  const stages: Record<string, [string, FacialRigStage]> = {
    facial_rig_eyes: ['step02_eyes', 'eyes'], facial_rig_brows: ['step03_brows', 'brows'],
    facial_rig_mouth: ['step04_mouth', 'mouth'], facial_rig_smile: ['step05_smile', 'smile'],
  };
  const calls: string[] = [];
  const agents = { async run(agent: { step?: string }) {
    calls.push(agent.step!);
    const [step, stage] = stages[agent.step!];
    await makePoses(step, stage, stage === 'eyes' ? eyeCalls.shift() : undefined);
    return { text: '{"error":null}' } as AgentResult;
  } };
  await runWorkflow(taskOptions, { agents });
  const final = 'facial-rig/step06_verify';
  const output = await readFacialSnapshot(task, final, document);
  const headSource = output.snapshot.parameters.bindings.find(binding => binding.id === 'headXY')!.source;
  assert.ok(headSource.startsWith(upstream + '/forms/'));
  await assert.rejects(stat(join(task, final, 'forms', headSource.split('/').at(-1)!)), { code: 'ENOENT' });
  calls.length = 0;
  await writeFile(join(task, final, 'parameters.json'), '{');
  await runWorkflow(taskOptions, { agents });
  assert.deepEqual(calls, []);
  assert.deepEqual((await readFacialSnapshot(task, final, document)).snapshot.parameters, output.snapshot.parameters);
  await rm(join(task, final, 'forms/facial-mouth.json'));
  await runWorkflow(taskOptions, { agents });
  assert.deepEqual(calls, []);
  assert.deepEqual((await readFacialSnapshot(task, final, document)).snapshot.forms, output.snapshot.forms);
  await makePoses('step02_eyes', 'eyes', ['eye-r-open'], 6);
  calls.length = 0;
  await runWorkflow(taskOptions, { agents });
  const updated = await readFacialSnapshot(task, final, document);
  assert.deepEqual(calls, ['facial_rig_smile'], '笑眼复核变化后的闭合姿势');
  assert.deepEqual(updated.snapshot.forms.get('facial-mouth'), output.snapshot.forms.get('facial-mouth'));
  assert.deepEqual(updated.snapshot.forms.get('facial-brow-left'), output.snapshot.forms.get('facial-brow-left'));
  assert.notDeepEqual(updated.snapshot.forms.get('facial-eye-right'), output.snapshot.forms.get('facial-eye-right'));
});
