import { steps, writeExecution } from '../executions.ts';
import { runSection } from '../../shared/step-section.ts';
import { managedTask } from '../../shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { sectionIds, type SectionId } from '../../shared/workflow-graph.ts';
import { completeRun } from '../export.ts';
import { sectionAgentSteps } from '../../shared/agents/preflight.ts';
import { runtimeRequirements } from '../runtime-preparation.ts';
import { runTask, type SectionExecution } from '../runner.ts';
import { AgentBlocked } from '../../shared/agents/system-tools.ts';
import { preflightKrita } from '../krita.ts';
import { checkKrita } from '../../shared/raster/krita.ts';
import { MissingDependencyError } from '../../shared/missing-dependency.ts';
import { type TaskRun, acquireTaskLock, configureRun, directoryFor, readRun, saveRun, selectedSections, taskStatus } from '../state.ts';
import { main, parseArguments, startBackground } from '../run.ts';
import { fakeCodexCli } from '../../shared/tests/fake-codex.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { defaultKnowledgeDirectory, knowledgeDirectory, selectKnowledge } from '../../shared/knowledge.ts';
import { markBaseStep } from '../../shared/tests/dressup-fixture.ts';
import { readTaskLog } from '../log.ts';
import { partSteps, shadowStep } from '../../shared/step-paths.js';
import { stepDeliveries } from '../../shared/step-deliveries.ts';
import { seedPreparedReferences } from '../../part-layering/tests/preparation-fixture.ts';

// Real background workers inherit this and pass the Codex startup check without a build.
process.env.ASTRA_TEST_CODEX_EXECUTABLE = await fakeCodexCli();

const png = (background: string) => sharp({ create: { width: 2, height: 2, channels: 4, background } }).png().toBuffer();
const originalImage = await png('#f00');

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'live2d-runner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { name: 'case', dir, krita: process.execPath };
  const directory = directoryFor(options);
  await mkdir(directory);
  await writeFile(join(directory, 'reference.png'), originalImage);
  return { options, directory };
}
const preflight = async (executable: string) => ({ executable, version: 'test' });
const upscaleEnvironment = async () => ({ supported: true } as const);

async function finishStep(root: string, section: SectionId, step: string, run: TaskRun) {
  const directory = join(root, section);
  const task = await managedTask(root);
  const files = [];
  for (const file of await stepDeliveries(directory, section, step)) {
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, 'fixture');
    files.push(relative(root, file));
  }
  await task.seed(section, files, step);
  run.executions = task.state.executions;
}

test('startup prepares one catalog before dispatch and shares it with sections', async t => {
  const f = await fixture(t); const order: string[] = [];
  const environment = loadWorkflowEnvironment({ PATH: '/custom/raw-path', SHARED_VAR: 'shared' }, join(f.directory, 'no-env'));
  environment.codex.codexPathOverride = process.execPath;
  environment.codex.env = { CODEX_ONLY: 'codex' };
  const shared = { path: join(f.directory, 'agents', 'runtime', 'catalog.json'), signature: 'fixture' };
  let catalogEnv: Record<string, string> | undefined;
  await runTask({ ...f.options, standard: false, from: 'part-layering', to: 'clothing-part-layering', image: 'reference.png' }, {
    environment, preflight,
    preflightAgents: async () => { order.push('preflight'); },
    prepareCatalog: async (_executable, options) => { order.push('catalog'); catalogEnv = options.env; return shared; },
    execute: async (id, _run, context) => { order.push(id); assert.deepEqual(context.catalog, shared); context.prepared?.(); return { summary: 'done' }; },
  });
  assert.deepEqual(order.slice(0, 2), ['preflight', 'catalog']);
  assert.equal(order.filter(value => value === 'catalog').length, 1);
  assert.equal(catalogEnv?.PATH, '/custom/raw-path');
  assert.equal(catalogEnv?.SHARED_VAR, 'shared');
  assert.equal(catalogEnv?.CODEX_ONLY, 'codex');
  assert.ok(order.includes('part-layering')); assert.ok(order.includes('clothing-part-layering'));
});


test('agent 进度只写入日志，不改写状态记录', async t => {
  const f = await fixture(t);
  let saves = 0, during = 0;
  await runTask({ ...f.options, standard: false, from: 'part-layering', to: 'part-layering' }, {
    save: async (directory, run) => { saves++; await saveRun(directory, run); },
    execute: async (_id, _run, context) => {
      const before = saves;
      context.progress('[hair] 第一条消息');
      context.progress('[hair] 写入草稿成功');
      during = saves - before;
      return { summary: '完成' };
    },
  });
  assert.equal(during, 0);
  const log = await readFile(join(f.directory, 'workflow.log'), 'utf8');
  assert.equal(log.match(/\[hair\] 写入草稿成功/g)?.length, 1);
  assert.equal((await readRun(f.directory))?.status, 'completed');
  assert.equal((await taskStatus(f.options)).log, join(f.directory, 'workflow.log'));
  assert.equal((await readdir(f.directory)).includes('service.log'), false);
});

test('状态原子替换对短暂占用重试，永久失败保留旧状态并清理暂存', async t => {
  const f = await fixture(t), run = await configureRun({ ...f.options, standard: false }, f.directory);
  let attempts = 0;
  await saveRun(f.directory, run, async (source, destination) => {
    if (++attempts < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    await rename(source, destination);
  });
  assert.equal(attempts, 3);
  const before = await readFile(join(f.directory, 'run.json'), 'utf8');
  await assert.rejects(saveRun(f.directory, { ...run, status: 'completed' }, async () => {
    throw Object.assign(new Error('disk failure'), { code: 'EIO' });
  }), Error);
  assert.equal(await readFile(join(f.directory, 'run.json'), 'utf8'), before);
  assert.equal((await readdir(f.directory)).some(name => name.endsWith('.tmp')), false);
});

test('真实后台启动失败只写主日志，不另建 service.log', async t => {
  const f = await fixture(t);
  // A missing Krita path fails the light check on every platform.
  await assert.rejects(startBackground({ ...f.options, krita: join(f.directory, 'missing-krita'), from: 'raster-layering', to: 'raster-layering' }), Error);
  assert.match(await readFile(join(f.directory, 'workflow.log'), 'utf8'), /Krita|krita/);
  assert.equal((await readdir(f.directory)).includes('service.log'), false);
});

test('总控保留输入与配置，按依赖推进；后续仅用 name 和 dir 恢复', async t => {
  const f = await fixture(t), first: SectionId[] = [], second: SectionId[] = [];
  await runTask({ ...f.options, image: 'reference.png', jobs: 2, size: '3K', standard: true }, { preflight, upscaleEnvironment, execute: async (id, run) => {
    first.push(id);
    const disk = (await readRun(f.directory))!;
    assert.ok(disk.activeSections?.includes(id));
    assert.equal(disk.status, 'running');
    assert.equal(run.jobs, 2);
    assert.equal(run.size, '3K'); assert.equal(disk.size, '3K');
    assert.equal(run.standard, true); assert.equal(disk.standard, true);
    return { summary: id, output: join(f.directory, id, 'output') };
  } });
  assert.deepEqual([...first].sort(), selectedSections('part-layering', 'shadow').sort());
  for (const [before, after] of [['part-layering', 'raster-layering'], ['part-layering', 'clothing-part-layering'],
    ['clothing-part-layering', 'clothing-raster-layering'], ['raster-layering', 'character-assembly'],
    ['clothing-raster-layering', 'character-assembly'], ['character-assembly', 'shadow']] as const) assert.ok(first.indexOf(before) < first.indexOf(after), before + ' → ' + after);
  // The delivery is the furthest section's, whichever lane finished last.
  assert.equal((await readRun(f.directory))!.output, 'shadow/output');
  assert.deepEqual(await readFile(join(f.directory, 'input/original.png')), originalImage);
  await rm(join(f.directory, 'reference.png'));
  await runTask({ name: 'case', dir: f.options.dir }, { preflight, upscaleEnvironment, execute: async (id, run) => {
    second.push(id); assert.equal(run.jobs, 2); assert.equal(run.krita, process.execPath);
    assert.equal(run.size, '3K');
    assert.equal(run.standard, true);
    return { summary: '管线自身检查并跳过', output: 'retained' };
  } });
  // This fake executor recorded status but wrote no formal deliveries.
  assert.deepEqual([...second].sort(), selectedSections('part-layering', 'shadow').sort());
  const status = await taskStatus(f.options);
  assert.equal(status.status, 'completed'); assert.equal(status.runnerAlive, false); assert.equal(status.lockHeld, false);
  assert.equal(status.output, 'retained');
  assert.equal(status.size, '3K');
});

test('总调度创建或续跑缺少 size 的旧任务时写入默认 1K', async t => {
  const f = await fixture(t);
  const options = { ...f.options, image: 'reference.png', standard: false, to: 'part-layering' as const };
  const dependencies = { preflight, execute: async () => ({ summary: 'fixture' }) };
  const first = await runTask(options, dependencies);
  assert.equal((await readRun(f.directory))!.size, '1K');
  delete first.size;
  await saveRun(f.directory, first);
  await runTask({ name: f.options.name, dir: f.options.dir }, dependencies);
  assert.equal((await readRun(f.directory))!.size, '1K');
});

test('高分辨率先准备 Upscayl，准备进度按本次启动记录，1K 直接执行', async t => {
  const f = await fixture(t), calls: string[] = [];
  const dependencies: NonNullable<Parameters<typeof runTask>[1]> = {
    preflight, upscaleEnvironment,
    preparing: () => { calls.push('preparing'); },
    async prepareUpscale(options) {
      options?.preparing?.();
      options?.report?.({ tool: 'upscayl', state: 'running', message: '下载 Upscayl', bytes: { received: 10, total: 20 } });
      options?.report?.({ tool: 'upscayl', state: 'completed', message: 'Upscayl 已准备' });
      return 'fixture';
    },
    async execute() { calls.push('execute'); return { summary: 'fixture' }; },
  };
  const options = { ...f.options, from: 'raster-layering' as const, to: 'raster-layering' as const };
  const large = await runTask({ ...options, size: '4K' }, dependencies);
  assert.deepEqual(calls, ['preparing', 'execute']);
  const log = await readTaskLog(f.directory, undefined, large.runner!.id);
  assert.deepEqual(log.preparations, [{ tool: 'upscayl', state: 'completed', message: 'Upscayl 已准备' }]);

  calls.length = 0;
  const small = await runTask({ ...options, size: '1K' }, dependencies);
  assert.deepEqual(calls, ['execute']);
  assert.deepEqual((await readTaskLog(f.directory, undefined, small.runner!.id)).preparations, []);

  calls.length = 0;
  const withPython = await runTask({ ...options, size: '1K' }, {
    ...dependencies,
    async preparePython(opts) {
      opts?.preparing?.();
      opts?.report?.({ tool: 'python', state: 'running', message: '下载 Python 3.12', bytes: { received: 10, total: 20 } });
      opts?.report?.({ tool: 'python', state: 'completed', message: 'Python 3.12 已准备' });
      return 'fixture-python';
    },
  });
  assert.deepEqual(calls, ['preparing', 'execute']);
  assert.deepEqual((await readTaskLog(f.directory, undefined, withPython.runner!.id)).preparations, [
    { tool: 'python', state: 'completed', message: 'Python 3.12 已准备' },
  ]);
});

test('超分不可用时总调度保存 1K 并继续执行，不下载安装包', async t => {
  const f = await fixture(t);
  const options = { ...f.options, from: 'raster-layering' as const, to: 'raster-layering' as const, size: '4K' as const };
  const result = await runTask(options, {
    preflight, upscaleEnvironment: async () => ({ supported: false, reason: 'GPU fixture' }),
    async prepareUpscale() { assert.fail('降级后不得下载'); },
    async execute(_id, run) { assert.equal(run.size, '1K'); return { summary: 'fixture' }; },
  });
  assert.equal(result.status, 'completed');
  assert.equal((await readRun(f.directory))!.size, '1K');
  assert.match((await readTaskLog(f.directory)).text, /4K.*1K.*GPU fixture/);
});

test('一条线异常只阻断汇合后的管线，另一条线做完；展示模型原因，续跑沿用原始配置', async t => {
  const f = await fixture(t), calls: SectionId[] = [];
  await assert.rejects(runTask({ ...f.options, image: 'reference.png', standard: false }, { preflight, execute: async id => {
    calls.push(id);
    if (id === 'raster-layering') throw new Error('thread=draw-1\n模型最后消息：没有 image_generation 工具');
    return { summary: 'complete' };
  } }), Error);
  assert.deepEqual([...calls].sort(), ['clothing-part-layering', 'clothing-raster-layering', 'part-layering', 'raster-layering']);
  const run = (await readRun(f.directory))!;
  assert.equal(run.status, 'failed'); assert.deepEqual(run.activeSections, ['raster-layering']);
  assert.equal(run.sections['raster-layering']!.status, 'failed');
  assert.match(run.error!, /thread=draw-1/);
  assert.equal(run.sections['clothing-raster-layering']!.status, 'completed');
  assert.equal(run.sections['character-assembly']!.status, 'pending');
  await readFile(join(f.directory, 'workflow.log'), 'utf8');
  await runTask({ name: 'case', dir: f.options.dir }, { preflight, execute: async () => ({ summary: 'resumed' }) });
  assert.equal((await readRun(f.directory))!.status, 'completed');
});

test('人物准备完成即并发启动衣服线，两条线共用 agent 名额，在组装处汇合', async t => {
  const f = await fixture(t), order: string[] = [];
  let clothingStarted!: () => void;
  const clothing = new Promise<void>(resolve => { clothingStarted = resolve; }), checked = Promise.withResolvers<void>();
  await runTask({ ...f.options, image: 'reference.png', standard: false, jobs: 3 }, { preflight, execute: async (id, run, context) => {
    order.push('start ' + id);
    assert.equal(context.slots?.limit, 3);
    if (id === 'part-layering') {
      // Still layering the character when the clothing lane starts.
      context.prepared?.(); context.prepared?.();
      await clothing;
      const disk = (await readRun(f.directory))!;
      assert.deepEqual(disk.activeSections, ['part-layering', 'clothing-part-layering']);
      checked.resolve();
    }
    // The clothing lane runs until the character lane has seen both on disk.
    if (id === 'clothing-part-layering') { clothingStarted(); await checked.promise; }
    order.push('end ' + id);
    return { summary: id };
  } });
  assert.ok(order.indexOf('start clothing-part-layering') < order.indexOf('end part-layering'));
  assert.equal(order.filter(item => item === 'start clothing-part-layering').length, 1);
  assert.ok(order.indexOf('start raster-layering') > order.indexOf('end part-layering'));
  assert.ok(order.indexOf('start character-assembly') > Math.max(order.indexOf('end raster-layering'), order.indexOf('end clothing-raster-layering')));
  assert.match(await readFile(join(f.directory, 'workflow.log'), 'utf8'), /part-layering[\s\S]*character-assembly/);
});

test('Git 准备失败发生在制作开始前，保留可读原因', async t => {
  const f = await fixture(t);
  let dispatched = 0;
  await assert.rejects(runTask({ ...f.options, image: 'reference.png', standard: false }, {
    preflight,
    prepareHistory: async () => { throw new Error('Git 校验失败'); },
    execute: async () => { dispatched++; return { summary: 'unexpected' }; },
  }), /Git 校验失败/);
  assert.equal(dispatched, 0);
  assert.equal((await readRun(f.directory))!.status, 'failed');
});

test('系统工具阻断停止新派发，保存来源与原因，其他在途任务标记中断', async t => {
  const f = await fixture(t), calls: SectionId[] = [];
  let started = 0;
  await assert.rejects(runTask({ ...f.options, image: 'reference.png', standard: false }, { preflight, execute: async (id, _run, context) => {
    calls.push(id);
    if (id === 'part-layering') return { summary: id };
    if (++started === 2) context.blocked?.(new AgentBlocked('图层粘连', ['base-character.kra']));
    await new Promise((_resolve, reject) => {
      if (context.signal.aborted) reject(context.signal.reason);
      else context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
    });
    return { summary: id };
  } }), AgentBlocked);
  const run = (await readRun(f.directory))!;
  assert.equal(run.status, 'blocked');
  assert.match(run.error!, /图层粘连/);
  assert.match(run.error!, /base-character.kra/);
  assert.equal(calls.length, 3);
  assert.equal(run.sections[calls[2]]!.status, 'blocked');
  assert.equal(run.sections[calls[1]]!.status, 'interrupted');
  assert.match(await readFile(join(f.directory, 'workflow.log'), 'utf8'), /图层粘连/);
});

test('停止时两条并发管线一起中断，记录各自状态，汇合处不再启动', async t => {
  const f = await fixture(t), controller = new AbortController(), calls: SectionId[] = [];
  let started = 0;
  await assert.rejects(runTask({ ...f.options, image: 'reference.png', standard: false }, { preflight, signal: controller.signal, execute: async (id, _run, context) => {
    calls.push(id);
    if (id === 'part-layering') return { summary: id };
    if (++started === 2) controller.abort(new Error('stop test'));
    await new Promise((_resolve, reject) => {
      if (context.signal.aborted) reject(context.signal.reason);
      else context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
    });
    return { summary: id };
  } }), Error);
  assert.deepEqual([...calls].sort(), ['clothing-part-layering', 'part-layering', 'raster-layering']);
  const run = (await readRun(f.directory))!;
  assert.equal(run.status, 'interrupted');
  assert.deepEqual(run.activeSections, ['raster-layering', 'clothing-part-layering']);
  assert.equal(run.sections['clothing-raster-layering']!.status, 'pending');
  assert.equal(run.runner!.childPids, undefined);
});

test('手动上游可从组装开始，不伪造此前进度；更换原图不会覆盖已有输入', async t => {
  const f = await fixture(t), calls: SectionId[] = [];
  await runTask({ ...f.options, from: 'character-assembly' }, { preflight, execute: async id => {
    calls.push(id); return { summary: 'assembled' };
  } });
  assert.deepEqual(calls, ['character-assembly', 'shadow']);
  assert.deepEqual(Object.keys((await readRun(f.directory))!.sections), ['character-assembly', 'shadow']);
  await runTask({ ...f.options, image: 'reference.png' }, { preflight, execute: async () => ({ summary: 'ok' }) });
  await writeFile(join(f.directory, 'different.png'), await png('#00f'));
  await assert.rejects(runTask({ ...f.options, image: 'different.png' }), Error);
  assert.deepEqual(await readFile(join(f.directory, 'input/original.png')), originalImage);
});

test('Krita 不可用时拒绝启动且不改动任务记录；用 --krita 重新指定后继续', async t => {
  const f = await fixture(t);
  const refuse = { execute: async () => assert.fail('preflight must stop production') };
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, image: 'reference.png', standard: false }, refuse), Error);
  await assert.rejects(readFile(join(f.directory, 'run.json')), { code: 'ENOENT' });
  assert.match(await readFile(join(f.directory, 'workflow.log'), 'utf8'), /--krita/);
  await runTask({ ...f.options, image: 'reference.png', standard: false, to: 'part-layering' }, { ...refuse, execute: async () => ({ summary: 'ok' }) });
  const before = await readFile(join(f.directory, 'run.json'), 'utf8');
  const broken = async () => { throw new Error('Krita无法启动'); };
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, to: 'shadow' }, { ...refuse, preflight: broken }),
    error => /记录的 Krita 不可用：/.test(String(error)) && /Krita无法启动/.test(String(error)) && /--krita/.test(String(error)));
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, to: 'shadow', krita: 'other-krita' }, { ...refuse, preflight: broken }), Error);
  assert.equal(await readFile(join(f.directory, 'run.json'), 'utf8'), before, '拒绝启动不能记录失败状态或错误路径');
  await runTask({ name: 'case', dir: f.options.dir, to: 'shadow' }, { preflight, execute: async () => ({ summary: 'ok' }) });
  assert.equal((await readRun(f.directory))!.krita, process.execPath);
});

test('Linux 无桌面且缺 Xvfb：不当成 Krita 路径问题，任务记为失败，workflow.log 首行给安装和继续提示；装好后继续即运行', { skip: process.platform !== 'linux' }, async t => {
  const f = await fixture(t);
  await runTask({ ...f.options, image: 'reference.png', standard: false, to: 'part-layering' }, { preflight, execute: async () => ({ summary: 'ok' }) });
  const headless = (path: string) => checkKrita(path, { PATH: '' });
  // The workbench and CLI pre-start check let it through, so the run records it.
  assert.equal(await preflightKrita({ name: 'case', dir: f.options.dir, to: 'shadow' }, headless), undefined);
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, to: 'shadow' }, { preflight: headless, execute: async () => assert.fail('缺依赖时不能开始生产') }),
    error => error instanceof MissingDependencyError);
  const failed = (await readRun(f.directory))!;
  assert.equal(failed.status, 'failed'); assert.equal(failed.krita, process.execPath);
  assert.ok(failed.error?.includes('Xvfb'));
  const log = await readFile(join(f.directory, 'workflow.log'), 'utf8');
  assert.ok(log.includes('Xvfb'));
  await runTask({ name: 'case', dir: f.options.dir, to: 'shadow' }, { preflight: path => checkKrita(path, { PATH: '', DISPLAY: ':1' }), execute: async () => ({ summary: 'ok' }) });
  assert.equal((await readRun(f.directory))!.status, 'completed');
});

test('同名任务锁阻止重复启动，取消保留状态并释放锁', async t => {
  const f = await fixture(t);
  const release = await acquireTaskLock(f.directory);
  await assert.rejects(runTask({ ...f.options, standard: false }), Error);
  await release();
  const controller = new AbortController();
  await assert.rejects(runTask({ ...f.options, standard: false }, { preflight, signal: controller.signal, execute: async () => {
    controller.abort(new Error('cancelled')); controller.signal.throwIfAborted();
    return { summary: 'unreachable' };
  } }), Error);
  assert.equal((await taskStatus(f.options)).status, 'interrupted');
  const unlock = await acquireTaskLock(f.directory); await unlock();
});

test('--knowledge 记入 run.json，续跑省略沿用；版本或文件不合规时记录拒绝原因并保留任务记录', async t => {
  const f = await fixture(t);
  t.after(() => selectKnowledge(defaultKnowledgeDirectory));
  const knowledge = join(f.options.dir, 'knowledge');
  await cp(defaultKnowledgeDirectory, knowledge, { recursive: true });
  const callerKnowledge = knowledgeDirectory();
  const done = { preflight, execute: async () => { assert.equal(knowledgeDirectory(), knowledge); return { summary: 'ok' }; } };
  await runTask({ ...f.options, image: 'reference.png', standard: false, to: 'part-layering', knowledge }, done);
  assert.equal((await readRun(f.directory))!.knowledge, knowledge);
  assert.equal(knowledgeDirectory(), callerKnowledge);
  const before = await readFile(join(f.directory, 'run.json'), 'utf8');
  const versionFile = join(knowledge, 'version.json'), version = await readFile(versionFile);
  await writeFile(versionFile, JSON.stringify({ version: 0 }));
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, to: 'part-layering' }, done), Error);
  await readFile(join(f.directory, 'workflow.log'), 'utf8');
  await rm(versionFile);
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, to: 'part-layering' }, done), Error);
  assert.equal(await readFile(join(f.directory, 'run.json'), 'utf8'), before);
  await writeFile(versionFile, version);
  await rm(join(knowledge, 'shared/prompts/runtime/interrupted-task.md'));
  await assert.rejects(runTask({ name: 'case', dir: f.options.dir, to: 'part-layering' }, done), Error);
  assert.equal(await readFile(join(f.directory, 'run.json'), 'utf8'), before, '拒绝启动不能改动任务记录');
  assert.match(await readFile(join(f.directory, 'workflow.log'), 'utf8'), /interrupted-task\.md/);
});

test('CLI 区分只读查询、后台启动和恢复，拒绝冲突参数', () => {
  assert.equal(parseArguments(['--name', 'case', '--status', '--json']).mode, 'status');
  assert.equal(parseArguments(['--name', 'case', '--background']).mode, 'background');
  for (const args of [ ['--name', 'case', '--dir', 'relative'], ['--name', 'case', '--json'],
    ['--name', 'case', '--status', '--background'], ['--name', 'case', '--status', '--image', 'x'],
    ['--name', 'case', '--jobs', '0'],
    ['--name', 'case', '--size', '1024'], ['--name', 'case', '--status', '--size', '1K'],
    ['--name', 'case', '--standard', '--no-standard'], ['--name', 'case', '--status', '--standard'],
    ['--name', 'case', '--status', '--no-standard'] ]) {
    assert.throws(() => parseArguments(args));
  }
});

test('CLI 与网页操作对应：继续、恢复、重试、停止，可指定单个步骤', () => {
  const parse = (...args: string[]) => parseArguments(['--name', 'case', ...args]) as any;
  assert.deepEqual(parse('--retry').action, { action: 'retry', section: undefined, step: '' });
  assert.equal(parse('--retry').mode, 'run');
  assert.deepEqual([parse('--resume', '--background').mode, parse('--resume', '--background').action.action], ['background', 'resume']);
  assert.equal(parse('--continue', '--krita', '/opt/krita').options.krita, '/opt/krita');
  assert.equal(parse('--resume', '--knowledge', '/opt/knowledge').options.knowledge, '/opt/knowledge');
  assert.deepEqual(parse('--retry', '--section', 'part-layering', '--step', 'step09_outline/head').action,
    { action: 'retry', section: 'part-layering', step: 'step09_outline/head' });
  assert.deepEqual(parse('--continue', '--section', 'shadow').action, { action: 'continue', section: 'shadow', step: '' });
  assert.equal(parse('--stop').mode, 'stop');
  assert.equal(parse().action, undefined);
  for (const args of [['--resume', '--retry'], ['--section', 'shadow'], ['--retry', '--step', 'step01'],
    ['--retry', '--section', 'shadow'], ['--retry', '--section', 'unknown', '--step', 'step01'],
    ['--retry', '--clothing', 'off'], ['--continue', '--clothing', 'auto'], ['--stop', '--krita', 'x'], ['--stop', '--knowledge', 'x'], ['--status', '--knowledge', 'x'], ['--stop', '--background'], ['--stop', '--retry'], ['--status', '--retry']]) {
    assert.throws(() => parse(...args), Error, args.join(' '));
  }
});

test('CLI 恢复与重试先检查 Krita，不可用则拒绝且不改动步骤', async t => {
  const f = await fixture(t), dir = f.options.dir!;
  const session = join(f.directory, 'part-layering/agents/sessions/draw.json');
  await mkdir(join(f.directory, 'part-layering/step09_outline/head'), { recursive: true });
  await writeFile(join(f.directory, 'part-layering/step09_outline/head/.running'), JSON.stringify({ inputs: {} }));
  await mkdir(join(session, '..'), { recursive: true }); await writeFile(session, JSON.stringify({ threadId: 'thread-1' }));
  for (const action of ['--resume', '--retry']) {
    await assert.rejects(main(['--name', 'case', '--dir', dir, action]), Error);
    await assert.rejects(main(['--name', 'case', '--dir', dir, action, '--krita', join(f.directory, 'missing-krita')]), Error);
  }
  assert.equal(JSON.parse(await readFile(session, 'utf8')).threadId, 'thread-1');
  assert.equal(await readFile(join(f.directory, 'part-layering/step09_outline/head/.running'), 'utf8'), JSON.stringify({ inputs: {} }));
  await assert.rejects(main(['--name', 'case', '--dir', dir, '--stop']), Error);
});

test('首次显式选择姿态，总控续跑沿用自己的记录', async t => {
  for (const [flags, expected] of [[[], undefined], [['--standard'], true], [['--no-standard'], false]] as const) {
    const parsed = parseArguments(['--name', 'case', ...flags]);
    assert.notEqual(parsed.mode, 'help');
    if (parsed.mode !== 'help') assert.equal(parsed.options.standard, expected);
  }
  const f = await fixture(t);
  await assert.rejects(configureRun(f.options, f.directory), /--standard.*--no-standard/);
  const options = join(f.directory, 'part-layering/step02_options');
  await mkdir(options, { recursive: true });
  await writeFile(join(options, 'options.json'), JSON.stringify({ standard: true }));
  await assert.rejects(configureRun(f.options, f.directory), /--standard.*--no-standard/);
  const originalPose = await configureRun({ ...f.options, standard: false }, f.directory);
  await saveRun(f.directory, originalPose);
  assert.equal((await configureRun(f.options, f.directory)).standard, false);
  const originalPoseLive = await configureRun({ ...f.options, live: true }, f.directory);
  assert.equal(originalPoseLive.standard, false);
  assert.equal(originalPoseLive.live, true);
  assert.equal(originalPoseLive.to, 'default-motion');
  await assert.rejects(configureRun({ ...f.options, live: true, standard: true }, f.directory), /新建任务/);
  assert.equal((await configureRun({ ...f.options, from: 'nine-axis', to: 'nine-axis' }, f.directory)).to, 'nine-axis');
  await saveRun(f.directory, { ...originalPose, to: 'nine-axis', live: true });
  const inherited = await configureRun(f.options, f.directory, { execution: true });
  assert.equal(inherited.live, true);
  assert.equal(inherited.to, 'nine-axis');
  assert.equal((await configureRun({ ...f.options, live: false }, f.directory, { execution: true })).to, 'shadow');
  await assert.rejects(configureRun({ ...f.options, from: 'character-assembly', standard: true }, f.directory), Error);
  await assert.rejects(configureRun({ ...f.options, from: 'character-assembly', standard: false }, f.directory), Error);
});


test('绘画中断后总控不重进已完成 part 管线，沿用新增结构', async t => {
  for (const [part, raster] of [['part-layering', 'raster-layering'], ['clothing-part-layering', 'clothing-raster-layering']] as const) {
    const f = await fixture(t);
    const options = { ...f.options, from: part, to: raster, ...(part === 'part-layering' ? { standard: false } : {}) };
    const file = join(f.directory, part === 'part-layering' ? 'groups.json' : 'clothing-groups.json');
    await assert.rejects(runTask(options, { preflight, execute: async (id, run) => {
      if (id === part) { await finishStep(f.directory, part, partSteps.occlusion, run); await writeFile(file, 'original'); return { summary: 'complete' }; }
      await writeFile(file, 'drawing corrected structure');
      throw new Error('drawing interrupted');
    } }), Error);
    const calls: string[] = [];
    await runTask(options, { preflight, execute: async id => {
      calls.push(id);
      assert.equal(await readFile(file, 'utf8'), 'drawing corrected structure');
      return { summary: 'complete' };
    } });
    assert.deepEqual(calls, [raster]);
  }
});

test('关闭衣服拆分时调度只执行人物线及合流后的阶段', async t => {
  const f = await fixture(t), executed: SectionId[] = [];
  const run = await runTask({ ...f.options, standard: false, clothingMode: 'off' }, { preflight, execute: async id => {
    executed.push(id);
    return { summary: id };
  } });
  assert.deepEqual(executed, ['part-layering', 'raster-layering', 'character-assembly', 'shadow']);
  assert.equal((await readRun(f.directory))?.clothingMode, 'off');
  assert.equal(run.sections['clothing-part-layering'], undefined);
  assert.equal(run.sections['clothing-raster-layering'], undefined);
  await assert.rejects(configureRun({ ...f.options, clothingMode: 'auto' }, f.directory), /锁定衣服拆分/);
  assert.equal((await readRun(f.directory))?.clothingMode, 'off');
  assert.throws(() => selectedSections('clothing-part-layering', 'shadow', false, 'off'), /执行范围/);
});

test('素体未换装时跳过衣服拆分与衣服绘制，记为已完成后继续组装和阴影', async t => {
  const f = await fixture(t), executed: SectionId[] = [];
  const execute: SectionExecution = async (id, run) => {
    executed.push(id);
    if (id === 'part-layering') {
      run.executions = await markBaseStep(f.directory, false);
      await finishStep(f.directory, id, partSteps.occlusion, run);
      await writeFile(join(f.directory, 'groups.json'), 'fixture');
    }
    return { summary: id };
  };
  const run = await runTask({ ...f.options, image: 'reference.png', standard: false }, { preflight, execute });
  assert.deepEqual(executed, ['part-layering', 'raster-layering', 'character-assembly', 'shadow']);
  for (const id of ['clothing-part-layering', 'clothing-raster-layering'] as const) {
    assert.equal(run.sections[id]?.status, 'completed'); assert.equal(run.sections[id]?.skipped, true);
  }
  assert.equal(run.status, 'completed');
  // A rerun of the base step that dresses the subject runs the clothing lane again.
  executed.length = 0;
  await markBaseStep(f.directory, true);
  const dressed = await runTask({ name: 'case', dir: f.options.dir }, { preflight, execute: async id => { executed.push(id); return { summary: id }; } });
  // part-layering stays as drawn: its raster stage has started.
  assert.deepEqual(executed, selectedSections('raster-layering', 'shadow'));
  assert.equal(dressed.sections['clothing-part-layering']?.skipped, undefined);
});

test('总入口显式九轴路线独立执行，默认路线仍止于 shadow，恢复沿用三名共享 agent', async t => {
  assert.equal(sectionIds.at(-1), 'default-motion');
  assert.deepEqual(selectedSections('nine-axis', 'nine-axis'), ['nine-axis']);
  assert.equal(selectedSections('part-layering', 'shadow').includes('nine-axis'), false);
  const parsed = parseArguments(['--name', 'case', '--from', 'nine-axis', '--to', 'nine-axis']);
  assert.notEqual(parsed.mode, 'help');
  if (parsed.mode !== 'help') assert.equal(parsed.options.from, 'nine-axis');
  const f = await fixture(t), calls: SectionId[] = [];
  const execute: NonNullable<Parameters<typeof runTask>[1]>['execute'] = async (id, run, context) => {
    calls.push(id);
    assert.equal(run.jobs, 3);
    assert.equal(context.slots?.limit, 3);
    return { summary: 'nine-axis complete', output: 'nine-axis/step08_jaw-line/deformers.json' };
  };
  await runTask({ ...f.options, from: 'nine-axis', to: 'nine-axis' }, { preflight, execute });
  assert.deepEqual(calls, ['nine-axis']);
  const saved = (await readRun(f.directory))!;
  assert.deepEqual(Object.keys(saved.sections), ['nine-axis']);
  assert.equal(saved.output, 'nine-axis/step08_jaw-line/deformers.json');
  calls.length = 0;
  await runTask({ name: 'case', dir: f.options.dir }, { preflight, execute });
  assert.deepEqual(calls, ['nine-axis']);
});

test('任务状态从各自执行记录定位人物、衣服和准备会话', async t => {
  const f = await fixture(t);
  const manager = await managedTask(f.directory);
  for (const section of ['part-layering', 'clothing-part-layering'] as const) {
    const prep = section === 'part-layering' ? partSteps.base : 'step01_preparation';
    await manager.agent(section + '/' + prep, section + '-prep', []);
    await manager.agent(section + '/' + partSteps.outline + '/depth02', section + '-draw', [], false, 'draw', ['torso/collar']);
    const status = (await taskStatus(f.options))?.sections.find(item => item.id === section);
    assert.equal(status?.threadId, section + '-draw');
    assert.equal(status?.steps.find(item => item.name === prep)?.threadId, section + '-prep');
  }
});

test('总入口状态使用 Step 03 模型会话，轮次不生成子步骤', async t => {
  const f = await fixture(t);
  const manager = await managedTask(f.directory);
  manager.state.from = manager.state.to = 'nine-axis';
  await manager.seed('nine-axis', [], 'step01_video');
  await manager.seed('nine-axis', [], 'step02_frames');
  await manager.agent('nine-axis/step03_angles', 'model-thread', ['parameters.json'], false, 'left');
  const status = await taskStatus(f.options), nine = status.sections[0];
  assert.equal(nine.threadId, 'model-thread');
  assert.deepEqual(nine.steps.map(step => [step.name, step.status, step.threadId]), [
    ['step01_video', 'completed', undefined], ['step02_frames', 'completed', undefined],
    ['step03_angles', 'running', 'model-thread'],
  ]);
});

test('自动九轴默认关闭，支持直接开启与关闭，显式范围优先', async t => {
  const f = await fixture(t), called: SectionId[] = [];
  const execute = async (id: SectionId) => { called.push(id); return { summary: id }; };
  const baseline = await runTask({ ...f.options, standard: false }, { preflight, execute });
  assert.equal(baseline.to, 'shadow'); assert.equal(baseline.live, false);
  assert.ok(!called.includes('nine-axis'));
  called.length = 0;
  const active = await runTask({ ...f.options, live: true }, { preflight, execute: async (id, run) => {
    if (id === 'nine-axis') assert.equal(run.sections.shadow?.status, 'completed');
    return execute(id);
  } });
  assert.equal(active.to, 'default-motion'); assert.equal(active.live, true);
  assert.deepEqual(called.slice(-4), ['nine-axis', 'body-nine-axis', 'facial-rig', 'default-motion']);
  assert.ok(completeRun(active));
  const partial = structuredClone(active);
  delete partial.sections['facial-rig'];
  assert.equal(completeRun(partial), false);
  const narrow = await configureRun({ ...f.options, to: 'part-layering' }, f.directory);
  assert.equal(narrow.to, 'part-layering'); assert.equal(narrow.live, true);
  called.length = 0;
  const closed = await runTask({ ...f.options, live: false }, { preflight, execute });
  assert.equal(closed.to, 'shadow'); assert.equal(closed.live, false);
  assert.ok(!called.includes('nine-axis'));
  assert.equal(closed.sections['nine-axis']?.status, 'completed');
  await saveRun(f.directory, await configureRun({ ...f.options, from: 'nine-axis', to: 'nine-axis' }, f.directory));
  const whole = await configureRun({ ...f.options, from: 'part-layering', live: false }, f.directory);
  assert.equal(whole.to, 'shadow', 'switching a nine-axis-only task to the default whole route keeps live off');
});

test('--live 阴影失败时不提前启动九轴，续跑时沿用原设置', async t => {
  const f = await fixture(t), called: SectionId[] = [];
  await assert.rejects(runTask({ ...f.options, standard: true, live: true }, { preflight, execute: async id => {
    called.push(id);
    if (id === 'shadow') throw Error('shadow failed');
    return { summary: id };
  } }), /shadow failed/);
  assert.ok(!called.includes('nine-axis'));
  assert.equal((await readRun(f.directory))?.live, true);
  const resumed = await runTask(f.options, { preflight, execute: async id => ({ summary: id }) });
  assert.equal(resumed.sections['default-motion']?.status, 'completed');
});

test('模型阶段按顺序等待交付，法线和深度不阻塞模型制作', async t => {
  const f = await fixture(t), calls: SectionId[] = [];
  const maps = Promise.withResolvers<void>();
  const run = await runTask({ ...f.options, standard: true, live: true, normalDepth: true }, {
    preflight, execute: async (id, run) => {
      if (id === 'normal-depth') await maps.promise;
      if (id === 'default-motion') maps.resolve();
      const chain: SectionId[] = ['shadow', 'nine-axis', 'body-nine-axis', 'facial-rig', 'default-motion'];
      const index = chain.indexOf(id);
      if (index > 0) assert.equal(run.sections[chain[index - 1]]?.status, 'completed');
      calls.push(id);
      return { summary: id, output: id === 'default-motion' ? 'motions.json' : undefined };
    },
  });
  assert.ok(calls.indexOf('normal-depth') > calls.indexOf('facial-rig'));
  assert.equal(run.output, 'motions.json');
  assert.ok(completeRun(run));
});

test('身体失败不会启动五官和动画，续跑复用已有头部并从身体继续', async t => {
  const f = await fixture(t), called: SectionId[] = [];
  const manager = await managedTask(f.directory, true);
  Object.assign(manager.state, { from: 'nine-axis', to: 'default-motion', live: true });
  const files = ['character.kra', 'parameters.json', 'deformers.json', 'physics.json', 'shadows.json'];
  for (const file of files) await writeFile(join(f.directory, file), file === 'parameters.json'
    ? JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] }) : '{}');
  await manager.seed('nine-axis', files, 'step08_jaw-line');
  const preparations: string[] = [];
  const runtime = {
    async prepareFFmpeg() { preparations.push('ffmpeg'); return process.execPath; },
    async prepareChromium() { preparations.push('chromium'); },
    ready() { preparations.push('ready'); },
  };
  const execute: SectionExecution = async id => { called.push(id); return { summary: id }; };
  await assert.rejects(runTask(f.options, { preflight, ...runtime, execute: async id => {
    called.push(id);
    throw Error('body failed');
  } }), /body failed/);
  assert.deepEqual(called, ['body-nine-axis']);
  called.length = 0;
  const retried = await runTask(f.options, { preflight, ...runtime, execute });
  assert.deepEqual(preparations, ['ffmpeg', 'chromium', 'ready', 'ffmpeg', 'chromium', 'ready']);
  assert.deepEqual(called, ['body-nine-axis', 'facial-rig', 'default-motion']);
  assert.equal(retried.sections['nine-axis']?.status, 'completed');
  assert.equal(retried.status, 'completed');
});

test('已有独立五官交付时，默认动画仍须等待身体，身体中断则停止', async t => {
  const f = await fixture(t), called: SectionId[] = [];
  const manager = await managedTask(f.directory, true);
  Object.assign(manager.state, { from: 'body-nine-axis', to: 'default-motion', live: true });
  for (const [file, content] of Object.entries({
    'deformers.json': {},
    'parameters.json': { version: 1, kind: 'parameters', parameters: [], bindings: [] },
    'expressions.json': { version: 1, kind: 'expressions', expressions: [{ id: 'smile', source: 'smile' }] },
  })) await writeFile(join(f.directory, file), JSON.stringify(content));
  await mkdir(join(f.directory, 'expressions'));
  await writeFile(join(f.directory, 'expressions/smile.exp3.json'), '{}');
  await manager.seed('facial-rig', ['deformers.json', 'parameters.json', 'expressions.json', 'expressions/smile.exp3.json'], 'step09_expressions');
  const interrupted = await runTask(f.options, { preflight, execute: async id => {
    called.push(id);
    return { summary: id, completed: false };
  } });
  assert.equal(interrupted.status, 'interrupted');
  assert.deepEqual(called, ['body-nine-axis']);
  assert.equal(interrupted.sections['facial-rig']?.status, 'completed');
  const resumed = await runTask(f.options, { preflight, execute: async (id, run) => {
    called.push(id);
    if (id === 'default-motion') assert.equal(run.sections['body-nine-axis']?.status, 'completed');
    return { summary: id };
  } });
  assert.equal(resumed.status, 'completed');
  assert.deepEqual(called.slice(1), ['body-nine-axis', 'default-motion']);
});

test('显式范围保留模型中间终点，模型预检只选择对应 section', async t => {
  const f = await fixture(t), called: SectionId[] = [];
  const run = await runTask({ ...f.options, standard: true, live: true, to: 'body-nine-axis' }, {
    preflight, execute: async id => { called.push(id); return { summary: id }; },
  });
  assert.deepEqual(called.slice(-2), ['nine-axis', 'body-nine-axis']);
  assert.equal(run.to, 'body-nine-axis');
  assert.equal((await configureRun(f.options, f.directory, { execution: true })).to, 'body-nine-axis');
  for (const section of ['body-nine-axis', 'facial-rig', 'default-motion'] as const) {
    const roles = sectionAgentSteps(section);
    assert.ok(roles.length && roles.every(role => role.startsWith(section.replaceAll('-', '_') + '_')));
  }
});

test('CLI accepts --live and --no-live for launch and recovery, rejecting conflicts and status/stop mutations', () => {
  const args = ['--name', 'case'];
  const on = parseArguments([...args, '--no-standard', '--live', '--background']);
  assert.equal(on.mode === 'background' && on.options.live, true);
  assert.equal(on.mode === 'background' && on.options.standard, false);
  const off = parseArguments([...args, '--no-live']);
  assert.equal(off.mode !== 'help' && off.options.live, false);
  const inherited = parseArguments([...args, '--continue']);
  assert.equal(inherited.mode !== 'help' && inherited.options.live, undefined);
  assert.throws(() => parseArguments([...args, '--live', '--no-live']), /不能同时使用/);
  for (const flag of ['--continue', '--resume', '--retry']) {
    const toggled = parseArguments([...args, flag, '--live']);
    assert.equal(toggled.mode !== 'help' && toggled.options.live, true);
    const turnedOff = parseArguments([...args, flag, '--no-live']);
    assert.equal(turnedOff.mode !== 'help' && turnedOff.options.live, false);
  }
  for (const flag of ['--status', '--stop']) {
    assert.throws(() => parseArguments([...args, flag, '--live']), Error);
    assert.throws(() => parseArguments([...args, flag, '--no-live']), Error);
  }
});

test('分层启动复用就绪的参考图，续跑素体时仍须预检对应模型', async t => {
  const { options, directory } = await fixture(t);
  const task = await managedTask(directory);
  await task.run(() => seedPreparedReferences(options.name, options.dir));
  const checked: string[][] = [];
  const start = () => runTask({ ...options, standard: false, from: 'part-layering', to: 'part-layering' }, {
    environment: loadWorkflowEnvironment({}, directory), preflight,
    preflightAgents: async (_environment, steps) => { checked.push([...steps]); },
    execute: async () => ({ summary: 'fixture' }),
  });
  const saved = (await readRun(directory))!;
  delete saved.executions!['part-layering/' + partSteps.subject];
  await saveRun(directory, saved);
  await start();
  assert.ok(checked[0].includes('part_outline'));
  assert.ok(!checked[0].some(step => ['part_subject_selection', 'part_standardize', 'part_simplify', 'part_base_subject'].includes(step)));
  const run = (await readRun(directory))!;
  delete run.executions!['part-layering/' + partSteps.ready];
  await writeExecution(directory, { ...await task.execution('part-layering/' + partSteps.base), state: 'interrupted' });
  await saveRun(directory, run);
  await start();
  assert.ok(checked[1].includes('part_base_subject'));
  assert.ok(!checked[1].includes('part_simplify'));
});

test('an incompatible native image route blocks workflow startup before downloads or dispatch', async t => {
  const f = await fixture(t);
  for (const [model, connection, expected] of [
    ['codex-native', { OPENAI_API_KEY: 'test-key' }, /codex-native/],
    ['agy-native', { part_draw_agent_model: 'gemini-4-argon-high', AGY_ADC_AUTH: 'true' }, /agy-native/],
    ['codex-native', { part_draw_agent_model: 'claude-sonnet-5-5-high' }, /codex-native/],
  ] as const) {
    const environment = loadWorkflowEnvironment({ ...connection, part_outline_image_model: model }, f.directory);
    await assert.rejects(runTask({ ...f.options, image: 'reference.png', standard: false, to: 'part-layering' }, {
      environment, preflight,
      preparePython: async () => assert.fail('no downloads'),
      execute: async () => assert.fail('no section work'),
    }), expected);
  }
});

test('a planned turn with no video API fails before dependency preparation and agent work', async t => {
  const f = await fixture(t);
  await assert.rejects(runTask({ ...f.options, from: 'nine-axis', to: 'nine-axis' }, {
    environment: loadWorkflowEnvironment({}, f.directory), preflight,
    preparePython: async () => assert.fail('no preparation'),
    preflightAgents: async () => assert.fail('no CLI calls'),
    execute: async () => assert.fail('no section work'),
  }), /video_base_url、video_api_key/);
  assert.match(await readFile(join(f.directory, 'workflow.log'), 'utf8'), /video_api_key/);
});

test('总调度为九轴准备 FFmpeg，静态阴影不准备，拒绝 --ffmpeg 参数', async t => {
  const f = await fixture(t), calls: string[] = [];
  const execute = async () => { calls.push('execute'); return { summary: 'fixture' }; };
  await runTask({ ...f.options, from: 'shadow', to: 'shadow' }, {
    preflight, execute,
    prepareFFmpeg: async () => { assert.fail('shadow must not prepare FFmpeg'); },
  });
  assert.deepEqual(calls, ['execute']);

  calls.length = 0;
  const run = await runTask({ ...f.options, from: 'nine-axis', to: 'nine-axis' }, {
    preflight, execute,
    preparing: () => { calls.push('preparing'); },
    async prepareFFmpeg(options) {
      options?.preparing?.();
      options?.report?.({ tool: 'ffmpeg', state: 'running', message: '下载 FFmpeg', bytes: { received: 10, total: 20 } });
      options?.report?.({ tool: 'ffmpeg', state: 'completed', message: 'FFmpeg 已准备' });
      return process.execPath;
    },
  });
  assert.deepEqual(calls, ['preparing', 'execute']);
  assert.deepEqual((await readTaskLog(f.directory, undefined, run.runner!.id)).preparations, [
    { tool: 'ffmpeg', state: 'completed', message: 'FFmpeg 已准备' },
  ]);

  assert.throws(() => parseArguments(['--name', 'case', '--ffmpeg', process.execPath]), Error);
});

test('a saved round with completed=false keeps the section and task unfinished without reporting a failure',async t=>{
  const f=await fixture(t);
  const result=await runTask({...f.options,standard:false,from:'part-layering',to:'part-layering'},{preflight,
    execute:async()=>({summary:'前发已保存，等待同一会话的侧发提示词',completed:false,output:'nine-axis/step04_hair/deformers.json'}),
  });
  assert.equal(result.status,'interrupted');assert.equal(result.sections['part-layering']?.status,'interrupted');
  assert.match(result.sections['part-layering']!.summary!,/前发已保存/);assert.equal(result.error,undefined);
  assert.equal((await readRun(f.directory))?.status,'interrupted');
  await readFile(join(f.directory,'workflow.log'),'utf8');
});


test('总调度从多个未交付末端续跑，直接使用已有组装交付', async t => {
  const f = await fixture(t);
  const task = await managedTask(f.directory);
  const deliver = async (section: SectionId, id: string) => {
    const directory = join(f.directory, section);
    const paths = await stepDeliveries(directory, section, id);
    await runSection({ directory, steps: [{ number: 1, id, outputs: paths.map(path => relative(f.directory, path)) }],
      async step() { return async () => {
        for (const path of paths) await writeFile(path, 'fixture');
      }; } });
  };
  await task.run(() => deliver('character-assembly', 'step01'));
  const calls: SectionId[] = [];
  const execute: SectionExecution = async (id, _run, { coordinator }) => {
    calls.push(id);
    if (id === 'shadow') await steps.run(coordinator!, () => deliver(id, shadowStep('mask')));
    return { summary: id };
  };
  const prepareHistory = async () => task.history;
  await runTask({ ...f.options, standard: false, normalDepth: true }, { preflight, prepareHistory, execute });
  assert.deepEqual(calls.sort(), ['normal-depth', 'shadow']);
  calls.length = 0;
  await runTask({ name: f.options.name, dir: f.options.dir }, { preflight, prepareHistory, execute });
  assert.deepEqual(calls, ['normal-depth']);
});

test('环境准备区分生成视频、静态步骤、动态预览和高分辨率参考，续跑复用实际交付的分支', async t => {
  const f = await fixture(t), task = await managedTask(f.directory);
  const needs = (id: SectionId, fromStep: string, toStep?: string) =>
    runtimeRequirements(f.directory, [{ id, selection: { fromStep, toStep } }], '4K');
  const none = { chromium: false, ffmpeg: false, upscale: false };
  assert.deepEqual(await needs('nine-axis', 'step01_video'), none);
  assert.deepEqual(await needs('nine-axis', 'step01', 'step02'), { ...none, ffmpeg: true });
  assert.deepEqual(await needs('facial-rig', 'step02'), none);
  assert.deepEqual(await needs('facial-rig', 'step05'), { chromium: true, ffmpeg: true, upscale: true });
  assert.deepEqual(await needs('default-motion', 'step01'), { ...none, chromium: true, ffmpeg: true });
  assert.deepEqual(await needs('raster-layering', 'step02'), none);
  assert.deepEqual(await needs('clothing-part-layering', 'step01'), { ...none, upscale: true });
  assert.deepEqual(await needs('part-layering', 'step04'), { ...none, upscale: true });
  await task.seed('part-layering', [], partSteps.passthrough);
  assert.deepEqual(await needs('part-layering', 'step04'), none);
  assert.deepEqual(await needs('part-layering', 'step04', 'step05'), { ...none, upscale: true });
});
