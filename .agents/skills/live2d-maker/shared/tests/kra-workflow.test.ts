import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { sectionDependencies, sectionIds, workflowGraph, workflowSectionIds } from '../paths.ts';
import { sectionDependencies as runnerDependencies } from '../../workflow/runner.ts';
import { resolveLatestKra, STEP_KRA_NAME } from '../kra/document.ts';
import { latestWorkflowKra, primaryArtworkSections, upstreamKraDirs } from '../kra/workflow.ts';
import { upstreamArtwork } from '../../nine-axis/source.ts';

test('workflowGraph is the single source of truth for orchestrator and in-progress sections', () => {
  assert.equal(runnerDependencies, sectionDependencies);
  assert.deepEqual(
    sectionIds,
    workflowSectionIds.filter(id => workflowGraph[id].orchestrated),
  );
  assert.equal(workflowGraph['body-nine-axis'].orchestrated, false);
  assert.ok(!(sectionIds as readonly string[]).includes('body-nine-axis'));
  assert.ok(!primaryArtworkSections.includes('clothing-raster-layering'));
});

test('upstreamKraDirs isolates parallel branches and stops at aggregation nodes', () => {
  assert.deepEqual(upstreamKraDirs('raster-layering', 'step02'), ['raster-layering/step01']);
  assert.deepEqual(upstreamKraDirs('clothing-raster-layering', 'step02'), ['clothing-raster-layering/step01']);
  assert.deepEqual(upstreamKraDirs('character-assembly'), []);
  assert.deepEqual(upstreamKraDirs('shadow'), ['character-assembly/step01']);
  assert.deepEqual(upstreamKraDirs('normal-depth'), ['character-assembly/step01']);
  assert.deepEqual(upstreamKraDirs('nine-axis'), ['character-assembly/step01', 'shadow/step01_mask']);

  const bodyUpstream = upstreamKraDirs('body-nine-axis');
  assert.equal(bodyUpstream[0], 'character-assembly/step01');
  assert.equal(bodyUpstream[1], 'shadow/step01_mask');
  assert.ok(bodyUpstream.includes('nine-axis/step09_head-accessories'));
  assert.ok(!bodyUpstream.some(dir => dir.startsWith('raster-layering/') || dir.startsWith('clothing-raster-layering/') || dir.startsWith('normal-depth/')));
});

test('aggregation barrier blocks unmerged lanes while allowing skipped single-line steps', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kra-workflow-dag-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (relativePath: string) => {
    const file = join(root, relativePath);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'kra');
    return file;
  };

  const bodyBase = await put('raster-layering/step03/' + STEP_KRA_NAME);
  await put('clothing-raster-layering/step02/' + STEP_KRA_NAME);

  // Overview prefers primary character artwork over the clothing side lane before assembly.
  assert.equal((await latestWorkflowKra(root))?.path, bodyBase);

  // Without character-assembly, downstream sections cannot fall past the aggregation node.
  assert.equal(await resolveLatestKra(root, upstreamKraDirs('shadow')), null);
  assert.equal(await resolveLatestKra(root, upstreamKraDirs('nine-axis')), null);
  assert.equal(await resolveLatestKra(root, upstreamKraDirs('body-nine-axis')), null);

  // Once character-assembly lands, skipping shadow/nine-axis resolves cleanly to assembly.
  const assembled = await put('character-assembly/step01/' + STEP_KRA_NAME);
  assert.equal((await resolveLatestKra(root, upstreamKraDirs('nine-axis')))?.path, assembled);
  assert.equal((await resolveLatestKra(root, upstreamKraDirs('body-nine-axis')))?.path, assembled);
  assert.equal((await latestWorkflowKra(root))?.path, assembled);

  // Parallel normal-depth never reads shadow even after shadow lands.
  const shadowed = await put('shadow/step01_mask/' + STEP_KRA_NAME);
  assert.equal((await resolveLatestKra(root, upstreamKraDirs('normal-depth')))?.path, assembled);
  assert.equal((await resolveLatestKra(root, upstreamKraDirs('nine-axis')))?.path, shadowed);
  assert.equal((await latestWorkflowKra(root))?.path, shadowed);

  // In-progress body-nine-axis advances task-level latest KRA automatically.
  const bodyY = await put('body-nine-axis/step02_body-y/' + STEP_KRA_NAME);
  assert.equal((await latestWorkflowKra(root))?.path, bodyY);

  // Continuation preserves the upstream model's bound source.document even if an incomplete shadow KRA appears later.
  const modelWithAssembly = { source: { document: 'character-assembly/step01/' + STEP_KRA_NAME } } as any;
  assert.equal(await upstreamArtwork(root, 'step07_jaw-line', modelWithAssembly), assembled);
  // Missing bound source.document must throw instead of silently switching artwork.
  await assert.rejects(
    upstreamArtwork(root, 'step07_jaw-line', { source: { document: 'character-assembly/step01/missing.kra' } } as any),
    /上游模型绑定的 KRA 不存在/,
  );
  // Without source.document, fallback skips incomplete shadow and resolves assembly.
  assert.equal(await upstreamArtwork(root, 'step07_jaw-line', {} as any), assembled);
  await put('shadow/step01_mask/.completed');
  assert.equal(await upstreamArtwork(root, 'step07_jaw-line', {} as any), shadowed);
});
