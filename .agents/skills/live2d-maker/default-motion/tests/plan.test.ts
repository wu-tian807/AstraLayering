import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { shadowBindingsPath } from '../../nine-axis/angle-artwork.ts';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { validateDefaultMotionPlan } from '../../shared/default-motion.ts';
import { resolveStepKraPath } from '../../shared/deformer/kra-catalog.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../../shared/deformer/types.js';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { previewPath } from '../../shared/tools/rig-preview.ts';
import { discoverDefaultMotionUpstream, prepareDefaultMotionPlan, readDefaultMotionPlan } from '../preparation.ts';
import { runWorkflow } from '../run.ts';

function minimalSnapshot(): StepSnapshot {
  return {
    canvas: [512, 512],
    layers: [],
    forms: new Map(),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1,
      kind: 'parameters',
      bindings: [],
      parameters: [{ id: 'ParamAngleX', min: -30, max: 30, default: 0 }],
    },
  };
}

test('validateDefaultMotionPlan accepts free-form descriptive plans, tracks pure vs linked clips, and rejects malformed inputs', () => {
  const valid = validateDefaultMotionPlan({
    summary: '整体采用柔和克制的呼吸节奏；悬浮灯笼走纯动画浮沉，猫耳走动画驱动根部加有源物理，丝带仅混入呼吸物理。',
    activeParts: [
      { id: 'breath', name: '全身呼吸与头发微风', goal: '胸肩微抬，伴随一点点头和手臂轻微位移，并给前发与裙摆物理混入少量呼吸感。' },
      { id: 'cat_ears', name: '猫耳有源物理', goal: '建立猫耳根部驱动与耳尖物理摆链。', passiveLinkage: '低头时猫耳轻微下压' },
    ],
    motionClips: [
      { id: 'breath', name: '自然呼吸', linkedActivePartId: 'breath', goal: '柔和舒缓的呼吸引导全身微动。' },
      { id: 'ear_twitch', name: '猫耳偶发轻抖', linkedActivePartId: 'cat_ears', goal: '长留白中偶尔轻抖一次，自然有生命感。' },
      { id: 'lantern_float', name: '灯笼纯浮沉', goal: '纯循环动画，缓慢上下漂浮，无需物理摆链。' },
    ],
    skippedParts: [{ name: '左臂', reason: '抱胸姿势与衣领紧密接触，避免穿插。' }],
  });
  assert.equal(valid.version, 1);
  assert.equal(valid.activeParts.length, 2);
  assert.equal(valid.motionClips.length, 3);
  assert.equal(valid.motionClips[0].linkedActivePartId, 'breath');
  assert.equal(valid.motionClips[2].linkedActivePartId, undefined);
  assert.equal(valid.skippedParts.length, 1);

  assert.throws(() => validateDefaultMotionPlan({
    summary: 'x',
    activeParts: [{ id: 'breath', name: '呼吸', goal: 'g' }],
    motionClips: [{ id: 'ear_twitch', name: '耳抖', linkedActivePartId: 'missing_part', goal: 'g' }],
  }), /不存在/);
  assert.throws(() => validateDefaultMotionPlan({ summary: 'x', activeParts: [], motionClips: [{ id: 'b', name: 'b', goal: 'g' }] }), /activeParts/);
  assert.throws(() => validateDefaultMotionPlan({
    summary: 'x',
    activeParts: [
      { id: 'dup', name: 'a', goal: 'g' },
      { id: 'dup', name: 'b', goal: 'g' },
    ],
    motionClips: [{ id: 'b', name: 'b', goal: 'g' }],
  }), /重复 ID/);
  assert.throws(() => validateDefaultMotionPlan({
    summary: 'x',
    activeParts: [{ id: '../escape', name: 'a', goal: 'g' }],
    motionClips: [{ id: 'b', name: 'b', goal: 'g' }],
  }), /只能包含/);
});

test('step01_plan discovers facial-rig upstream, keeps previews local, and runs end-to-end with read-only tools', async t => {
  const root = await mkdtemp(join(tmpdir(), 'default-motion-plan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');

  const artDir = task;
  await mkdir(task);
  const manager = await (await import('../../shared/tests/managed-task.ts')).managedTask(task);
  await writeFile(join(artDir, 'character.kra'), Buffer.from(zipSync({
    'maindoc.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><DOC xmlns="http://www.calligra.org/DTD/krita"><IMAGE width="512" height="512" name="demo" colorspacename="RGBA"><layers /></IMAGE></DOC>'),
  })));
  await writeFile(join(artDir, 'shadows.json'), JSON.stringify({ shadows: [] }));
  await saveStepSnapshot(task, '.', minimalSnapshot());
  await manager.seed('facial-rig', ['character.kra', 'shadows.json', 'deformers.json', 'parameters.json'], 'step09_expressions');
  assert.equal(await discoverDefaultMotionUpstream(task), 'facial-rig/step09_expressions');

  const knowledge = stepKnowledge('default-motion', 'step01_plan');
  const declaredTools = knowledge.toolNames('main');
  assert.ok(declaredTools.includes('inspect_rig'));
  assert.ok(declaredTools.includes('inspect_paramaters'));
  assert.ok(declaredTools.includes('inspect_physics'));
  assert.ok(declaredTools.includes('view_rig'));
  assert.ok(declaredTools.includes('submit_default_motion_plan'));
  assert.ok(!declaredTools.some(name => name.startsWith('edit_')));

  await mkdir(join(task, 'workspace/default-motion/step01_plan/001'), {recursive:true});
  const prepared = await prepareDefaultMotionPlan(task, 'workspace/default-motion/step01_plan/001', { injectedAgents: true });
  assert.equal(prepared.source.upstream, 'facial-rig/step09_expressions');
  assert.equal(prepared.source.document, 'character.kra');
  assert.equal(prepared.source.shadows, 'shadows.json');

  const generatedPreview = await previewPath(prepared.context, undefined, 'check', 'png');
  assert.ok(generatedPreview.replace(/\\/g, '/').includes('workspace/default-motion/step01_plan/001/views/'), generatedPreview);
  await assert.rejects(
    previewPath(prepared.context, join(task, 'facial-rig/step09_expressions/hijack.png'), 'check', 'png'),
    /must stay inside workspace\/default-motion\/step01_plan/,
  );

  // Incomplete upstream snapshots must never be auto-selected or accepted explicitly.
  await manager.run(async () => {
    const { steps } = await import('../../workflow/executions.ts');
    const id = 'facial-rig/step10_unfinished';
    await steps.getStore()!({ kind: 'begin', dir: id, step: id, outputs: ['deformers.json'] });
  });
  assert.equal(await discoverDefaultMotionUpstream(task), 'facial-rig/step09_expressions');
  await assert.rejects(
    discoverDefaultMotionUpstream(task, 'facial-rig/step10_unfinished'),
    /尚未完成/,
  );

  // The following step has already changed the live model. Planning must
  // inspect and validate the committed source and still write views locally.
  await rm(join(task, 'parameters.json'));
  await manager.run(async () => {
    const { context } = await prepareDefaultMotionPlan(task, 'workspace/default-motion/step01_plan/001', { injectedAgents: true });
    assert.notEqual(context.stepDir, task);
    assert.equal(context.taskRoot, task);
    assert.ok(context.kraPath?.startsWith(context.stepDir));
    assert.ok((await previewPath(context, undefined, 'check', 'png')).includes('workspace/default-motion/step01_plan/001/views'));
  });

  let observedTask: AgentTask | undefined;
  const summary = await manager.run(() => runWorkflow({
    name: 'demo',
    dir: root,
    step: 'step01_plan',
  }, {
    agents: {
      async run(agentTask) {
        observedTask = agentTask;
        const submit = agentTask.tools?.find(tool => tool.name === 'submit_default_motion_plan');
        assert.ok(submit, 'submit_default_motion_plan tool must be registered');
        const response = await submit.execute({
          summary: '角色带有一对兔耳与自然垂落长发，计划做全身呼吸与兔耳间歇轻抖。',
          activeParts: [
            { id: 'breath', name: '全身呼吸与微风混入', goal: '胸肩轻抬伴随头部与手部轻微位移，并向长发物理组混入少量呼吸感。' },
            { id: 'rabbit_ears', name: '兔耳有源物理', goal: '建立兔耳根部轻抖驱动与耳尖弹性摆链。', passiveLinkage: '低头时兔耳轻微前倾' },
          ],
          motionClips: [
            { id: 'breath', name: '全身呼吸', linkedActivePartId: 'breath', goal: '平稳舒缓的自然呼吸节律。' },
            { id: 'ear_twitch', name: '兔耳偶发轻抖', linkedActivePartId: 'rabbit_ears', goal: '长留白背景中偶尔轻抖一次，自然有生命感。' },
          ],
          skippedParts: [{ name: '双手', reason: '双手交叠于身前，不做独立摆臂以免穿帮。' }],
        }, new AbortController().signal);
        assert.equal(response.success, true);
        return {
          text: '已完成角色全身盘点。',
          logDirectory: join(task, 'default-motion/agents/mock'),
          images: [],
        };
      },
    },
  }));

  // Switching upstream after completion without --retry must fail clearly.
  await assert.rejects(manager.run(() =>
    runWorkflow({ name: 'demo', dir: root, upstreamStep: 'facial-rig/step08_facial-vtube' }, { agents: { async run() { throw Error('should not run'); } } })),
    /--retry/);

  assert.match(summary, /step01_plan/);
  assert.equal(observedTask?.step, 'default_motion_plan');
  const savedPlan = await readDefaultMotionPlan(task);
  assert.equal(savedPlan?.activeParts.length, 2);
  assert.equal(savedPlan?.motionClips.length, 2);
  assert.equal(savedPlan?.skippedParts[0].name, '双手');
  assert.equal(await resolveStepKraPath(task, 'default-motion/step01_plan'), 'character.kra');
  assert.equal(shadowBindingsPath(task, 'default-motion/step01_plan'), 'shadows.json');
  await assert.rejects(stat(join(task, 'default-motion/step01_plan/deformers.json')), { code: 'ENOENT' });
  const result = await manager.execution('default-motion/step01_plan');
  assert.equal(result.state, 'completed');
  assert.deepEqual(result.outputs, ['motion-plan.json']);
  assert.equal(result.sources?.['facial-rig/step09_expressions'], manager.state.executions?.['facial-rig/step09_expressions']);
});
