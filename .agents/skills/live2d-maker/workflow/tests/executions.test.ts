import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { prepareReferences } from '../../part-layering/preparation.ts';
import { prepareReferences as prepareClothing } from '../../clothing-part-layering/preparation.ts';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { taskHistory } from '../task-history.ts';
import { coordinator, readExecution, reserveOutputs, steps } from '../executions.ts';
import { configureRun, readRun, saveRun } from '../state.ts';
import { runSection } from '../../shared/step-section.ts';
import { fixture as partFixture, runFixture, workingTurn } from '../../part-layering/tests/layering-fixture.ts';
import { exportFiles } from '../export.ts';
import { recoverExecution } from '../recovery.ts';
import { asCheck, checkedTurn } from '../../shared/harness/checked-turn.ts';
import { AgentDispatcher } from '../../shared/agents/dispatcher.ts';
import { AgentIndex } from '../../shared/agents/assignments.ts';
import { gitInstallation } from '../../shared/git.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-execution-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { env } = gitInstallation(root);
  delete env.GIT_EXEC_PATH;
  delete env.GIT_TEMPLATE_DIR;
  env.PATH = process.env.PATH;
  const history = taskHistory(root, { executable: 'git', env });
  const base = await history.initialize();
  const run = await configureRun({ name: 'sample', standard: false }, root);
  const open = async (service = history) => {
    const current = await readRun(root) ?? run;
    return coordinator(root, service, current, () => saveRun(root, current));
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  return { root, history, base, open, git };
}

test('step saves once even if the process exits between Git commit and state update', async t => {
  const { root, history, base, open } = await fixture(t);
  const path = join(root, 'character.kra');
  let work = 0;
  const section = () => runSection({
    directory: join(root, 'character-assembly'),
    steps: [{ number: 1, outputs: ['character.kra'] }],
    async validateSaved() { assert.fail('A committed version must not be checked against the working copy'); },
    async step(_, status) {
      if (status === 'completed') return;
      return async () => { work++; await writeFile(path, 'assembly'); };
    },
  });
  const first = await open({ ...history, async commit(data) {
    await history.commit(data);
    throw new Error('crash');
  } });
  await assert.rejects(steps.run(first, section), /crash/);
  const id = (await readRun(root))!.executions!['character-assembly/step01'];
  const unfinished = await readExecution(root, id);
  assert.equal(unfinished.state, 'saving');
  assert.equal(unfinished.baseCommit, base);
  const saved = await history.head();
  assert.notEqual(saved, base);
  await steps.run(await open(), section);
  await steps.run(await open(), section);
  assert.equal(work, 1);
  assert.equal((await readExecution(root, id)).state, 'completed');
  assert.equal(await history.head(), saved);
  assert.equal((await history.read(saved, 'character.kra')).toString(), 'assembly');
});

test('agent result, allocation, request log, workspace and delivery version resolve through one execution', async t => {
  nodeExecutables(t);
  const { root, history, open } = await fixture(t);
  const cwd = join(root, 'raster-layering');
  await mkdir(cwd);
  const server = await fakeAppServer(root, [{ tool: 'paint', arguments: {} }], 'completed', [], { finalText: '已修复袖口。' });
  const agents = new AgentDispatcher({ cwd, environment: loadWorkflowEnvironment({}, root), codexPathOverride: server.executable });
  const name = 'base-character.kra';
  await steps.run(await open(), () => runSection({ directory: cwd, steps: [{ number: 1, outputs: [name] }],
    async step() {
      return async () => {
        await checkedTurn({ agents, task: { name: 'draw', prompt: 'draw', cwd, tools: [{
          name: 'paint', description: 'fixture', inputSchema: { type: 'object' }, async execute(_args, _signal, paths) {
            await writeFile(join(paths!.root, name), 'painted');
            await writeFile(join(paths!.workspace, 'draft.png'), 'draft');
            return { success: true, contentItems: [] };
          },
        }] }, check: async () => assert.equal(await readFile(join(root, name), 'utf8'), 'painted') });
      };
    } }));
  const dir = 'raster-layering/step01', id = (await readRun(root))!.executions![dir];
  const progress = await readExecution(root, id), member = progress.units[0];
  assert.equal(member.state, 'completed');
  const owner = (await AgentIndex.open(root)).assignment(member.assignment!)!;
  const result = JSON.parse(await readFile(join(root, 'agents', owner.sessionId, 'requests', member.requestId!, 'result.json'), 'utf8'));
  assert.equal(result.finalResponse, '已修复袖口。');
  assert.equal(await readFile(join(root, 'workspace', dir, '001/draft.png'), 'utf8'), 'draft');
  assert.equal(await history.find(id, dir), await history.head());
});

test('parallel sections keep their original base and only publish their own paths', async t => {
  const { root, history, base, open } = await fixture(t);
  const service = await open();
  const slots = ['raster-layering/step01', 'clothing-raster-layering/step01'];
  const [a, b] = await Promise.all(slots.map(dir => service({ kind: 'begin', dir, step: dir })));
  await writeFile(join(root, 'clothing.kra'), 'outfit');
  await writeFile(join(root, 'base-character.kra'), 'base');
  await service({ kind: 'save', executionId: b.execution.executionId, files: ['clothing.kra'], summary: '衣服' });
  const continued = await (await open())({ kind: 'begin', step: slots[0], dir: slots[0] });
  assert.equal(continued.execution.baseCommit, base);
  assert.equal(continued.execution.executionId, a.execution.executionId);
  await assert.rejects(history.read(await history.head(), 'base-character.kra'));
});

test('准备七步只提交正式产物，OR 记录实际分支，续跑复用，衣服缺件不发起请求', async t => {
  const { root, history, open } = await fixture(t);
  const image = join(root, 'input/original.png');
  await mkdir(dirname(image));
  await sharp(Buffer.from('<svg width="32" height="32"><rect x="6" y="5" width="20" height="22" fill="red"/></svg>')).png().toFile(image);
  const input = { runName: basename(root), dir: dirname(root) };
  let calls = 0;
  async function prepare() {
    return steps.run(await open(), () => prepareReferences({ ...input, standard: false }, {
      async generateStandardReference() { assert.fail('transparent subject should bypass generation'); },
      async simplify(source, target) { calls++; await writeFile(target, await readFile(source)); },
      async baseSubject(source, target) {
        calls++;
        await writeFile(target, await readFile(source));
        return { generated: false, reason: 'reuse' };
      },
    }));
  }
  await prepare();
  const head = await history.head();
  const run = (await readRun(root))!;
  const entries = Object.entries(run.executions!);
  assert.equal(entries.length, 7);
  for (const [key, id] of entries) {
    const step = await readExecution(root, id);
    assert.equal(step.state, 'completed');
    if (key.endsWith('step04_standard')) assert.equal(step.dir, 'part-layering/step04_passthrough');
    assert.ok(await history.find(id, step.dir));
  }
  assert.deepEqual(await history.read(head, 'base-subject.png'), await readFile(join(root, 'base-subject.png')));
  await assert.rejects(readFile(join(root, 'part-layering/step07_ready/.completed')), { code: 'ENOENT' });
  await prepare();
  assert.equal(calls, 2);
  assert.equal(await history.head(), head);
  await rm(join(root, 'base-subject.png'));
  await assert.rejects(steps.run(await open(), () => prepareClothing(input, {
    async extract() { calls++; },
  })), /step01_preparation.*base-subject.png.*part-layering/);
  assert.equal(calls, 2);
  assert.equal(await history.head(), head);
});

test('同一衣服工程缺件，生产者返修两次并采用最后解释，消费者零调用，继续接原号、恢复仅换失败成员', async t => {
  const { root, history, open } = await fixture(t);
  const step = 'clothing-raster-layering/step01';
  let calls = 0, consume = 0;
  const numbers: number[] = [];
  const create = () => runSection({
    directory: join(root, 'clothing-raster-layering'), steps: [{ number: 1, outputs: ['clothing.kra'] }],
    async step() {
      return async () => {
        await checkedTurn({ task: { name: 'draw', prompt: 'test' }, agents: {
          async run(task) {
            numbers.push(task.assignment!.agentNo);
            await task.onRequest!('request-' + ++calls);
            return { text: '最后说明 ' + calls, images: [], threadId: 't', logDirectory: root };
          },
        }, check: () => asCheck('invalid-output', () => readFile(join(root, 'clothing.kra'))) });
      };
    },
  });
  const missing = () => runSection({
    directory: join(root, 'character-assembly'),
    steps: [{ number: 1, inputs: [{ path: 'clothing.kra', source: step }], outputs: ['character.kra'] }],
    async step() { consume++; return async () => {}; },
  });
  await assert.rejects(steps.run(await open(), create), /最后说明 3/);
  await assert.rejects(steps.run(await open(), missing), /clothing.kra.*clothing-raster-layering/);
  assert.equal(consume, 0);
  await assert.rejects(steps.run(await open(), create), /显式继续/);
  for (const action of ['continue', 'resume'] as const) {
    await recoverExecution(root, (await readRun(root))!, step, action, history);
    await assert.rejects(steps.run(await open(), create), /最后说明/);
  }
  assert.deepEqual(numbers, [1,1,1, 1,1,1, 2,2,2]);
});

test('retry restores dynamic outputs after failure without scanning siblings or committing', async t => {
  const { root, history, open } = await fixture(t);
  const name = 'default-motion/step02_active-idle';
  const original = 'animations/idle.motion3.json', draft = 'animations/blink.motion3.json';
  await mkdir(join(root, 'animations'));
  await writeFile(join(root, original), 'previous');
  await writeFile(join(root, 'animations/manual.motion3.json'), 'unrelated');
  await steps.run(await open(), () => runSection({ directory: join(root, 'default-motion'),
    steps: [{ number: 1, id: 'step01_plan', outputs: [original] }], async step() { return async () => {}; } }));
  const base = await history.head();
  await assert.rejects(steps.run(await open(), () => runSection({ directory: join(root, 'default-motion'),
    steps: [{ number: 2, id: 'step02_active-idle', outputs: async () => [original], optionalOutputs: ['motions.json'] }],
    async step() {
      return async () => {
        await reserveOutputs([draft]);
        await writeFile(join(root, original), 'edited');
        await writeFile(join(root, draft), 'new');
        throw Error('incomplete delivery');
      };
    },
  })), /incomplete delivery/);
  await recoverExecution(root, (await readRun(root))!, name, 'retry', history);
  assert.equal(await history.head(), base);
  assert.equal(await readFile(join(root, original), 'utf8'), 'previous');
  await assert.rejects(readFile(join(root, draft)), { code: 'ENOENT' });
  assert.equal(await readFile(join(root, 'animations/manual.motion3.json'), 'utf8'), 'unrelated');
});

test('定向重试恢复原地改写，剔除新建交付，失效消费方，保留独立分支和旧执行', async t => {
  const { root, history, open, git } = await fixture(t);
  let service = await open();
  async function deliver(step: string, inputs: string[], data: Record<string, string>) {
    const outputs = Object.keys(data);
    const { execution } = await service({ kind: 'begin', step, dir: step, inputs, outputs });
    for (const [path, value] of Object.entries(data)) await writeFile(join(root, path), value);
    await service({ kind: 'save', executionId: execution.executionId, files: outputs, summary: '交付' });
    return execution.executionId;
  }
  const target = 'shadow/step01_mask';
  await deliver('character-assembly/step01', [], { 'character.kra': 'base' });
  const original = await deliver(target, ['character.kra'], { 'character.kra': 'shadow', 'shadows.json': 'new' });
  await mkdir(join(root, 'lighting'));
  const other = await deliver('normal-depth/step01_normal-depth', [], { 'lighting/normal.png': 'untouched' });
  const next = await deliver('nine-axis/step01', ['shadows.json'], { 'generated.png': 'obsolete' });
  const head = await history.head();
  const before = (await readRun(root))!;
  const originalIds = { ...before.executions };
  await writeFile(join(root, 'lighting/normal.png'), 'unrelated manual edit');
  await writeFile(join(root, 'generated.png'), 'manual edit in downstream');
  await assert.rejects(recoverExecution(root, before, target, 'retry', history), /未归属.*generated\.png/);
  assert.deepEqual(before.executions, originalIds);
  assert.deepEqual((await readRun(root))!.executions, originalIds);
  assert.equal(await readFile(join(root, 'generated.png'), 'utf8'), 'manual edit in downstream');
  assert.equal(await readFile(join(root, 'character.kra'), 'utf8'), 'shadow');
  await writeFile(join(root, 'generated.png'), 'obsolete');
  await recoverExecution(root, (await readRun(root))!, target, 'retry', history);
  const ids = (await readRun(root))!.executions!;
  assert.notEqual(ids[target], original);
  assert.notEqual(ids['nine-axis/step01'], next);
  assert.equal(ids['normal-depth/step01_normal-depth'], other);
  assert.equal((await readExecution(root, original)).state, 'completed');
  assert.equal(await readFile(join(root, 'character.kra'), 'utf8'), 'base');
  for (const file of ['shadows.json', 'generated.png']) await assert.rejects(readFile(join(root, file)), { code: 'ENOENT' });
  assert.equal(await readFile(join(root, 'lighting/normal.png'), 'utf8'), 'unrelated manual edit');
  const restored = await history.head();
  assert.notEqual(restored, head);
  assert.equal(git('rev-parse', restored + '^'), head);
  assert.match(git('show', '-s', '--format=%s', restored), /^restore: shadow_step01_mask /);
  assert.equal(git('diff', '--name-only', head, restored), 'character.kra\ngenerated.png\nshadows.json');
  assert.equal(await history.find(ids[target], target, 'Restore-Id'), restored);
  assert.equal(await history.find(ids[target], target), undefined);
  assert.equal((await history.read(restored, 'character.kra')).toString(), 'base');
  assert.equal((await history.tree(restored, ['generated.png', 'shadows.json'])).size, 0);
  assert.equal((await history.read(head, 'character.kra')).toString(), 'shadow');

  // An export during the retry must see the restored drawing, even with a newer draft.
  await writeFile(join(root, 'character.kra'), 'draft');
  const retryState = (await readRun(root))!;
  const { entries } = await steps.run(await open(), () => exportFiles(root, retryState));
  assert.equal(entries.get('character.kra')?.bytes?.toString(), 'base');
  assert.equal(entries.has('generated.png'), false);
  assert.equal(entries.get('lighting/normal.png')?.bytes?.toString(), 'untouched');

  service = await open();
  const replacement = await deliver(target, ['character.kra'], { 'character.kra': 'revised', 'shadows.json': 'recomputed' });
  assert.equal(replacement, ids[target]);
  assert.equal((await readExecution(root, replacement)).baseCommit, restored);
  const revised = await history.head();
  assert.equal(git('rev-parse', revised + '^'), restored);
  assert.equal(git('diff', '--name-only', restored, revised), 'character.kra\nshadows.json');
  assert.equal(await history.find(replacement, target), revised);
  assert.equal(await history.find(next, 'nine-axis/step01'), head);
  assert.equal((await history.read(head, 'generated.png')).toString(), 'obsolete');
  assert.equal((await history.read(revised, 'character.kra')).toString(), 'revised');
  assert.equal((await history.tree(revised, ['generated.png'])).size, 0);
  assert.equal((await history.read(revised, 'lighting/normal.png')).toString(), 'untouched');
  assert.equal(await readFile(join(root, 'lighting/normal.png'), 'utf8'), 'unrelated manual edit');
  const rebuilt = await deliver('nine-axis/step01', ['shadows.json'], { 'generated.png': 'rebuilt' });
  assert.equal((await readExecution(root, rebuilt)).baseCommit, revised);
  assert.equal((await history.read(await history.head(), 'generated.png')).toString(), 'rebuilt');
  assert.equal((await history.read(head, 'character.kra')).toString(), 'shadow');
});

test('多层分件交付和工作区按层接续，正式树、轮廓和遮挡分别进入本地历史', async t => {
  const f = await partFixture(t);
  const root = dirname(f.directory);
  const { env } = gitInstallation(root);
  delete env.GIT_EXEC_PATH;
  delete env.GIT_TEMPLATE_DIR;
  env.PATH = process.env.PATH;
  const history = taskHistory(root, { executable: 'git', env });
  await history.initialize();
  const current = await configureRun({ name: 'sample', standard: false }, root);
  const open = () => coordinator(root, history, current, () => saveRun(root, current));
  const run = workingTurn(f.directory, { children: { head: [
    { id: 'head/face', kind: 'group' }, { id: 'head/ear', kind: 'part' },
  ] } });
  const result = await steps.run(await open(), () => runFixture(f, run));
  assert.equal(result.status, 'completed');
  const head = await history.head();
  for (const file of ['groups.json','occlusion.json','parts/character/head.svg','parts/character/head/face.svg','preview.svg','occlusion.svg'])
    assert.deepEqual(await history.read(head, file), await readFile(join(root, file)));
  const rows = [...(await AgentIndex.open(root)).entries()].filter(row => row.dir.endsWith('step09_outline'));
  assert.deepEqual(rows.map(row => row.agentNo), [1, 2]);
  for (const row of rows) {
    const id = row.agentNo === 1 ? 'head' : 'head/face';
    assert.ok(await readFile(join(root, 'workspace', row.dir, '00' + row.agentNo, 'parts', id, 'outline.draft.svg')));
    assert.ok(await history.find(row.executionId, row.dir));
  }
  await steps.run(await open(), () => runFixture(f, async () => assert.fail('已交付不应再调用')));
  assert.equal(await history.head(), head);
});

test('阴影后重建贴图总是取组装提交，不能改变正在工作的 character.kra', async t => {
  const { assemblyVersion } = await import('../assembly-version.ts');
  const { root, open, history } = await fixture(t);
  const files = ['character.kra', 'character.png'];
  for (const [section, text] of [['character-assembly', 'assembly'], ['shadow', 'shadowed']]) {
    await steps.run(await open(), () => runSection({
      directory: join(root, section),
      steps: [{ number: 1, outputs: files }],
      async step() { return async () => {
        for (const file of files) await writeFile(join(root, file), text);
      }; },
    }));
  }
  const before = await history.head();
  const version = await assemblyVersion(root, files, history);
  for (const file of files) {
    assert.equal(await readFile(join(version.directory, file), 'utf8'), 'assembly');
    assert.equal(await readFile(join(root, file), 'utf8'), 'shadowed');
  }
  assert.equal(await history.head(), before);
});

test('重试识别停止后改写的已跟踪画稿和新增文件，原草稿仍能正常撤回', async t => {
  const { root, open, history } = await fixture(t);
  const service = await open();
  const source = 'character-assembly/step01', key = 'shadow/step01_mask';
  const art = join(root, 'character.kra'), bindings = join(root, 'shadows.json');
  const first = await service({ kind: 'begin', step: source, dir: source, outputs: ['character.kra'] });
  await writeFile(art, 'upstream');
  await service({ kind: 'save', executionId: first.execution.executionId, summary: '组装', files: ['character.kra'] });
  const { execution } = await service({ kind: 'begin', step: key, dir: key, outputs: ['character.kra', 'shadows.json'] });
  await writeFile(art, 'workflow');
  await writeFile(bindings, 'draft');
  await service({ kind: 'stop', executionId: execution.executionId, state: 'failed' });
  const retry = async () => recoverExecution(root, (await readRun(root))!, key, 'retry', history);
  await writeFile(art, 'user art');
  await assert.rejects(retry, /手工修改.*character\.kra/);
  assert.equal(await readFile(art, 'utf8'), 'user art');
  await writeFile(art, 'workflow');
  await writeFile(bindings, 'manual');
  await assert.rejects(retry, /手工修改.*shadows\.json/);
  assert.equal(await readFile(bindings, 'utf8'), 'manual');
  assert.equal((await readRun(root))!.executions![key], execution.executionId);
  await writeFile(bindings, 'draft');
  await retry();
  assert.equal(await readFile(art, 'utf8'), 'upstream');
  await assert.rejects(readFile(bindings), { code: 'ENOENT' });
});

test('提交完成后手工覆盖画稿拒绝重试，恢复计划落盘后再编辑也不会被重放覆盖', async t => {
  const { root, open, history } = await fixture(t);
  const service = await open();
  const key = 'character-assembly/step01', file = 'character.kra', path = join(root, file);
  const { execution } = await service({ kind: 'begin', step: key, dir: key, outputs: [file] });
  await writeFile(path, 'approved');
  await service({ kind: 'save', executionId: execution.executionId, summary: '完成', files: [file] });
  await writeFile(path, 'manually revised');
  await assert.rejects(recoverExecution(root, (await readRun(root))!, key, 'retry', history), /手工修改.*character\.kra/);
  assert.equal(await readFile(path, 'utf8'), 'manually revised');
  assert.equal((await readRun(root))!.executions![key], execution.executionId);
  await writeFile(path, 'approved');
  await assert.rejects(recoverExecution(root, (await readRun(root))!, key, 'retry',
    { ...history, async restore() { throw Error('simulated crash'); } }), /simulated crash/);
  await writeFile(path, 'manual edit after crash');
  await assert.rejects(open(), /手工修改.*character\.kra/);
  assert.equal(await readFile(path, 'utf8'), 'manual edit after crash');
  await writeFile(path, 'approved');
  await open();
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('重试还原提交落盘后崩溃，重新启动只补进度，保留旧版和后续手工编辑', async t => {
  const { root, open, history } = await fixture(t);
  const step = 'character-assembly/step01', file = 'character.kra', path = join(root, file);
  const service = await open();
  const { execution } = await service({ kind: 'begin', step, dir: step, outputs: [file] });
  await writeFile(path, 'first');
  await service({ kind: 'save', executionId: execution.executionId, summary: '完成', files: [file] });
  const old = await history.head();
  const run = (await readRun(root))!;
  await assert.rejects(recoverExecution(root, run, step, 'retry', {
    ...history, async commit(request) { await history.commit(request); throw Error('after commit'); },
  }), /after commit/);
  const restored = await history.head(), id = run.executions![step];
  assert.notEqual(restored, old);
  assert.equal(await history.find(id, step, 'Restore-Id'), restored);
  assert.equal(await history.find(id, step), undefined);
  await writeFile(path, 'manual');
  await open();
  assert.equal(await history.head(), restored);
  assert.equal((await readRun(root))!.restoring, undefined);
  assert.equal(await readFile(path, 'utf8'), 'manual');
  assert.equal(await history.find(execution.executionId, step), old);
  assert.equal((await history.read(old, file)).toString(), 'first');
});

test('连续重试上游时不按尚未重新开工的下游旧基线复活已撤下的文件', async t => {
  const { root, history, open } = await fixture(t);
  const upstream = 'nine-axis/step03_hair', downstream = 'nine-axis/step05_accessories';
  const file = 'physics.json', path = join(root, file);
  async function save(step: string, value?: string) {
    const dispatch = await open(), files = value ? [file] : [];
    const { execution } = await dispatch({ kind: 'begin', step, dir: step, outputs: files,
      sources: step === downstream ? [upstream] : [] });
    if (value) await writeFile(path, value);
    await dispatch({ kind: 'save', executionId: execution.executionId, files, summary: '完成' });
  }
  await save(upstream, 'hair');
  await save(downstream, 'accessories');
  const original = await history.head();
  await recoverExecution(root, (await readRun(root))!, upstream, 'retry', history);
  await save(upstream);
  await recoverExecution(root, (await readRun(root))!, upstream, 'retry', history);
  assert.equal((await history.tree(await history.head(), [file])).size, 0);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.equal((await history.read(original, file)).toString(), 'accessories');
});
