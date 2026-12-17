import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { readCubismSources } from '../../cubism-export/sources.ts';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { defaultMotionBlendForm } from '../../shared/default-motion.ts';
import { discoverRigSteps } from '../../shared/deformer/kra-catalog.ts';
import { loadStepSnapshot, saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../../shared/deformer/types.js';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { createEditPhysicsTool } from '../../shared/tools/edit_physics/index.ts';
import { createEditParameterTool, createInspectPhysicsTool } from '../../shared/tools/rig.ts';
import { prepareDefaultMotionActiveIdle } from '../preparation.ts';
import { runWorkflow } from '../run.ts';

function minimalKra(): Buffer {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC xmlns="http://www.calligra.org/DTD/krita">
  <IMAGE width="512" height="512" name="demo" colorspacename="RGBA">
    <layers>
      <layer nodetype="paintlayer" name="body" uuid="{11111111-1111-4111-8111-111111111111}" visible="1" opacity="255" x="0" y="0" />
      <layer nodetype="paintlayer" name="zipper" uuid="{22222222-2222-4222-8222-222222222222}" visible="1" opacity="255" x="0" y="0" />
    </layers>
  </IMAGE>
</DOC>`;
  return Buffer.from(zipSync({ 'maindoc.xml': strToU8(xml) }));
}

function upstreamSnapshot(): StepSnapshot {
  return {
    canvas: [512, 512],
    layers: [
      {
        uuid: '11111111-1111-4111-8111-111111111111', name: 'body', nodeType: 'paintlayer', parentUuid: null, order: 1,
        visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal',
        alphaInherit: false, alphaInheritedFrom: [], bbox: [120, 120, 392, 460],
      },
      {
        uuid: '22222222-2222-4222-8222-222222222222', name: 'zipper', nodeType: 'paintlayer', parentUuid: null, order: 2,
        visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal',
        alphaInherit: false, alphaInheritedFrom: [], bbox: [240, 280, 272, 340],
      },
    ],
    forms: new Map(),
    deformers: {
      version: 3,
      kind: 'deformer-tree',
      axis: 256,
      deformers: [
        { id: 'body_root', kind: 'rotation', parent: null, pivot: [256, 300], baseAngle: 0 },
        { id: 'head_rotation', kind: 'rotation', parent: 'body_root', pivot: [256, 180], baseAngle: 0 },
      ],
      parents: {
        '11111111-1111-4111-8111-111111111111': 'body_root',
        '22222222-2222-4222-8222-222222222222': 'body_root',
      },
    },
    parameters: {
      version: 1,
      kind: 'parameters',
      bindings: [],
      parameters: [
        { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
        { id: 'ParamHairPhys', min: -1, max: 1, default: 0 },
      ],
    },
    physics: {
      version: 2,
      kind: 'physics3',
      fps: 60,
      groups: [{
        id: 'hair',
        inputs: [{ param: 'ParamAngleX', type: 'angle', weight: 100 }],
        outputs: [{ param: 'ParamHairPhys', type: 'angle', weight: 100, vertexIndex: 1, scale: 1 }],
        normalization: { position: { minimum: -10, maximum: 10, default: 0 }, angle: { minimum: -30, maximum: 30, default: 0 } },
        vertices: [
          { position: [0, 0], radius: 0, mobility: 1, delay: 1, acceleration: 1 },
          { position: [0, 5], radius: 5, mobility: 0.9, delay: 0.8, acceleration: 1 },
        ],
      }],
    },
    vtube: {
      ParameterSettings: [{
        Input: 'FaceAngleX', OutputLive2D: 'ParamAngleX',
        InputRangeLower: -30, InputRangeUpper: 30, OutputRangeLower: -30, OutputRangeUpper: 30,
      }],
    },
    expressions: {
      version: 1,
      kind: 'expressions',
      expressions: [{ id: 'neutral', source: 'neutral', defaultActive: true }],
    },
    expressionDocs: new Map([['neutral', { Type: 'Live2D Expression', Parameters: [] }]]),
    motions: {
      version: 1,
      kind: 'motions',
      motions: [{ id: 'nod', source: 'nod', role: 'trigger' }],
    },
    animations: new Map([['nod', {
      Version: 3,
      Meta: { Duration: 1, Fps: 60, Loop: false, AreBeziersRestricted: true },
      Curves: [{ Target: 'Parameter', Id: 'ParamAngleX', Segments: [0, 0, 0, 1, 15] }],
    }]]),
  };
}

async function seedFixture(task: string) {
  const artDir = join(task, 'facial-rig/step05_eye-detail');
  const facialInitDir = join(task, 'facial-rig/step01_artwork');
  const exprDir = join(task, 'facial-rig/step09_expressions');
  const planDir = join(task, 'default-motion/step01_plan');
  await mkdir(artDir, { recursive: true });
  await mkdir(facialInitDir, { recursive: true });
  await mkdir(exprDir, { recursive: true });
  await mkdir(planDir, { recursive: true });
  await writeFile(join(task, 'character.kra'), minimalKra());
  await saveStepSnapshot(task, '.', upstreamSnapshot());
  await writeFile(join(facialInitDir, 'source.json'), JSON.stringify({
    version: 1,
    step: '.',
    document: 'character.kra',
    upstreamDocument: 'character.kra',
  }));
  await writeFile(join(artDir, 'character-facial.kra'), minimalKra());
  await writeFile(join(artDir, 'shadows.json'), JSON.stringify({ shadows: [] }));
  await writeFile(join(artDir, 'source.json'), JSON.stringify({ document: 'facial-rig/step05_eye-detail/character-facial.kra' }));
  await saveStepSnapshot(task, 'facial-rig/step09_expressions', upstreamSnapshot(), { writeExpressions: true, writeMotions: true });
  await writeFile(join(exprDir, '.completed'), '');
  await writeFile(join(planDir, 'source.json'), JSON.stringify({
    upstream: 'facial-rig/step09_expressions',
    document: 'facial-rig/step05_eye-detail/character-facial.kra',
    shadows: 'facial-rig/step05_eye-detail/shadows.json',
  }));
  await writeFile(join(planDir, 'plan.json'), JSON.stringify({
    version: 1,
    summary: '全身呼吸与拉链吊坠有源物理。',
    activeParts: [
      { id: 'breath', name: '全身呼吸', goal: '胸肩微抬，头发入口混入少量呼吸。' },
      { id: 'zipper_pull', name: '拉链吊坠', goal: '挂点下建局部旋转与短摆链。' },
    ],
    motionClips: [
      { id: 'breath', name: '自然呼吸', linkedActivePartId: 'breath', goal: '4 秒贝塞尔舒缓呼吸。' },
    ],
    skippedParts: [],
  }));
  await writeFile(join(planDir, 'notes.md'), '# 盘点\n完成。\n');
  await writeFile(join(planDir, '.completed'), '');
  const layersDir = join(task, 'default-motion/step02_active-idle/layers');
  await mkdir(layersDir, { recursive: true });
  const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  for (const uuid of ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']) {
    await writeFile(join(layersDir, `${uuid}.png`), png1x1);
  }
}

test('step02_active-idle enforces static blend/idle boundaries while keeping local deformers and custom parameters open', async t => {
  const root = await mkdtemp(join(tmpdir(), 'default-motion-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await seedFixture(task);

  const prepared = await prepareDefaultMotionActiveIdle(task, 'default-motion/step02_active-idle', 'default-motion/step01_plan', {
    injectedAgents: true,
  });
  const stepDir = 'default-motion/step02_active-idle';
  const base = prepared.context.base;

  // Inserting a child rotation deformer under body_root and reparenting zipper onto it is allowed.
  const validChild = structuredClone(base);
  validChild.deformers.deformers.push({ id: 'rot_zipper', kind: 'rotation', parent: 'body_root', pivot: [260, 320], baseAngle: 0 });
  validChild.deformers.parents!['22222222-2222-4222-8222-222222222222'] = 'rot_zipper';
  assert.doesNotThrow(() => prepared.context.assertEdit?.(validChild));

  // Local binding in default-motion must use mode="blend" (primary is rejected).
  const badBinding = structuredClone(base);
  badBinding.parameters.bindings.push({
    id: 'bad_primary',
    source: defaultMotionBlendForm,
    mode: 'primary',
    axes: [{ parameterId: 'ParamBreath', keys: [0, 1] }],
    keyforms: { 0: 'rest', 1: 'inhale' },
  });
  assert.throws(() => prepared.context.assertEdit?.(badBinding), /mode: "blend"/);

  // Reclassifying any motion targeting face-tracking main axis ParamAngleX as role=idle is rejected.
  const promotedTrigger = structuredClone(base);
  promotedTrigger.motions!.motions[0].role = 'idle';
  assert.throws(() => prepared.context.assertEdit?.(promotedTrigger), /面捕主轴参数 ParamAngleX/);

  // Role=idle animation targeting face-tracking main axis ParamAngleX is rejected.
  const badIdle = structuredClone(base);
  badIdle.motions = { version: 1, kind: 'motions', motions: [{ id: 'bad', source: 'bad', role: 'idle' }] };
  badIdle.animations = new Map([['bad', {
    Version: 3, Meta: { Duration: 2, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'ParamAngleX', Segments: [0, 0, 0, 2, 10] }],
  }]]);
  assert.throws(() => prepared.context.assertEdit?.(badIdle), /面捕主轴参数 ParamAngleX/);

  // Deleting an inherited physics group ("hair") via edit_physics is rejected,
  // while creating and removing a new local group in this step is allowed.
  const inspectPhysics = createInspectPhysicsTool(prepared.context);
  const editParameter = createEditParameterTool(prepared.context);
  const editPhysics = createEditPhysicsTool(prepared.context);
  const signal = new AbortController().signal;
  const parse = (res: { contentItems: Array<{ type: string; text?: string }> }) => JSON.parse(res.contentItems[0].text!);
  const initialPhys = parse(await inspectPhysics.execute({}, signal));
  await assert.rejects(
    editPhysics.execute({ revision: initialPhys.revision, remove: ['hair'] }, signal),
    /已有物理组 hair 受保护，只能删除本步新建的物理组/,
  );
  const createdParam = parse(await editParameter.execute({
    revision: initialPhys.revision,
    operations: [{ op: 'create_parameter', parameter: { id: 'ParamZipperPhys', min: -1, max: 1, default: 0 } }],
  }, signal));
  const addedGroup = parse(await editPhysics.execute({
    revision: createdParam.revision,
    groups: [{
      id: 'zipper_phys',
      inputs: [{ param: 'ParamBreath', type: 'y', weight: 100 }],
      pendulum: [{ length: 5, mobility: 0.9, delay: 0.8, acceleration: 1 }],
      outputs: [{ param: 'ParamZipperPhys', vertexIndex: 1, scale: 1, weight: 100 }],
    }],
  }, signal));
  assert.ok(addedGroup.groups.includes('zipper_phys'));
  const removedGroup = parse(await editPhysics.execute({
    revision: addedGroup.revision,
    remove: ['zipper_phys'],
  }, signal));
  assert.deepEqual(removedGroup.groups, ['hair']);

  // Round-1 check rejects when no active physics or breathing form has been authored yet.
  await assert.rejects(prepared.verifyPhysicsRound(), /尚未写入任何有源物理/);

  // Partial/corrupted snapshot (deformers.json missing while physics.json exists) refuses to silently overwrite.
  await rm(join(task, stepDir, 'deformers.json'));
  await assert.rejects(
    prepareDefaultMotionActiveIdle(task, stepDir, 'default-motion/step01_plan', { injectedAgents: true }),
    /残缺草稿/,
  );
});

test('step02_active-idle runs two rounds on one persistent session, resumes mid-step, and wires into discovery & Cubism export', async t => {
  const root = await mkdtemp(join(tmpdir(), 'default-motion-step02-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await seedFixture(task);

  const knowledge = stepKnowledge('default-motion', 'step02_active-idle');
  assert.deepEqual(knowledge.rounds('main').map(r => r.id), ['initial', 'motions']);

  // First run: Round 1 succeeds and commits rounds.json, Round 2 aborts mid-way to simulate interruption.
  const firstRunCalls: { name?: string; hasResumeContext: boolean }[] = [];
  let sessionCount = 0;
  await assert.rejects(runWorkflow({
    name: 'demo',
    dir: root,
    step: 'step02_active-idle',
  }, {
    agents: {
      createSession() {
        sessionCount++;
        return {
          async run(agentTask: AgentTask) {
            firstRunCalls.push({ name: agentTask.name, hasResumeContext: Boolean(agentTask.resumeContext) });
            if (firstRunCalls.length === 1) {
              // Author active physics + breathing form in Round 1.
              const inspect = agentTask.tools!.find(tool => tool.name === 'inspect_rig')!;
              const editPhysics = agentTask.tools!.find(tool => tool.name === 'edit_physics')!;
              const inspected = JSON.parse(((await inspect.execute({}, new AbortController().signal)).contentItems[0] as { text: string }).text);
              const physRes = await editPhysics.execute({
                revision: inspected.revision,
                groups: [{
                  id: 'hair',
                  inputs: [
                    { param: 'ParamAngleX', type: 'angle', weight: 100 },
                    { param: 'ParamBreath', type: 'y', weight: 15 },
                  ],
                }],
              }, new AbortController().signal);
              assert.equal(physRes.success, true);
              return { text: JSON.stringify({ error: null }), images: [], threadId: 'thread-step02-1' };
            }
            throw Error('simulated interruption during round 2');
          },
          async close() {},
        };
      },
      async run() { throw Error('should use session'); },
    },
  }), /simulated interruption/);

  assert.equal(sessionCount, 1);
  assert.equal(firstRunCalls.length, 2);
  assert.equal(firstRunCalls[0].hasResumeContext, false);
  assert.equal(firstRunCalls[1].hasResumeContext, true);
  // Intermediate checkpoint rounds.json records completed Round 1.
  const savedRounds = JSON.parse(await readFile(join(task, 'default-motion/step02_active-idle/rounds.json'), 'utf8'));
  assert.deepEqual(savedRounds.completed, ['initial']);

  // Second run with explicit --resume: clears saved threadId while keeping rounds.json & Round 1 edits, and runs only Round 2!
  const resumeCalls: { name?: string; threadId?: string }[] = [];
  const summary = await runWorkflow({
    name: 'demo',
    dir: root,
    step: 'step02_active-idle',
    resume: true,
  }, {
    agents: {
      createSession(threadId) {
        return {
          async run(agentTask: AgentTask) {
            resumeCalls.push({ name: agentTask.name, threadId });
            const listMotions = agentTask.tools!.find(tool => tool.name === 'edit_motion')!;
            const listed = JSON.parse(((await listMotions.execute({ action: 'list_motions' }, new AbortController().signal)).contentItems[0] as { text: string }).text);
            const setRes = await listMotions.execute({
              action: 'set_motion',
              revision: listed.revision,
              ref: { id: 'breath', name: '自然呼吸', role: 'idle', loop: true },
              doc: {
                Version: 3,
                Meta: { Duration: 4, Fps: 60, Loop: true, AreBeziersRestricted: true },
                Curves: [{
                  Target: 'Parameter',
                  Id: 'ParamBreath',
                  Segments: [0, 0, 1, 0.6, 0, 1.2, 1, 1.8, 1, 1, 2.5, 1, 3.2, 0, 4, 0],
                }],
              },
            }, new AbortController().signal);
            assert.equal(setRes.success, true);
            await writeFile(join(task, 'default-motion/step02_active-idle/notes.md'), '# 制作记录\n呼吸与有源物理验收通过。\n');
            return { text: JSON.stringify({ error: null }), images: [], threadId: threadId ?? 'thread-step02-resumed' };
          },
          async close() {},
        };
      },
      async run() { throw Error('should use session'); },
    },
  });

  assert.match(summary, /step02_active-idle/);
  assert.equal(resumeCalls.length, 1);
  assert.equal(resumeCalls[0].threadId, undefined);
  await assert.rejects(stat(join(task, 'default-motion/step02_active-idle/rounds.json')), { code: 'ENOENT' });
  await assert.doesNotReject(stat(join(task, 'default-motion/step02_active-idle/.completed')));

  // Discovery prefers completed default-motion/step02_active-idle over facial-rig/step09_expressions.
  const discovered = await discoverRigSteps(task);
  assert.equal(discovered[0], 'default-motion/step02_active-idle');

  // Verify the saved snapshot has ParamBreath + default-motion form + mixed physics + breath idle motion.
  const saved = await loadStepSnapshot(task, 'default-motion/step02_active-idle', upstreamSnapshot().layers, { canvas: [512, 512], includeLocalForms: true });
  assert.ok(saved.parameters.parameters.some(p => p.id === 'ParamBreath'));
  assert.ok(saved.forms.has(defaultMotionBlendForm));
  assert.ok(saved.physics?.groups[0].inputs.some(i => i.param === 'ParamBreath'));
  assert.ok(saved.motions?.motions.some(m => m.id === 'breath' && m.role === 'idle'));

  // Verify Cubism export source discovery selects default-motion/step02_active-idle and carries its idle motion.
  const sources = await readCubismSources(task, {
    version: 1, archive: true, from: 'part-layering', to: 'shadow', jobs: 1, standard: true, normalDepth: false,
    clothingMode: 'auto', status: 'completed', createdAt: '', updatedAt: '', sections: {},
  });
  assert.ok(sources.document.replace(/\\/g, '/').endsWith('/facial-rig/step05_eye-detail/character-facial.kra'), sources.document);
  assert.ok(sources.rig?.motions?.motions.some(m => m.id === 'breath' && m.role === 'idle'));
  assert.ok(sources.rig?.physics?.groups[0].inputs.some(i => i.param === 'ParamBreath'));
});
