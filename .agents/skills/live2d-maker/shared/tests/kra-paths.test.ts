import './ignore-local-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { assertRegularKraFile, companionPngPath, kraFileNames, kraTaskPaths } from '../kra-paths.ts';
import { sectionDependencies, sectionIds, workflowGraph } from '../paths.ts';
import { shadowArtifacts } from '../shadow.ts';
import { studioArtifacts } from '../studio-artifacts.ts';
import { nineAxisArtifacts } from '../nine-axis.ts';
import { modelVersion } from '../../nine-axis/source.ts';
import { createBodyPlanTool } from '../../body-nine-axis/plan-tool.ts';
import { sectionDependencies as runnerDependencies } from '../../workflow/runner.ts';
import { linkFile } from './link-fixture.ts';

const testKra = async (color: string) => zipSync({
  'maindoc.xml': strToU8('<DOC><IMAGE width="16" height="16"><layers/></IMAGE></DOC>'),
  'mergedimage.png': await sharp({ create: { width: 16, height: 16, channels: 4, background: color } }).png().toBuffer(),
});

test('canonical KRA path constants stay aligned with artifact registries', () => {
  assert.equal(studioArtifacts.document, kraTaskPaths.characterAssembled);
  assert.equal(studioArtifacts.color, companionPngPath(kraTaskPaths.characterAssembled));
  assert.equal(shadowArtifacts.maskDocument, kraTaskPaths.characterShadowed);
  assert.equal(shadowArtifacts.maskColor, companionPngPath(kraTaskPaths.characterShadowed));
  assert.equal(nineAxisArtifacts.headDocument, kraTaskPaths.nineAxisPreparation);
  assert.equal(nineAxisArtifacts.jawLineDocument, kraTaskPaths.nineAxisJawLine);
  assert.equal(nineAxisArtifacts.hairDocument, kraTaskPaths.nineAxisHair);
  assert.equal(nineAxisArtifacts.accessoriesDocument, kraTaskPaths.nineAxisAccessories);
  assert.equal(companionPngPath(kraFileNames.characterNineAxis), 'character-nine-axis.png');
});

test('workflowGraph is the single source of truth shared with workflow runner', () => {
  assert.equal(runnerDependencies, sectionDependencies);
  assert.deepEqual(
    workflowGraph.filter(node => node.orchestrated).map(node => node.id),
    [...sectionIds],
  );
  const body = workflowGraph.find(node => node.id === 'body-nine-axis');
  assert.ok(body);
  assert.equal(body.orchestrated, false);
  assert.deepEqual(body.dependsOn, [{ id: 'nine-axis' }]);
});

test('assertRegularKraFile and modelVersion accept regular KRA files and reject invalid paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'kra-symlink-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const kraPath = join(root, kraTaskPaths.characterShadowed);
  const model: Parameters<typeof modelVersion>[1] = {
    version: 2,
    kind: 'head-nine-axis',
    canvas: [16, 16],
    source: { document: kraTaskPaths.characterShadowed },
    levels: [],
    deformers: [],
    parts: [],
  };
  await assert.rejects(assertRegularKraFile(kraPath, root), { code: 'ENOENT' });
  await mkdir(join(root, 'shadow/step01_mask'), { recursive: true });
  await writeFile(kraPath, await testKra('#445566'));
  assert.equal((await assertRegularKraFile(kraPath, root)).isFile(), true);
  assert.match(await modelVersion(root, model, 'v1'), /^v1\|shadow\/step01_mask\/character-shadowed\.kra:/);

  await t.test('reject a symbolic link to an external KRA', async t => {
    const outside = await mkdtemp(join(tmpdir(), 'kra-symlink-outside-'));
    t.after(() => rm(outside, { recursive: true, force: true }));
    const externalKra = join(outside, 'external.kra');
    await writeFile(externalKra, await testKra('#112233'));
    await rm(kraPath);
    if (!await linkFile(t, externalKra, kraPath)) return;
    await assert.rejects(assertRegularKraFile(kraPath, root), /符号链接/);
    await assert.rejects(modelVersion(root, model, 'v1'), /符号链接/);
  });
});

test('plan_body_nine_axis falls back to KRA mergedimage.png when sourceColor is omitted and rejects symlinked KRA', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-plan-kra-fallback-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const prepDir = join(root, 'body-nine-axis/step01_preparation');
  const bodyYDir = join(root, 'body-nine-axis/step02_body-y');
  const shadowDir = join(root, 'shadow/step01_mask');
  await Promise.all([
    mkdir(prepDir, { recursive: true }),
    mkdir(bodyYDir, { recursive: true }),
    mkdir(shadowDir, { recursive: true }),
  ]);

  const kraPath = join(shadowDir, kraFileNames.characterShadowed);
  await writeFile(kraPath, await testKra('#aa4422'));
  await writeFile(join(prepDir, 'source.json'), JSON.stringify({
    version: 1,
    document: kraTaskPaths.characterShadowed,
  }));
  await writeFile(join(bodyYDir, 'rig.json'), JSON.stringify({
    version: 1,
    framing: 'bust',
    pelvis: [8, 12],
    chest: [8, 6],
    neckBase: [8, 3],
    headPivot: [8, 2],
    assignments: {},
  }));

  const tool = createBodyPlanTool(root);
  const preview = await tool.execute({}, new AbortController().signal);
  assert.equal(preview.success, true);
  assert.equal(preview.contentItems.length, 2);
  const meta = JSON.parse((preview.contentItems[0] as { text: string }).text);
  assert.equal(meta.image.width, 16);
  assert.equal(meta.image.height, 16);

  await t.test('reject a symbolic link even if the KRA has a merged image', async t => {
    const outside = await mkdtemp(join(tmpdir(), 'body-plan-kra-outside-'));
    t.after(() => rm(outside, { recursive: true, force: true }));
    const externalKra = join(outside, 'external.kra');
    await writeFile(externalKra, await testKra('#00ff00'));
    await rm(kraPath);
    if (!await linkFile(t, externalKra, kraPath)) return;
    await assert.rejects(tool.execute({}, new AbortController().signal), /符号链接/);
  });
});
