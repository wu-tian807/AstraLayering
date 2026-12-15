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
import { runWorkflow } from '../run.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { fakeCodexCli } from '../../shared/tests/fake-codex.ts';
import type { AgentRequest } from '../../shared/raster/agent.ts';
import { sectionAgentSteps } from '../../shared/agents/preflight.ts';
import { parseArguments } from '../../workflow/run.ts';
import { runTask } from '../../workflow/runner.ts';
import { readRun, taskStatus } from '../../workflow/state.ts';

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
  const task = join(root, 'case'), source = join(task, 'character-assembly/step01');
  const color = await sharp(Buffer.from([180, 160, 140, 255, 180, 160, 140, 128, 180, 160, 140, 0, 180, 160, 140, 255]),
    { raw: { width: 2, height: 2, channels: 4 } }).png().toBuffer();
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': color });
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'character-assembled.kra'), kra);
  await writeFile(join(source, 'character-assembled.png'), color);
  await writeFile(join(source, '.completed'), '');
  for (const id of ['part-layering', 'clothing-part-layering']) {
    const path = join(task, id); await mkdir(join(path, 'references'), { recursive: true });
    await writeFile(join(path, 'groups.json'), JSON.stringify({ groups: [{ id: 'hair' }, { id: 'face' }] }));
    await writeFile(join(path, 'occlusion.json'), '{}');
  }
  await writeFile(join(task, 'part-layering/references/simplified-subject.png'), color);
  const options = { name: 'case', dir: root, krita: process.execPath };
  const deps = { environment: withCodex(loadWorkflowEnvironment({}, root), await fakeCodexCli(root)), preflight: async (executable: string) => ({ executable }) };
  const deliver = async (request: AgentRequest) => {
    await request.onEvent({ type: 'thread.started', thread_id: request.threadId ?? (request.step + '-thread') });
    const path = request.outputDirectory!;
    if (request.step === 'shadow_mask') {
      await writeFile(join(path, 'character-shadowed.kra'), kra);
      await writeFile(join(path, 'character-shadowed.png'), color);
      await writeFile(join(path, 'face-review.png'), color);
      await writeFile(join(path, 'shadows.json'), JSON.stringify({ version: 2, shadows: [{
        id: 'hair-face', casterPartId: 'character:hair', receiverPartId: 'character:face',
        casterLayerUuids: ['caster'], receiverLayerUuids: ['face'], shadowLayerUuid: 'shadow', clipBaseLayerUuid: 'face',
        follow: 'caster', blendMode: 'normal', testOffsets:[[0,0],[1,0]], notes:'fixture coverage',
      }], excluded: [] }));
      await writeFile(join(path, 'report.md'), 'fixture delivery');
    } else {
      await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 128, g: 128, b: 255 } } }).png().toFile(join(path, 'normal.png'));
      await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 180, g: 180, b: 180 } } }).png().toFile(join(path, 'depth.png'));
    }
    await writeFile(join(path, 'report.md'), 'fixture delivery');
    return { status: 'completed' as const, summary: 'fixture complete' };
  };
  return { root, task, source, color, kra, options, deps, deliver };
}
test('蒙版固定执行；可选法线深度和蒙版并行，续跑沿用开关', { timeout: 5000 }, async t => {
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
  await rm(join(f.source, 'character-assembled.kra'));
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
  await assert.rejects(readFile(join(f.task, 'normal-depth/step01_normal-depth/.running')), { code: 'ENOENT' });
});
test('中断保留同模式 thread；两种 step01 产物共存，重跑只检查选择的产物', async t => {
  const f = await fixture(t); let calls = 0;
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    await request.onEvent({ type: 'thread.started', thread_id: 'retained-mask' });
    await writeFile(join(request.outputDirectory!, 'work.kra'), 'progress'); throw new Error('interrupted');
  } }), Error);
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    assert.equal(request.threadId, 'retained-mask'); assert.equal(await readFile(join(request.outputDirectory!, 'work.kra'), 'utf8'), 'progress');
    // The mask step operates Krita: the section holds a slot and the agent gets the tool.
    assert.ok(request.tools?.some(tool => tool.name === 'krita')); assert.equal((await kritaSlots()).length, 1);
    calls++; return f.deliver(request);
  } });
  const mask = await readFile(join(f.task, 'shadow/step01_mask/character-shadowed.kra'));
  await runWorkflow({ ...f.options, shadowMode: 'normal-depth' }, { ...f.deps, agent: async request => {
    assert.equal(request.threadId, undefined); assert.equal(request.step, 'shadow_maps');
    // The maps step does not use Krita: no slot, no tool.
    assert.ok(!request.tools?.some(tool => tool.name === 'krita')); assert.deepEqual(await kritaSlots(), []);
    calls++; return f.deliver(request);
  } });
  assert.equal(calls, 2);
  assert.deepEqual(await kritaSlots(), []);
  assert.deepEqual(await readFile(join(f.task, 'shadow/step01_mask/character-shadowed.kra')), mask);
  const normal = await sharp(join(f.task, 'lighting/normal.png')).raw().toBuffer();
  assert.deepEqual([...normal.filter((_value, i) => i % 4 === 3)], [255, 128, 0, 255]);
  // The missing audit report is not needed by any pending step.
  await rm(join(f.task, 'shadow/step01_mask/report.md'));
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('completed step must be kept') });
  assert.equal(JSON.parse(await readFile(join(f.task, 'normal-depth/selection.json'), 'utf8')).mode, 'normal-depth');
  assert.equal(JSON.parse(await readFile(join(f.task, 'shadow/selection.json'), 'utf8')).mode, 'mask');
  assert.deepEqual(await readFile(join(f.source, 'character-assembled.kra')), Buffer.from(f.kra));
});
test('法线深度发布失败保持步骤未完成，继续时只补发布', async t => {
  const f = await fixture(t);
  const options = { ...f.options, shadowMode: 'normal-depth' as const };
  const output = join(f.task, 'normal-depth/step01_normal-depth');
  const lighting = join(f.task, 'lighting');
  await writeFile(lighting, 'blocks publication');

  await assert.rejects(runWorkflow(options, { ...f.deps, agent: request => f.deliver(request) }), Error);
  await readFile(join(output, '.running'));
  await assert.rejects(readFile(join(output, '.completed')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.task, 'shadow/selection.json')), { code: 'ENOENT' });
  const saved = await readFile(join(output, 'normal.png'));

  await rm(lighting);
  await runWorkflow(options, { ...f.deps, agent: async () => assert.fail('validated maps must be reused') });
  await readFile(join(output, '.completed'));
  await assert.rejects(readFile(join(output, '.running')), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(lighting, 'normal.png')), saved);
  assert.deepEqual(await readFile(join(lighting, 'depth.png')), await readFile(join(output, 'depth.png')));
  assert.equal(JSON.parse(await readFile(join(f.task, 'normal-depth/selection.json'), 'utf8')).mode, 'normal-depth');
});
test('已完成的法线深度步骤不重新生成或发布', async t => {
  const f = await fixture(t);
  const options = { ...f.options, shadowMode: 'normal-depth' as const };
  await runWorkflow(options, { ...f.deps, agent: async request => {
    assert.equal(request.step, 'shadow_maps');
    assert.ok(!request.tools?.some(tool => tool.name === 'krita'));
    return f.deliver(request);
  } });
  const output = join(f.task, 'normal-depth/step01_normal-depth');
  const normal = await readFile(join(output, 'normal.png'));
  assert.deepEqual((await readdir(join(f.task, 'normal-depth'))).filter(name => name.startsWith('step')), ['step01_normal-depth']);
  await rm(join(output, 'source.json'));
  await rm(join(f.task, 'lighting'), { recursive: true });
  await runWorkflow(options, { ...f.deps, agent: async () => assert.fail('completed maps must be reused') });
  assert.deepEqual(await readFile(join(output, 'normal.png')), normal);
  await assert.rejects(readFile(join(f.task, 'lighting/normal.png')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(output, 'source.json')), { code: 'ENOENT' });
  await readFile(join(output, '.completed'));
});
test('错误裁切引用与错误尺寸不能标记完成或切换预览方式', async t => {
  const f = await fixture(t);
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    const path = join(request.outputDirectory!, 'shadows.json'), data = JSON.parse(await readFile(path, 'utf8'));
    data.shadows[0].clipBaseLayerUuid = 'missing'; await writeFile(path, JSON.stringify(data)); return result;
  } }), Error);
  await assert.rejects(readFile(join(f.task, 'shadow/step01_mask/.completed')), { code: 'ENOENT' });
  await assert.rejects(runWorkflow({ ...f.options, shadowMode: 'normal-depth' }, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toFile(join(request.outputDirectory!, 'depth.png'));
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
  await assert.rejects(readFile(join(invalid.task, 'shadow/step01_mask/.completed')), { code: 'ENOENT' });
});


test('mask artwork can be inspected from the saved KRA without a model or mapping', async t => {
  const f = await fixture(t);
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    const result = await f.deliver(request);
    const tool = request.tools?.find(tool => tool.name === 'inspect_rig');
    assert.ok(tool);
    const path = join(request.outputDirectory!, 'shadows.json');
    const saved = await readFile(path);
    await rm(path);
    const [item] = (await tool.execute({ targetIds: ['shadow'] }, new AbortController().signal)).contentItems;
    assert.ok(item.type === 'inputText');
    const data = JSON.parse(item.text);
    assert.deepEqual(data.layers.map((layer: { uuid: string }) => layer.uuid), ['shadow']);
    assert.equal(data.layers[0].parentUuid, 'group');
    assert.deepEqual(data.layers[0].alphaInheritedFrom, ['face']);
    assert.ok(!('shadows' in data));
    await writeFile(path, saved);
    return result;
  } });
  await readFile(join(f.task, 'shadow/step01_mask/.completed'));
});
