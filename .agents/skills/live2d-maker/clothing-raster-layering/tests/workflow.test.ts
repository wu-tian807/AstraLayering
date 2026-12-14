import { readStepSession } from '../../shared/agents/step-session.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { seedReusablePart, seedUpstream } from '../../shared/tests/upstream-fixture.ts';
import { sectionDirectory } from '../../shared/paths.ts';
const runDirectory = (name: string) => sectionDirectory(name, 'clothing-raster-layering');
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { AgentRequest, StepResult } from '../../shared/raster/agent.ts';
import { resolvePartInput } from '../../shared/raster/input.ts';
import { parseSectionArguments as parseRunArguments } from '../../shared/section-options.ts';

import sharp from 'sharp';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { steps } from '../steps.ts';
import { runWorkflow } from '../run.ts';

const completed: StepResult = { status: 'completed', summary: 'fixture' };
const preflight = async (executable: string) => ({ executable });
async function fixture(t: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'clothing-raster-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runsDirectory = join(directory, 'runs');
  const source = await seedUpstream('test', 'clothing-part-layering', runsDirectory);
  await mkdir(join(source, 'parts'), { recursive: true });
  await mkdir(join(source, 'references'), { recursive: true });
  await writeFile(join(source, 'parts/front.svg'), 'front');
  await writeFile(join(source, 'parts/back.svg'), 'back');
  await writeFile(join(source, 'references/clothing.png'), 'clothing fixture');
  return { source, output: join(runsDirectory, 'test', 'clothing-raster-layering'), options: { name: 'test', krita: process.execPath }, deps: { environment: loadWorkflowEnvironment({}, directory), runsDirectory, preflight } };
}
async function deliver(request: AgentRequest, thread = request.threadId ?? 'drawing-1'): Promise<StepResult> {
  if (request.step === 'clothing_raster_step01_review') {
    assert.equal(request.threadId, undefined);
    await request.onEvent({ type: 'thread.started', thread_id: 'temporary-reviewer' });
    await writeFile(join(request.directory, 'step01/review-01.md.tmp'), '结论：通过\n\n已检查全部衣片。');
  } else {
    await request.onEvent({ type: 'thread.started', thread_id: thread });
    assert.ok(request.step === 'clothing_raster_step01' || request.step === 'clothing_raster_step02');
    const id = request.step === 'clothing_raster_step02' ? 'step02' : 'step01';
    const step = steps.find(step => step.id === id)!;
    for (const file of step.requiredFiles) await writeFile(join(request.directory, id, 'review' in step && step.review && file === 'report.md' ? 'report.md.tmp' : file), `${id} ${file}`);
  }
  return completed;
}

test('independent run directory, parts path normalization, and external-only provider configuration', async t => {
  const f = await fixture(t);
  assert.equal(runDirectory('test'), fileURLToPath(new URL('../../../../../.run/test/clothing-raster-layering', import.meta.url)));
  assert.equal((await resolvePartInput('test', 'clothing-part-layering', f.deps.runsDirectory)).directory, f.source);
  assert.equal(parseRunArguments(['--name', 'test', '--knowledge', 'knowledge']).name, 'test');
  assert.throws(() => parseRunArguments(['--name', 'test', '--provider-config', 'secret.json']), Error);
  const prompt = await runWorkflow({ ...f.options, dryRun: true }, { ...f.deps, agent: async () => assert.fail('dry run must not invoke Codex') });
  assert.ok(prompt.includes(join('step02', 'clothing-soft-edges.kra')));
  assert.ok(!prompt.includes('wearing-order.md') && !prompt.includes('character-dressup-base'));
  await assert.rejects(readdir(f.output), { code: 'ENOENT' });
});

test('each drawing stage starts its own thread; review completes before step01 marker; only clothing KRA required', async t => {
  const f = await fixture(t), requests: AgentRequest[] = [];
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    requests.push(request);
    assert.equal(request.model, 'gpt-6.3-astra');
    if (requests.length === 2) assert.equal(request.threadId, undefined);
    if (requests.length === 2) await assert.rejects(readFile(join(f.output, 'step01/.completed')), { code: 'ENOENT' });
    if (requests.length === 3) assert.equal(request.threadId, undefined);
    return deliver(request, requests.length === 3 ? 'drawing-step02' : undefined);
  } });
  assert.deepEqual(requests.map(({ step, effort }) => [step, effort]), [
    ['clothing_raster_step01', 'xhigh'],
    ['clothing_raster_step01_review', 'high'],
    ['clothing_raster_step02', 'medium'],
  ]);
  assert.equal((await readStepSession(f.output, 'step02'))?.threadId, 'drawing-step02');
  await assert.rejects(readFile(join(f.output, 'run.json')), { code: 'ENOENT' });
  assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'drawing-1');
  await assert.rejects(readdir(join(f.output, 'step01/workspace/reused-parts')), { code: 'ENOENT' });
  for (const step of steps) { await readFile(join(f.output, step.id, '.completed')); for (const file of step.requiredFiles) await readFile(join(f.output, step.id, file)); }
  await assert.rejects(readdir(join(f.output, 'step03')), { code: 'ENOENT' });
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('completed run must not invoke Codex') });
});

test('interrupted drawing resumes saved thread and directly reads upstream', async t => {
  const f = await fixture(t);
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    await request.onEvent({ type: 'thread.started', thread_id: 'drawing-resume' });
    await writeFile(join(request.directory, 'step01/partial.png'), 'keep partial work');
    throw new Error('interrupted');
  } }), Error);
  await readFile(join(f.output, 'step01/.running'));
  await assert.rejects(readdir(join(f.output, 'input')), { code: 'ENOENT' });
  let first = true;
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    if (first) {
      first = false;
      assert.equal(request.threadId, 'drawing-resume');
      assert.equal(await readFile(join(f.source, 'references/clothing.png'), 'utf8'), 'clothing fixture');
      assert.equal(await readFile(join(f.output, 'step01/partial.png'), 'utf8'), 'keep partial work');
    }
    return deliver(request);
  } });
  // step02 starts its own thread after step01 resumed the saved one.
  assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'drawing-resume');
  assert.equal((await readStepSession(f.output, 'step02'))?.threadId, 'drawing-1');
});


test('只有待运行的衣服绘制会检查上游遮挡状态', async t => {
  const f = await fixture(t), occlusion = join(f.source, 'step14_occlusion');
  await mkdir(occlusion);
  await writeFile(join(occlusion, '.running'), '');
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('upstream running') }),
    error => error instanceof Error && !(error instanceof assert.AssertionError));
  await rm(join(occlusion, '.running'));
  await writeFile(join(occlusion, '.completed'), '');
  await runWorkflow(f.options, { ...f.deps, agent: request => deliver(request) });
  await rm(join(occlusion, '.completed'));
  await writeFile(join(occlusion, '.running'), '');
  const before = await readFile(join(f.output, 'step02/.completed'));
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('completed raster must be kept') });
  assert.deepEqual(await readFile(join(f.output, 'step02/.completed')), before);
  await rm(join(occlusion, '.running'));
  await writeFile(join(occlusion, '.completed'), '');
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('all kept') });
});

test('clothing Step 01 preserves edits and backfills missing reusable PNGs until retry restores upstream bytes', async t => {
  const f = await fixture(t);
  const part = await seedReusablePart(f.source, 'fixture');
  const another = await seedReusablePart(f.source, 'front');
  await writeFile(join(f.source, 'groups.json'), JSON.stringify({ groups: [
    { id: 'fixture', kind: 'part' }, { id: 'front', kind: 'part' },
  ] }));
  const output = join(f.output, 'step01/workspace/reused-parts');
  const imagePath = join(output, 'fixture.png'), backfill = join(output, 'front.png');
  const options = { ...f.options, selection: { fromStep: 'step01' } };
  const action = (action: string) => applyStepAction({ name: options.name, dir: f.deps.runsDirectory,
    section: 'clothing-raster-layering', step: 'step01', action });
  const check = async (image: Buffer) => {
    assert.deepEqual(await readFile(imagePath), image);
    assert.deepEqual(await readFile(backfill), another.png);
    assert.deepEqual((await readdir(output)).sort(), ['fixture.png', 'front.png']);
  };
  const modified = await sharp(part.png).resize(32, 40).png().toBuffer();
  await assert.rejects(runWorkflow(options, { ...f.deps, agent: async request => {
    assert.equal(request.step, 'clothing_raster_step01');
    await check(part.png);
    await request.onEvent({ type: 'thread.started', thread_id: 'clothing-draw' });
    await writeFile(imagePath, modified);
    await rm(backfill);
    throw new Error('interrupted after upscaling');
  } }), /interrupted after upscaling/);
  await action('continue');
  await assert.rejects(runWorkflow(options, { ...f.deps, agent: async request => {
    assert.equal(request.threadId, 'clothing-draw');
    await check(modified);
    await rm(backfill);
    throw new Error('interrupted again');
  } }), /interrupted again/);
  await action('resume');
  await runWorkflow(options, { ...f.deps, agent: async request => {
    if (request.step === 'clothing_raster_step01') {
      assert.equal(request.threadId, undefined);
      await check(modified);
    }
    return deliver(request);
  } });
  await action('retry');
  await assert.rejects(readdir(output), { code: 'ENOENT' });
  await runWorkflow(options, { ...f.deps, agent: async request => {
    if (request.step === 'clothing_raster_step01') await check(part.png);
    return deliver(request);
  } });
  assert.deepEqual(await readFile(part.published), part.png);
});
