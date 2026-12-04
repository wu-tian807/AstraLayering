import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { sectionIds } from '../../.agents/skills/live2d-maker/shared/paths.ts';
import { bodyNineAxisSteps } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { bodyNineAxisProgress } from '../body-nine-axis-progress.ts';
import { inventory } from '../files.ts';
import { nineAxisStepCard } from '../nine-axis-flow.js';
import { sectionSteps, statusLabel, stepArtifacts } from '../progress.js';
import { snapshot } from '../snapshot.ts';

test('web presents body-nine-axis right after head nine-axis without registering it in orchestrator sectionIds', () => {
  assert.equal(sectionIds.at(-1), 'nine-axis', 'orchestrator sectionIds must not schedule body-nine-axis yet');
  assert.ok(!(sectionIds as readonly string[]).includes('body-nine-axis'));

  const steps = sectionSteps[7];
  assert.deepEqual(steps.map(step => step.id), [...bodyNineAxisSteps]);
  for (const name of ['source.json', 'body_parts_manifest.json', 'deformers.json']) {
    assert.ok(stepArtifacts[7].step01_preparation.some(item => item.path === `body-nine-axis/step01_preparation/${name}`));
  }

  const card = nineAxisStepCard(steps[0], {
    index: 7,
    esc: value => String(value),
    icon: name => `<i data-icon="${name}"></i>`,
    statusMark: status => `<i data-status="${status}"></i>`,
    statusLabel,
    content: () => '',
    collapsed: new Set(),
  });
  assert.match(card, /data-node="7:step01_preparation"/);
  for (const name of ['rig.json', 'body-progress.json', 'deformers.json']) {
    assert.ok(stepArtifacts[7]['step02_body-y'].some(item => item.path === `body-nine-axis/step02_body-y/${name}`));
  }
  const bodyYCard = nineAxisStepCard({ ...steps[1], rounds: [{ id: 'body_y', title: '身体 Y 轴', status: 'running' }] }, {
    index: 7, esc: String, icon: String, statusMark: String, statusLabel, content: () => '', collapsed: new Set(),
  });
  assert.match(bodyYCard, /data-node="7:step02_body-y"/);
  assert.match(bodyYCard, /class="nine-task running" data-body-round="body_y"/);
  assert.doesNotMatch(bodyYCard, /data-node="7:body_y"/);
});

test('bodyNineAxisProgress and snapshot expose read-only progress and KRA preview after head nine-axis', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-nine-workbench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskDir = join(root, 'demo');
  const put = async (rel: string, value: unknown = '') => {
    const file = join(taskDir, rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  };

  const kra = 'shadow/step01_mask/Character-Shadowed.KRA';
  await put(kra, 'saved kra');

  // Pending before any body-nine-axis artifacts exist.
  const emptySnap = await snapshot(taskDir, 'demo', root);
  assert.equal(emptySnap.sections.at(-2)?.id, 'nine-axis');
  assert.equal(emptySnap.sections.at(-1)?.id, 'body-nine-axis');
  assert.equal(emptySnap.sections.at(-1)?.status, 'pending');
  assert.deepEqual(emptySnap.sections.at(-1)?.steps, []);

  // Completed step01_preparation reflects done status and resolves KRA preview from deformers.json.
  await put('body-nine-axis/step01_preparation/Deformers.JSON', {
    source: { document: 'SHADOW/STEP01_MASK/CHARACTER-SHADOWED.KRA' },
  });
  await put('body-nine-axis/step01_preparation/body_parts_manifest.json', { version: 1 });
  await put('body-nine-axis/step01_preparation/export-record.json', { version: 1 });
  await put('body-nine-axis/step01_preparation/source.json', { version: 1, sourceDocument: kra });
  await put('body-nine-axis/step01_preparation/.completed');

  const errors: string[] = [];
  const progress = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors);
  assert.deepEqual(errors, []);
  assert.equal(progress.status, 'available');
  assert.equal(progress.states.step01_preparation, 'done');
  assert.equal(progress.previews.step01_preparation?.path, kra);
  assert.equal(progress.states['step02_body-y'], 'pending');
  assert.deepEqual(progress.body, { next: 'body_y', rounds: [{ id: 'body_y', title: '身体 Y 轴', status: 'pending' }] });
  assert.equal(progress.orchestrator, false);
  assert.deepEqual(progress.steps, []);

  const step = 'body-nine-axis/step02_body-y';
  const rounds = [{ id: 'body_y', prompts: ['prompts/body-y.md'] }];
  await put(step + '/.running');
  await put(step + '/notes.md', '# Y 轴验收\n');
  await put(step + '/body-progress.json', { version: 1, rounds, completed: [], next: 'body_y' });
  const running = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors, true);
  assert.deepEqual(errors, []);
  assert.equal(running.states['step02_body-y'], 'running');
  assert.equal(running.body.rounds[0].status, 'running');
  assert.equal(running.previews['step02_body-y']?.path, kra);
  assert.equal(running.reports['step02_body-y']?.path, step + '/notes.md');

  await rm(join(taskDir, step, '.running'));
  await put(step + '/.completed');
  await put(step + '/Deformers.JSON', { source: { document: kra.toLowerCase() } });
  await put(step + '/report.md', '# 身体 Y 轴\n');
  await put(step + '/body-progress.json', { version: 1, rounds, completed: ['body_y'], next: 'done' });
  const completed = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors);
  assert.deepEqual(errors, []);
  assert.equal(completed.previews['step02_body-y']?.path, kra);
  assert.equal(completed.reports['step02_body-y']?.path, step + '/report.md');
  assert.equal(completed.body.next, 'done');
  assert.equal(completed.body.rounds[0].status, 'done');
  const doneSnap = await snapshot(taskDir, 'demo', root);
  assert.equal(doneSnap.sections.at(-1)?.id, 'body-nine-axis');
  assert.equal(doneSnap.sections.at(-1)?.status, 'done');
});

test('body-nine-axis .running is active only while an independent Krita reservation is live', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-nine-running-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'demo');
  const section = join(directory, 'body-nine-axis');
  const step = join(section, 'step01_preparation');
  await mkdir(step, { recursive: true });
  await writeFile(join(step, '.running'), '');
  const status = async () => (await snapshot(directory, 'demo', root)).sections.at(-1)?.status;
  assert.equal(await status(), 'interrupted');
  await writeFile(join(section, 'krita.json'), JSON.stringify({
    section, owner: process.pid, limit: 1, since: new Date().toISOString(), state: 'reserved',
  }));
  assert.equal(await status(), 'running');
});

test('web/app.js wires body-nine-axis after nine-axis in flow and excludes it from runnableStages fallback', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(source, /\{name:'头部九轴',id:'nine-axis'\},\s*\{name:'身体九轴',id:'body-nine-axis'\}/);
  assert.match(source, /mergeStages\s*=\s*\[4,5,6,7\]/);
  assert.match(source, /head-body-nine-axis/);
});
