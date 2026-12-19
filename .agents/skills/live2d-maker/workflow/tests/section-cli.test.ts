import { managedTask } from '../../shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { defaultKnowledgeDirectory, knowledgeDirectory } from '../../shared/knowledge.ts';
import { readStep } from '../../shared/step-chain.ts';
import { rangeSummary, runSection } from '../../shared/step-section.ts';
import { runSectionCommand } from '../section-cli.ts';
import { sections, type SectionDefinition } from '../sections.ts';
import { buildWorkflow } from '../../shared/workflow-graph.ts';
import { defaultTaskEnd } from '../../shared/step-paths.js';
import { modelSectionIds, modelSections } from '../../shared/model-sections.ts';
import { validStepId } from '../step-actions.ts';

test('缩短总调度路线只改变依赖和终点，独立模型入口和步骤仍可用', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'live-sections-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const route = ['nine-axis', 'facial-rig'] as const;
  const { sectionIds, sectionDependencies, workflowGraph } = buildWorkflow(route);
  assert.deepEqual(sectionIds.slice(sectionIds.indexOf('shadow') + 1), ['normal-depth', ...route]);
  assert.deepEqual(sectionDependencies['facial-rig'], [{ id: 'nine-axis' }]);
  assert.equal(defaultTaskEnd('part-layering', undefined, true, route), 'facial-rig');
  assert.equal(defaultTaskEnd('part-layering', 'nine-axis', true, route), 'nine-axis');
  for (const id of modelSectionIds) {
    const definition = modelSections[id], first = definition.steps[0];
    assert.equal(workflowGraph.find(node => node.id === id)?.orchestrated, sectionIds.includes(id));
    assert.ok(definition.steps.every(step => validStepId(id, step)));
    assert.equal(validStepId(id, 'step99_unknown'), false);
    const messages: string[] = [];
    await runSectionCommand([id, '--help'], sections, message => messages.push(message));
    assert.equal(messages[0], (await definition.load()).help);
    messages.length = 0;
    const invoked = t.mock.method(sections[id], 'run');
    await runSectionCommand([id, '--name', 'case', '--dir', dir, '--knowledge', defaultKnowledgeDirectory,
      '--to-step', first, '--dry-run'], sections, message => messages.push(message), async () => ({ supported: true }));
    assert.equal(invoked.mock.callCount(), 1);
    const [options] = invoked.mock.calls[0].arguments;
    assert.equal(options.dryRun, true);
    assert.equal(options.selection?.toStep, first);
    assert.ok(messages.some(Boolean));
    assert.equal((await readStep(join(dir, 'case', id, first))).status, 'absent');
  }
});

test('新注册的 section 直接获得起止范围、前置交付检查和续跑', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-section-scope-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'case', 'example');
  const task = await managedTask(join(root, 'case'));
  const events: string[] = [];
  let finished = false;
  const registry: Record<string, SectionDefinition> = {
    example: {
      async run(options) {
        assert.equal(options.dir, root);
        assert.equal(options.knowledge, resolve(defaultKnowledgeDirectory));
        assert.equal(knowledgeDirectory(), options.knowledge);
        const result = await task.run(() => runSection({
          ...options, directory,
          steps: [{ number: 1, outputs: ['delivery.txt'] }, { number: 2, note: 'selected', inputs: ['delivery.txt'], outputs: [] }, { number: 3, outputs: [] }],
          async step(step, status) {
            if (status === 'completed') return;
            return async () => {
              events.push(step.id + ':' + status);
              if (step.id === 'step01') await writeFile(join(root, 'case', 'delivery.txt'), 'kept delivery');
            };
          },
          async finished(step) { return step.id !== 'step02_selected' || finished; },
        }));
        return { summary: rangeSummary(result) };
      },
    },
  };
  const args = ['example', '--name', 'case', '--dir', root, '--knowledge', defaultKnowledgeDirectory];
  const launch = (...selection: string[]) => runSectionCommand([...args, ...selection], registry, () => {});
  await assert.rejects(launch('--from-step', 'step02'), Error);
  assert.deepEqual(events, []);
  await launch('--to-step', 'step01', '--max-recursive-counts', '2');
  assert.deepEqual(events, ['step01:absent']);
  const delivery = join(root, 'case', 'delivery.txt');
  await rm(delivery);
  await assert.rejects(launch('--from-step', 'step02_selected'), Error);
  assert.equal((await readStep(join(directory, 'step02_selected'))).status, 'absent');
  await writeFile(delivery, 'kept delivery');
  await launch('--from-step', 'step02', '--to-step', 'step03');
  assert.equal((await readStep(join(directory, 'step02_selected'))).status, 'running');
  assert.equal((await readStep(join(directory, 'step03'))).status, 'absent');
  finished = true;
  await launch('--from-step', 'step02');
  assert.equal((await readStep(join(directory, 'step02_selected'))).status, 'completed');
  assert.equal((await readStep(join(directory, 'step03'))).status, 'absent');
  assert.equal(await readFile(delivery, 'utf8'), 'kept delivery');
  assert.deepEqual(events, ['step01:absent', 'step02_selected:absent', 'step02_selected:running']);
});

test('公共命令检查启动必需参数', async () => {
  const registry: Record<string, SectionDefinition> = { example: { async run() { assert.fail('invalid arguments reached execution'); } } };
  await assert.rejects(runSectionCommand(['example'], registry), Error);
  await assert.rejects(runSectionCommand(['example', '--name', 'case'], registry), Error);
  await assert.rejects(runSectionCommand(['example', '--check-krita'], registry), Error);
});

test('独立 section 接收默认 1K 和显式档位', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-section-size-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sizes: string[] = [];
  const registry: Record<string, SectionDefinition> = { example: {
    async run(options) {
      sizes.push(options.size);
      return { summary: 'size fixture' };
    },
  } };
  const args = ['example', '--name', 'case', '--dir', root, '--knowledge', defaultKnowledgeDirectory];
  const launch = (...extra: string[]) => runSectionCommand([...args, ...extra], registry, () => {}, async () => ({ supported: true }));
  await launch();
  await launch('--size', '2K');
  await assert.rejects(launch('--size', '4096'), Error);
  await runSectionCommand([...args, '--size', '4K'], registry, () => {}, async () => ({ supported: false, reason: 'GPU fixture' }));
  assert.deepEqual(sizes, ['1K', '2K', '1K']);
  assert.match(await readFile(join(root, 'case', 'workflow.log'), 'utf8'), /4K.*1K.*GPU fixture/);
});

test('独立 section 拒绝 --ffmpeg 参数', async () => {
  const registry: Record<string, SectionDefinition> = { example: { async run() { assert.fail('invalid arguments reached execution'); } } };
  await assert.rejects(runSectionCommand(['example', '--name', 'case', '--knowledge', defaultKnowledgeDirectory, '--ffmpeg', '/opt/ffmpeg'], registry), Error);
});
