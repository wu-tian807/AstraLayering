import { withCodex } from '../../shared/tests/fake-codex.ts';
import { nodeExecutables } from '../../clothing-part-layering/tests/node-executables.ts';
// First, so a direct `node --test` of this file also keeps its own Krita slots and
// ignores the local .env, as `pnpm test` does through --import.
import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { runWorkflow as executeWorkflow } from '../run.ts';
import { managedTask, seedModel } from '../../shared/tests/managed-task.ts';
import { modelValidator } from '../../shared/agents/model-validation.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { createEditShadowsTool } from '../../shared/tools/edit_shadows/index.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { readCubismSources } from '../../cubism-export/sources.ts';
import { mockRaster } from '../../shared/tests/raster-delivery.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { fakeCodexCli } from '../../shared/tests/fake-codex.ts';
import type { AgentRequest } from '../../shared/raster/agent.ts';
import { sectionAgentSteps } from '../../shared/agents/preflight.ts';
import { parseArguments } from '../../workflow/run.ts';
import { runTask } from '../../workflow/runner.ts';
import { readRun, taskStatus } from '../../workflow/state.ts';

function runWorkflow(options: Parameters<typeof executeWorkflow>[0],
  deps: NonNullable<Parameters<typeof executeWorkflow>[1]> & { managed: Awaited<ReturnType<typeof managedTask>> }) {
  return deps.managed.run(() => executeWorkflow(options, deps));
}

const kritaSlots = () => readdir(process.env.ASTRA_STUDIO_KRITA_SLOTS!).catch(error => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[]; throw error;
});

const xml = `<DOC><IMAGE width="2" height="2"><layers>
<layer name="Caster" uuid="caster" nodetype="paintlayer" compositeop="normal"/>
<layer name="Receiver group" uuid="group" nodetype="grouplayer" passthrough="0"><layers>
<layer name="Shadow" uuid="shadow" nodetype="paintlayer" colorspacename="RGBA" channelflags="1110" compositeop="normal"/>
<layer name="Face" uuid="face" nodetype="paintlayer" compositeop="normal"/>
</layers></layer></layers></IMAGE></DOC>`;
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'astra-shadow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case'), source = join(task, '.cache/assembly');
  const color = await sharp(Buffer.from([180, 160, 140, 255, 180, 160, 140, 128, 180, 160, 140, 0, 180, 160, 140, 255]),
    { raw: { width: 2, height: 2, channels: 4 } }).png().toBuffer();
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': color });
  await mkdir(task, { recursive: true });
  await writeFile(join(task, 'character.kra'), kra);
  await writeFile(join(task, 'character.png'), color);
  for (const prefix of ['', 'clothing-']) {
    await writeFile(join(task, prefix + 'groups.json'), JSON.stringify({ groups: [{ id: 'hair' }, { id: 'face' }] }));
    await writeFile(join(task, prefix + 'occlusion.json'), '{}');
  }
  await writeFile(join(task, 'simplified-subject.png'), color);
  const managed = await managedTask(task);
  await managed.seed('character-assembly', ['character.kra', 'character.png']);
  const options = { name: 'case', dir: root, krita: process.execPath };
  const deps = { managed, environment: withCodex(loadWorkflowEnvironment({}, root), await fakeCodexCli(root)), preflight: async (executable: string) => ({ executable }) };
  const deliver = async (request: AgentRequest) => {
    const mock = await mockRaster(request, request.step + '-thread');
    const path = request.step === 'shadow_maps' ? join(task, 'lighting') : task;
    if (request.step === 'shadow_mask') {
      await writeFile(join(path, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': color, 'changed': color }));
      await writeFile(join(path, 'character.png'), color);
      await writeFile(join(path, 'face-review.png'), color);
      await writeFile(join(path, 'shadows.json'), JSON.stringify({ version: 2, shadows: [{
        id: 'hair-face', casterPartId: 'character:hair', receiverPartId: 'character:face',
        casterLayerUuids: ['caster'], receiverLayerUuids: ['face'], shadowLayerUuid: 'shadow', clipBaseLayerUuid: 'face',
        follow: 'caster', blendMode: 'normal', testOffsets:[[0,0],[1,0]], notes:'fixture coverage',
      }], excluded: [] }));
    } else {
      await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 128, g: 128, b: 255 } } }).png().toFile(join(path, 'normal.png'));
      await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 180, g: 180, b: 180 } } }).png().toFile(join(path, 'depth.png'));
    }
    return mock.finish();
  };
  return { root, task, managed, source, color, kra, options, deps, deliver };
}
test('蒙版固定执行，可选法线深度和蒙版并行，续跑沿用开关', { timeout: 30_000 }, async t => {
  nodeExecutables(t);
  const parsed = parseArguments(['--name', 'case', '--normal-depth']);
  assert.ok(parsed.mode !== 'help'); assert.equal(parsed.options.normalDepth, true);
  assert.throws(() => parseArguments(['--name', 'case', '--normal-depth', '--no-normal-depth']));
  assert.deepEqual(sectionAgentSteps('shadow'), ['shadow_mask']);
  assert.deepEqual(sectionAgentSteps('normal-depth'), ['shadow_maps']);
  const f = await fixture(t);
  assert.equal(f.deps.environment.stepImages.shadow_mask, undefined);
  assert.ok(f.deps.environment.stepImages.shadow_maps);
  const route = { ...f.options, from: 'shadow', to: 'shadow' } as const;
  const ids: string[] = [];
  const deps = { ...f.deps, execute: async (id: string) => {
    ids.push(id); return { summary: id, output: id + '/delivery' };
  } };
  await runTask(route, deps);
  assert.deepEqual(ids.splice(0), ['shadow']);
  const pending = Promise.withResolvers<void>();
  const joined = await runTask({ ...route, normalDepth: true }, { ...f.deps, execute: async (id, run) => {
    assert.equal(run.normalDepth, true);
    if (id === 'shadow') {
      const timer = setTimeout(() => pending.reject(new Error('法线深度未与蒙版并行')), 1000);
      try { await pending.promise; } finally { clearTimeout(timer); }
    } else { assert.equal(id, 'normal-depth'); pending.resolve(); }
    return deps.execute(id);
  } });
  assert.deepEqual(ids.toSorted(), ['normal-depth', 'shadow']);
  assert.equal(joined.output, 'shadow/delivery');
  assert.equal((await readRun(f.task))?.normalDepth, true);
  const sections = await taskStatus(f.options);
  assert.deepEqual(sections.sections.map(section => section.id), ['shadow', 'normal-depth']);
  await runTask({ ...route, normalDepth: false }, deps);
  assert.deepEqual((await taskStatus(f.options)).sections.map(section => section.id), ['shadow']);
  await runTask({ ...route, from: 'normal-depth', to: 'normal-depth' }, deps);
  assert.deepEqual((await taskStatus(f.options)).sections.map(section => section.id), ['normal-depth']);
});
test('dry-run and missing upstream neither dispatch the agent nor create step state', async t => {
  const f = await fixture(t);
  let calls = 0;
  const deps = { ...f.deps, agent: async () => { calls++; return { status: 'completed' as const, summary: '' }; } };
  for (const shadowMode of ['mask', 'normal-depth'] as const) {
    await runWorkflow({ ...f.options, shadowMode, dryRun: true }, deps);
  }
  await assert.rejects(readFile(join(f.task, 'shadow/selection.json')), { code: 'ENOENT' });
  await rm(join(f.task, 'character.kra'));
  await assert.rejects(runWorkflow(f.options, deps), Error);
  assert.equal(calls, 0);
});

test('公共步骤范围只接受本次选中的 Shadow 分支', async t => {
  const f = await fixture(t);
  let calls = 0;
  const deps = { ...f.deps, agent: async () => { calls++; return { status: 'completed' as const, summary: '' }; } };
  const options = { ...f.options, shadowMode: 'normal-depth' as const, dryRun: true };
  await assert.rejects(runWorkflow({ ...options, selection: { fromStep: 'step01_mask' } }, deps), Error);
  await runWorkflow({ ...options, selection: { fromStep: 'step01' } }, deps);
  assert.equal(calls, 0);
  assert.equal(f.managed.state.executions?.['normal-depth/step01_normal-depth'], undefined);
});
test('中断保留同模式 thread；两种 step01 产物共存，重跑只检查选择的产物', async t => {
  const f = await fixture(t); let calls = 0;
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    const mock = await mockRaster(request, 'retained-mask');
    await writeFile(join(mock.context.workspace, 'work.kra'), 'progress'); throw new Error('interrupted');
  } }), Error);
  await f.managed.recover('shadow/step01_mask', 'continue');
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    assert.equal(request.threadId, 'retained-mask');
    assert.equal(await readFile(join(f.task, 'workspace/shadow/step01_mask/001/work.kra'), 'utf8'), 'progress');
    // The mask step operates Krita: the section holds a slot and the agent gets the tool.
    assert.ok(request.tools?.some(tool => tool.name === 'edit_shadows'));
    assert.ok(request.tools?.some(tool => tool.name === 'krita')); assert.equal((await kritaSlots()).length, 1);
    calls++; return f.deliver(request);
  } });
  const mask = await readFile(join(f.task, 'character.kra'));
  await runWorkflow({ ...f.options, shadowMode: 'normal-depth' }, { ...f.deps, agent: async request => {
    assert.equal(request.threadId, undefined); assert.equal(request.step, 'shadow_maps');
    // The maps step does not use Krita: no slot, no tool.
    assert.ok(!request.tools?.some(tool => tool.name === 'edit_shadows'));
    assert.ok(!request.tools?.some(tool => tool.name === 'krita')); assert.deepEqual(await kritaSlots(), []);
    calls++; return f.deliver(request);
  } });
  assert.equal(calls, 2);
  assert.deepEqual(await kritaSlots(), []);
  assert.deepEqual(await readFile(join(f.task, 'character.kra')), mask);
  const normal = await sharp(join(f.task, 'lighting/normal.png')).raw().toBuffer();
  assert.deepEqual([...normal.filter((_value, i) => i % 4 === 3)], [255, 128, 0, 255]);
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('completed step must be kept') });
  assert.equal((await f.managed.execution('normal-depth/step01_normal-depth')).state, 'completed');
  assert.equal((await f.managed.execution('shadow/step01_mask')).state, 'completed');
  assert.notDeepEqual(mask, Buffer.from(f.kra));
  assert.deepEqual(await readFile(join(f.source, 'character.kra')), Buffer.from(f.kra));
});

test('法线深度提交失败只补提交，完成后不重新派发', async t => {
  const f = await fixture(t);
  const options = { ...f.options, shadowMode: 'normal-depth' as const };
  const commit = f.managed.history.commit;
  f.managed.history.commit = async () => { throw new Error('disk full'); };
  await assert.rejects(runWorkflow(options, { ...f.deps, agent: f.deliver }), /disk full/);
  const saved = await readFile(join(f.task, 'lighting/normal.png'));
  const key = 'normal-depth/step01_normal-depth';
  assert.equal((await f.managed.execution(key)).state, 'saving');
  f.managed.history.commit = commit;
  const deps = { ...f.deps, agent: async () => assert.fail('must not generate maps again') };
  await runWorkflow(options, deps);
  const head = await f.managed.history.head();
  assert.equal((await f.managed.execution(key)).state, 'completed');
  await runWorkflow(options, deps);
  assert.equal(await f.managed.history.head(), head);
  assert.deepEqual(await readFile(join(f.task, 'lighting/normal.png')), saved);
});

test('错误裁切引用与错误尺寸不能标记完成或切换预览方式', async t => {
  const f = await fixture(t);
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    const path = join(request.outputDirectory!, 'shadows.json'), data = JSON.parse(await readFile(path, 'utf8'));
    data.shadows[0].clipBaseLayerUuid = 'missing'; await writeFile(path, JSON.stringify(data)); return result;
  } }), Error);
  assert.equal((await f.managed.execution('shadow/step01_mask')).state, 'failed');
  await assert.rejects(runWorkflow({ ...f.options, shadowMode: 'normal-depth' }, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toFile(join(request.outputDirectory!, 'lighting/depth.png'));
    return result;
  } }), Error);
  await assert.rejects(readFile(join(f.task, 'shadow/selection.json')), { code: 'ENOENT' });
});
test('一张完整阴影支持多个真实受影 part；未知部件不能登记完成', async t => {
  const f = await fixture(t);
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    const path = join(request.outputDirectory!, 'shadows.json'), data = JSON.parse(await readFile(path, 'utf8'));
    delete data.shadows[0].receiverPartId;
    data.shadows[0].receiverPartIds = ['character:face', 'character:hair'];
    await writeFile(path, JSON.stringify(data));
    return result;
  } });
  const invalid = await fixture(t);
  await assert.rejects(runWorkflow(invalid.options, { ...invalid.deps, agent: async request => {
    const result = await invalid.deliver(request);
    const path = join(request.outputDirectory!, 'shadows.json'), data = JSON.parse(await readFile(path, 'utf8'));
    delete data.shadows[0].receiverPartId;
    data.shadows[0].receiverPartIds = ['character:face', 'character:missing'];
    await writeFile(path, JSON.stringify(data)); return result;
  } }), Error);
  assert.equal((await invalid.managed.execution('shadow/step01_mask')).state, 'failed');
});


test('mask artwork can be inspected from the saved KRA without a model or mapping', async t => {
  const f = await fixture(t);
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    const tool = request.tools?.find(tool => tool.name === 'inspect_rig');
    assert.ok(tool);
    const path = join(request.outputDirectory!, 'shadows.json');
    await rm(path);
    const [item] = (await tool.execute({ targetIds: ['shadow'] }, new AbortController().signal)).contentItems;
    assert.ok(item.type === 'inputText');
    const data = JSON.parse(item.text);
    assert.deepEqual(data.layers.map((layer: { uuid: string }) => layer.uuid), ['shadow']);
    assert.equal(data.layers[0].parentUuid, 'group');
    assert.deepEqual(data.layers[0].alphaInheritedFrom, ['face']);
    assert.ok(!('shadows' in data));
    const edit = request.tools?.find(tool => tool.name === 'edit_shadows');
    assert.ok(edit);
    await edit.execute({ operations: [
      { op: 'create_shadow', shadow: 'Shadow', casters: ['Caster'], receivers: ['Face'] },
    ] }, new AbortController().signal);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { version: 3, shadows: [
      { shadowLayerUuid: 'shadow', casterLayerUuids: ['caster'], receiverLayerUuids: ['face'] },
    ] });
    return result;
  } });
  assert.equal((await f.managed.execution('shadow/step01_mask')).state, 'completed');
});

test('工具与外部写入的跨裁切组接收层在建模验收和直接导出时同判', async t => {
  const f = await fixture(t);
  const scope = { taskRoot: f.task, stepDir: '.' };
  await mkdir(join(f.task, 'layers'));
  for (const name of ['face', 'caster', 'shadow']) await writeFile(join(f.task, 'layers', name + '.png'), f.color);
  await saveStepSnapshot(f.task, '.', (await readRig(scope)).snapshot);
  const tool = createEditShadowsTool(f.task), shadow = 'shadow', casters = ['caster'];
  const edit = (receivers: string[]) => tool.execute({ operations: [{ op: 'create_shadow', shadow, casters, receivers }] },
    new AbortController().signal);
  const reason = /受影图层不属于实际裁切底层/;
  await assert.rejects(edit(['face', 'caster']), reason);
  const path = join(f.task, 'shadows.json');
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await writeFile(path, JSON.stringify({ version: 3, shadows: [
    { shadowLayerUuid: shadow, casterLayerUuids: casters, receiverLayerUuids: ['face', 'caster'] },
  ] }));
  await assert.rejects(modelValidator(scope)(), reason);
  const state = (await seedModel(t, f.task)).state;
  await assert.rejects(readCubismSources(f.task, state), reason);
  await writeFile(path, JSON.stringify({ version: 3, shadows: [] }));
  await edit(['face']);
  await modelValidator(scope)();
  await f.managed.seed('nine-axis', ['character.kra', 'parameters.json', 'deformers.json', 'shadows.json'], 'step03_hair');
  assert.equal((await readCubismSources(f.task, f.managed.state)).shadows.length, 1);
});

test('阴影等待提交时被改坏不能发布，恢复只补交合法结果', async t => {
  const f = await fixture(t), key = 'shadow/step01_mask';
  const commit = t.mock.method(f.managed.history, 'commit', async () => { throw Error('before commit'); });
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: f.deliver }), /before commit/);
  commit.mock.restore();
  const prior = await f.managed.execution(key);
  assert.equal(prior.state, 'saving');
  const path = join(f.task, 'shadows.json'), saved = await readFile(path, 'utf8');
  const data = JSON.parse(saved);
  data.shadows[0].clipBaseLayerUuid = 'caster';
  await writeFile(path, JSON.stringify(data));
  const resume = () => runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('不得派发新的绘制任务') });
  await assert.rejects(resume(), /裁切底层/);
  assert.equal(await f.managed.history.find(prior.executionId, prior.dir), undefined);
  await writeFile(path, saved);
  await resume();
  assert.equal((await f.managed.execution(key)).state, 'completed');
});
