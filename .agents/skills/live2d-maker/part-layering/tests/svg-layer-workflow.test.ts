import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import sharp from 'sharp';
import type { AgentDispatcher, AgentTask } from '../../shared/agents/dispatcher.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { toolDefinition } from '../../shared/harness/tool-config.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { blankPartition, editPartition, readPartition, traceAlpha } from '../../shared/part/layer-geometry.ts';
import { runSvgLayering } from '../../shared/part/svg-layer-workflow.ts';
import { svgLayerRoute, svgLayerRouteFile, svgLayerSession, usesSvgLayers } from '../../shared/part/svg-layer-route.ts';
import { groupStep } from '../../shared/part/part-steps.ts';
import { readStep } from '../../shared/step-chain.ts';
import { createPartReferenceTool } from '../../shared/tools/prepare_part_reference/index.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { fixture } from './layering-fixture.ts';

const box = (x: number, y: number, w: number, h: number) => ({ d: `M${x} ${y}h${w}v${h}h-${w}Z` });
const signal = new AbortController().signal;
async function call(task: AgentTask, name: string, args: unknown) {
  const tool = task.tools?.find(item => item.name === name);
  assert.ok(tool, name);
  const result = await tool.execute(args, signal);
  if (name === 'edit_part_svg' && args && typeof args === 'object' && 'preview' in args) {
    assert.ok(result.contentItems.some(item => item.type === 'inputImage'));
  }
  const item = result.contentItems.find(item => item.type === 'inputText');
  return item?.type === 'inputText' ? JSON.parse(item.text) : undefined;
}

function drawInputs(task: AgentTask) {
  const blocks = task.prompt.match(/^\{(?:\n[\s\S]*?^\})?$/gm);
  assert.equal(blocks?.length, 2);
  const [layer, priors] = blocks!.map(block => JSON.parse(block));
  return { layer: layer as { reference: string; groups: Array<{ id: string; extraction: string }> },
    priors: priors as Record<string, string[]> };
}

function generate(task: AgentTask, id: string, prompt: string) {
  const { layer } = drawInputs(task);
  const group = layer.groups.find(group => group.id === id);
  assert.ok(group);
  return call(task, 'imagegen', { prompt, input_images: [layer.reference], background: 'transparent', output_path: group.extraction });
}

test('透明边界描边保留轮廓内部的孔和分离岛', async () => {
  const canvas = { width: 15, height: 15 };
  const alpha = Buffer.alloc(canvas.width * canvas.height);
  for (let y = 1; y < 10; y++) for (let x = 1; x < 10; x++) {
    if (x >= 4 && x < 7 && y >= 4 && y < 7) continue;
    alpha[y * canvas.width + x] = 255;
  }
  alpha[10 * canvas.width + 10] = 255;
  alpha[12 * canvas.width + 12] = 255;
  const d = traceAlpha(alpha, canvas);
  const png = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"><path fill-rule="evenodd" d="${d}"/></svg>`);
  assert.deepEqual(await sharp(png).ensureAlpha().extractChannel('alpha').raw().toBuffer(), alpha);
});

test('贯穿线只修改 seed 一侧，跨过边界的端点不入选，外侧补形可以借用现有边界闭合', async () => {
  const canvas = { width: 40, height: 40 };
  const partition = await editPartition(blankPartition(canvas), { preserve: [box(9, 7, 20, 24)], regenerate: [box(18, 7, 4, 24)] }, canvas);
  await editPartition(partition, {
    erase: [{ d: 'M3 17H36', seed: [14, 12] }],
    regenerate: [{ d: 'M26 20H34V26H26', seed: [31, 23] }],
  }, canvas);
  const pixel = (x: number, y: number) => y * canvas.width + x;
  assert.equal(partition.preserve[pixel(14, 12)], 0);
  assert.equal(partition.preserve[pixel(14, 24)], 255);
  assert.equal(partition.regenerate[pixel(20, 12)], 0);
  assert.equal(partition.regenerate[pixel(20, 24)], 255);
  assert.equal(partition.regenerate[pixel(31, 23)], 255);
  assert.equal(partition.regenerate[pixel(26, 23)], 0);
  assert.equal(partition.regenerate[pixel(33, 29)], 0);
  const before = Buffer.from(partition.preserve);
  await assert.rejects(editPartition(partition, { erase: [{ d: 'M0 34H32', seed: [10, 36] }] }, canvas), /未与轮廓闭合/);
  assert.deepEqual(partition.preserve, before);
});

test('Agent 给出的开放 SVG 贝塞尔路径按曲线分隔选区', async () => {
  const canvas = { width: 40, height: 40 };
  const partition = await editPartition(blankPartition(canvas), { preserve: [box(5, 6, 30, 28)] }, canvas);
  await editPartition(partition, { erase: [{ d: 'M0 15Q20 33 40 15', seed: [20, 10] }] }, canvas);
  const pixel = (x: number, y: number) => y * canvas.width + x;
  assert.equal(partition.preserve[pixel(20, 21)], 0);
  assert.equal(partition.preserve[pixel(6, 21)], 255);
  assert.equal(partition.preserve[pixel(20, 27)], 255);
});

test('逐层角色复用会话和已付费提取，补形与擦除交付遮挡规划，重试只清理受影响分支', async t => {
  const f = await fixture(t), canvas = { width: 100, height: 100 };
  await writeFile(join(f.directory, svgLayerRouteFile), JSON.stringify({ route: svgLayerRoute }));
  assert.equal(usesSvgLayers(f.directory), true);
  const png = (x: number, width: number) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="${x}" y="16" width="${width}" height="50"/></svg>`)).png().toBuffer();
  const [fixtureImage, revisedImage] = await Promise.all([png(11, 62), png(15, 63)]);
  const expectedGuidance = ['Keep the torso between the collar and waist.', 'Keep only the torso, excluding both upper arms.'];
  let requests = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    assert.equal(request.contents[0].parts.length, 2);
    assert.equal(request.contents[0].parts[0].text, expectedGuidance[requests]);
    assert.deepEqual(Buffer.from(request.contents[0].parts[1].inlineData.data, 'base64'), await readFile(f.references.baseSubject));
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: (++requests === 1 ? fixtureImage : revisedImage).toString('base64') } }] } }] });
  });
  const environment = loadWorkflowEnvironment({ part_svg_layer_image_model: 'gemini-nano-banana-3',
    google_image_base_url: 'https://fixture.invalid/v1beta', google_image_api_key: 'fixture' }, f.directory);
  let sessions = 0, interrupt = true;
  const turns: [string, string][] = [];
  const bake = async (task: AgentTask, id: string, paths: unknown) => {
    await call(task, 'edit_part_svg', { groupId: id, ...(paths as object), preview: 'svg' });
    await call(task, 'edit_part_svg', { groupId: id, preview: 'blend' });
    if (id === 'body') await assert.rejects(call(task, 'submit_part_svg', { groupId: id, reuseExtraction: true }), /形体不同/);
    await call(task, 'submit_part_svg', { groupId: id });
  };
  const agents: Pick<AgentDispatcher, 'run' | 'createSession'> = {
    createSession(saved, options) {
      const id = saved ?? `thread-${++sessions}`;
      return { async close() {}, async run(task) {
        if (task.step === 'part_occlusion') return agents.run(task);
        await options?.onSessionStarted?.(id, 'codex');
        turns.push([task.name, id]);
        if (task.step === 'part_initial_groups') {
          assert.equal(task.prompt, stepKnowledge('part-layering', 'step08_initial')
            .render('main', {}, { taskRoot: dirname(f.directory) }));
          assert.deepEqual(task.tools?.map(tool => tool.name), ['view_bitmap', 'write_groups']);
          await call(task, 'write_groups', { groups: [{ name: 'body', groups: [], note: 'torso' }] });
        } else if (task.step === 'part_layer_groups') {
          const path = artifactPath(f.directory, 'body', 'completion');
          await call(task, 'preview_svg', { path, mode: 'svg' });
          await call(task, 'preview_svg', { path, mode: 'blend' });
          await call(task, 'submit_layer_groups', { parentId: 'body', note: 'split', children: [
            { name: 'torso', kind: 'part', note: 'base' },
            { name: 'seam', kind: 'part', note: 'short straight seam' },
            { name: 'lining', kind: 'part', note: 'extends beyond the parent under covering material',
              hiddenInReference: true, outOfParent: true },
          ] });
        } else if (task.name === '人物逐层 SVG-0') {
          if (task.resumeContext) {
            assert.ok(task.prompt.includes('body'));
            await bake(task, 'body', { regenerate: [box(74, 18, 8, 32)], erase: [box(20, 21, 5, 6)] });
            return { images: [], text: '', threadId: id };
          }
          if (interrupt) {
            await generate(task, 'body', expectedGuidance[0]);
            interrupt = false;
            throw new Error('fixture interrupted');
          }
          await call(task, 'trace_part_alpha', { groupId: 'body' });
          assert.equal(fetchMock.mock.callCount(), 1);
          const revised = await generate(task, 'body', expectedGuidance[1]);
          assert.deepEqual(await readFile(revised.savedPath), revisedImage);
          const current = join(groupStep(f.directory, 'body', 'outline').directory, 'workspace', 'extracted.png');
          assert.deepEqual(await readFile(current), fixtureImage);
          await call(task, 'trace_part_alpha', { groupId: 'body' });
          assert.deepEqual(await readFile(current), revisedImage);
        } else {
          await call(task, 'copy_parent_region', { groupId: 'body/torso', directReason: 'straight boundary across the parent', keep: [box(0, 0, 68, 100)] });
          await bake(task, 'body/torso', { erase: [box(32, 30, 2, 2)] });
          await assert.rejects(call(task, 'edit_part_svg', { groupId: 'body/seam', preserve: [box(54, 57, 6, 2)] }), /directReason/);
          await bake(task, 'body/seam', { directReason: 'short seam visible between straight edges',
            preserve: [box(54, 57, 6, 2)], regenerate: [box(60, 57, 3, 2)] });
          await assert.rejects(call(task, 'trace_part_alpha', { groupId: 'body/lining' }), /完全遮挡/);
          await bake(task, 'body/lining', { regenerate: [box(75, 42, 12, 20)] });
        }
        return { images: [], text: '', threadId: id };
      } };
    },
    async run(task) {
      assert.equal(task.step, 'part_occlusion');
      await call(task, 'preview_svg', { path: join(f.directory, 'preview.svg'), mode: 'blend' });
      const ids = ['body/torso', 'body/seam', 'body/lining'];
      const { candidate } = await call(task, 'propose_occlusion', { layers: ids.map((id, n) => ({ id, level: n, note: 'fixture' })) });
      await call(task, 'preview_svg', { path: candidate, mode: 'blend' });
      for (const id of ids) {
        await call(task, 'preview_svg', { path: artifactPath(f.directory, id, 'completion'), mode: 'blend' });
        await call(task, 'check_occlusion_part', { id, note: 'checked' });
      }
      await call(task, 'submit_occlusion', {});
      return { images: [], text: '' };
    },
  };
  await assert.rejects(runSvgLayering({ ...f, groups: null }, agents, environment), /fixture interrupted/);
  const drawThread = (await readStepSession(f.directory, svgLayerSession.draw))!.threadId;
  const initialThread = (await readStepSession(f.directory, svgLayerSession.initial))!.threadId;
  const final = await runSvgLayering({ ...f, groups: null }, agents, environment);
  const groupThread = (await readStepSession(f.directory, svgLayerSession.groups))!.threadId;
  assert.equal(final.status, 'completed');
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(sessions, 4); // Initial grouping, the two recurring roles, and final depth planning.
  assert.ok(turns.filter(([name]) => name.startsWith('人物逐层 SVG')).every(([, id]) => id === drawThread));
  assert.ok(turns.filter(([name]) => name.startsWith('人物逐层分组')).every(([, id]) => id === groupThread));
  assert.deepEqual(turns.find(([name]) => name === '首次分组识别'), ['首次分组识别', initialThread]);
  assert.notEqual(groupThread, initialThread);
  const body = await readPartition(artifactPath(f.directory, 'body', 'completion'), canvas);
  assert.ok(body.preserve[30 * 100 + 40] && body.regenerate[25 * 100 + 80]);
  assert.equal(body.preserve[22 * 100 + 22], 0);
  assert.equal((await readPartition(artifactPath(f.directory, 'body/lining', 'completion'), canvas)).regenerate[50 * 100 + 85], 255);
  assert.equal((await readStep(join(f.directory, 'step10_reduce'))).status, 'absent');
  assert.equal((await readStep(join(f.directory, 'step11_completion'))).status, 'absent');
  await applyStepAction({ name: basename(dirname(f.directory)), dir: dirname(dirname(f.directory)),
    section: 'part-layering', step: groupStep(f.directory, 'body/lining', 'outline').id, action: 'retry' });
  assert.equal((await readStep(groupStep(f.directory, 'body/torso', 'outline').directory)).status, 'completed');
  assert.equal((await readStep(join(f.directory, 'step13_merge'))).status, 'absent');
  assert.equal(await readStepSession(f.directory, svgLayerSession.draw), undefined);
});

test('专项先验单独注入，提交追踪稿可附 PNG 并保留父组拆分和终止部件直用', async t => {
  const f = await fixture(t);
  await writeFile(join(f.directory, svgLayerRouteFile), JSON.stringify({ route: svgLayerRoute }));
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="20" y="20" width="60" height="60"/></svg>')).png().toBuffer();
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).contents[0].parts[0].text);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] });
  });
  const environment = loadWorkflowEnvironment({ part_svg_layer_image_model: 'gemini-nano-banana-3',
    google_image_base_url: 'https://fixture.invalid/v1beta', google_image_api_key: 'fixture' }, f.directory);
  const prior = stepKnowledge('part-layering', 'step11_completion').files('main', 'face')
    .find(path => basename(path) === '9-正面遮挡补全.md')!;
  const childPrior = stepKnowledge('part-layering', 'step12_children').files('main', 'face')
    .find(path => basename(path) === '10-直属结构拆分.md')!;
  assert.ok(prior);
  const guidance = 'Complete the forehead and cheek contours under the bangs.';
  const otherGuidance = 'The visible green badge is partly behind the fold.';
  const agents: Pick<AgentDispatcher, 'run' | 'createSession'> = {
    createSession() {
      return { async close() {}, async run(task) {
        if (task.step === 'part_initial_groups') {
          await call(task, 'write_groups', { groups: [
            { name: 'face', groups: [], note: 'face' }, { name: 'badge', groups: [], note: 'badge' },
          ] });
        } else if (task.step === 'part_layer_groups') {
          assert.ok(task.prompt.includes(JSON.stringify(childPrior)));
          assert.equal((await call(task, 'read_part_prior', { path: childPrior })).path, childPrior);
          for (const id of ['face', 'badge']) {
            const path = artifactPath(f.directory, id, 'completion');
            await call(task, 'preview_svg', { path, mode: 'svg' });
            await call(task, 'preview_svg', { path, mode: 'blend' });
          }
          await Promise.all([
            call(task, 'submit_layer_groups', { parentId: 'face', note: 'facial structure',
              children: [{ name: 'ears', kind: 'group', note: 'ear pair' }] }),
            call(task, 'submit_layer_groups', { parentId: 'badge', note: 'terminal', children: [] }),
          ]);
        } else {
          assert.equal(task.step, 'part_svg_layer');
          const { layer, priors } = drawInputs(task);
          assert.deepEqual(Object.keys(priors), ['face']);
          assert.ok(priors.face.includes(prior));
          assert.ok(priors.face.every(path => dirname(path) === dirname(prior)));
          assert.ok(layer.groups.every(group => !Object.hasOwn(group, 'priorFiles')));
          const tool = task.tools?.find(tool => tool.name === 'imagegen');
          assert.deepEqual(tool?.inputSchema, toolDefinition('imagegen').inputSchema);
          const facts = await call(task, 'read_part_prior', { path: prior });
          assert.equal(facts.path, prior);
          await assert.rejects(call(task, 'read_part_prior', { path: childPrior }), /当前层/);
          await generate(task, 'face', guidance);
          const { path: draft } = await call(task, 'trace_part_alpha', { groupId: 'face', alignment: { x: 4, y: 1, scale: 0.9 } });
          await call(task, 'preview_svg', { path: draft, mode: 'svg' });
          await call(task, 'preview_svg', { path: draft, mode: 'blend' });
          const savedPath = join(groupStep(f.directory, 'face', 'outline').directory, 'workspace', 'extracted.png');
          await writeFile(savedPath, Buffer.concat([png, Buffer.from('changed after tracing')]));
          await assert.rejects(call(task, 'submit_part_svg', { groupId: 'face', reuseExtraction: true }), /追踪后发生变化/);
          await writeFile(savedPath, png);
          const face = await call(task, 'submit_part_svg', { groupId: 'face', reuseExtraction: true });
          assert.equal(face.path, artifactPath(f.directory, 'face', 'completion'));
          assert.equal(face.reuseImagePath, savedPath);
          assert.deepEqual(await readFile(face.path), await readFile(draft));
          await generate(task, 'badge', otherGuidance);
          const { path } = await call(task, 'trace_part_alpha', { groupId: 'badge' });
          await call(task, 'preview_svg', { path, mode: 'svg' });
          await call(task, 'preview_svg', { path, mode: 'blend' });
          const badge = await call(task, 'submit_part_svg', { groupId: 'badge', reuseExtraction: true });
          assert.deepEqual(await readFile(badge.reuseImagePath), png);
        }
        return { images: [], text: '' };
      } };
    },
    async run() { throw new Error('测试停在逐层制作'); },
  };
  await runSvgLayering({ ...f, groups: null, range: { from: 8, to: 9 } }, agents, environment);
  assert.deepEqual(sent, [guidance, otherGuidance]);
  const tool = createPartReferenceTool({ directory: f.directory, parts: join(f.directory, 'parts') }, f.references.baseSubject);
  const prepare = () => call({ tools: [tool] } as AgentTask, 'prepare_part_reference',
    { part_id: 'face', output_dir: join(f.directory, 'workspace') });
  const reuse = await prepare();
  assert.deepEqual(reuse.reusePlacement, [4, 1, 90, 90]);
  assert.deepEqual(await readFile(reuse.reuseImagePath), png);
  assert.equal(reuse.referencePath, undefined);
  await writeFile(reuse.reuseImagePath, Buffer.concat([png, Buffer.from('changed')]));
  const fallback = await prepare();
  assert.equal(typeof fallback.referencePath, 'string');
  assert.equal(typeof fallback.controlPath, 'string');
  assert.equal(fallback.reuseImagePath, undefined);
  const afterGrouping = await runSvgLayering({ ...f, groups: null, range: { from: 12, to: 12 } }, agents, environment);
  assert.deepEqual(afterGrouping.groups.find(group => group.id === 'face')?.groups.map(group => group.id), ['face/ears']);
  const badge = await call({ tools: [tool] } as AgentTask, 'prepare_part_reference',
    { part_id: 'badge', output_dir: join(f.directory, 'workspace') });
  assert.deepEqual(badge.reusePlacement, [0, 0, 100, 100]);
  assert.deepEqual(await readFile(badge.reuseImagePath), png);
});
