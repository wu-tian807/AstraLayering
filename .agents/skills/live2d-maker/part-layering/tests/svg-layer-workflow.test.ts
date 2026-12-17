import { workspaceKey } from '../../shared/run-layout.ts';
import { mockRequest } from '../../shared/tests/managed-task.ts';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import sharp from 'sharp';
import type { AgentDispatcher, AgentTask } from '../../shared/agents/dispatcher.ts';
import { readRoleSession } from '../../shared/tests/isolated.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { toolDefinition } from '../../shared/harness/tool-config.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { writeAtomic } from '../../shared/part/groups.ts';
import { blankPartition, editPartition, readPartition, traceAlpha } from '../../shared/part/layer-geometry.ts';
import { runSvgLayering } from '../../shared/tests/isolated.ts';
import { groupStep, readStepTree, reconcileLayer } from '../../shared/part/part-steps.ts';
import { missingDeliveries, stepDeliveries } from '../../shared/step-deliveries.ts';
import { readStep } from '../../shared/step-chain.ts';
import { createPartReferenceTool } from '../../shared/tools/prepare_part_reference/index.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { fixture, layerInputs, submitDepth } from './layering-fixture.ts';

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

function generate(task: AgentTask, id: string, prompt: string) {
  const layer = layerInputs(task);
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
  const environment = loadWorkflowEnvironment({ part_outline_image_model: 'gemini-nano-banana-3',
    google_image_base_url: 'https://fixture.invalid/v1beta', google_image_api_key: 'fixture' }, f.directory);
  const outline = stepKnowledge('part-layering', 'step09_outline');
  const shoulderBoard = outline.reference('shoulder/arm-body-joint.png');
  const assertResumeContext = (task: AgentTask, depth: string) => {
    const [initial] = outline.rounds('main');
    assert.equal(task.resumeContext, outline.render('main', {
      width: '100', height: '100', layer_depth: depth, layer_todo: '', layer_groups: '',
    }, { taskRoot: dirname(f.directory), round: initial }));
    assert.ok(!task.resumeContext?.includes(shoulderBoard));
  };
  let sessions = 0, interrupt = true;
  const turns: [string, string][] = [];
  const bake = async (task: AgentTask, id: string, paths: unknown, hidden = false) => {
    await call(task, 'edit_part_svg', { groupId: id, ...(paths as object), preview: 'svg' });
    await call(task, 'edit_part_svg', { groupId: id, preview: 'blend' });
    if (!hidden) {
      await assert.rejects(call(task, 'submit_part_svg', { groupId: id }), /edge/);
      await call(task, 'edit_part_svg', { groupId: id, preview: 'edge' });
    }
    if (id === 'body') await assert.rejects(call(task, 'submit_part_svg', { groupId: id, reuseExtraction: true }), /形体不同/);
    await call(task, 'submit_part_svg', { groupId: id });
  };
  const agents: Pick<AgentDispatcher, 'createSession'> = {
    createSession(saved, options) {
      const id = saved ?? `thread-${++sessions}`;
      return { async close() {}, async run(task) {
        await mockRequest(task, id);
        turns.push([task.name, id]);
        if (task.step === 'part_occlusion') await submitDepth(task, f.directory);
        else if (task.step === 'part_initial_groups') {
          assert.equal(task.prompt, stepKnowledge('part-layering', 'step08_initial')
            .render('main', {}, { taskRoot: dirname(f.directory) }));
          assert.deepEqual(task.tools?.map(tool => tool.name), ['view_bitmap', 'write_groups']);
          await call(task, 'write_groups', { groups: [{ name: 'body', groups: [], note: 'torso' }] });
        } else if (task.step === 'part_children') {
          const path = artifactPath(f.directory, 'body', 'completion');
          await call(task, 'preview_svg', { path, mode: 'svg' });
          await call(task, 'preview_svg', { path, mode: 'blend' });
          await call(task, 'submit_layer_groups', { parentId: 'body', note: 'split', children: [
            { name: 'torso', kind: 'part', note: 'base' },
            { name: 'seam', kind: 'part', note: 'short straight seam' },
            { name: 'lining', kind: 'part', note: 'extends beyond the parent under covering material',
              hiddenInReference: true, outOfParent: true },
          ] });
        } else if (task.name === '分层SVG制作-depth01') {
          if (interrupt) {
            await generate(task, 'body', expectedGuidance[0]);
            interrupt = false;
            throw new Error('fixture interrupted');
          }
          assertResumeContext(task, '01');
          assert.equal(task.prompt.split(shoulderBoard).length - 1, 1);
          await call(task, 'trace_part_alpha', { groupId: 'body' });
          assert.equal(fetchMock.mock.callCount(), 1);
          const revised = await generate(task, 'body', expectedGuidance[1]);
          assert.deepEqual(await readFile(revised.savedPath), revisedImage);
          const current = join(f.references.directory, workspaceKey(task.assignment!), 'parts/body/extracted.png');
          assert.deepEqual(await readFile(current), fixtureImage);
          await call(task, 'trace_part_alpha', { groupId: 'body' });
          assert.deepEqual(await readFile(current), revisedImage);
          const staleImage = artifactPath(f.directory, 'body', 'image');
          await writeAtomic(staleImage, fixtureImage);
          await bake(task, 'body', { regenerate: [box(74, 18, 8, 32)], erase: [box(20, 21, 5, 6)] });
        } else {
          assert.equal(task.resumeContext, undefined);
          assert.ok(!task.prompt.includes(shoulderBoard));
          await call(task, 'copy_parent_region', { groupId: 'body/torso', directReason: 'straight boundary across the parent', keep: [box(0, 0, 68, 100)] });
          await bake(task, 'body/torso', { erase: [box(32, 30, 2, 2)] });
          await assert.rejects(call(task, 'edit_part_svg', { groupId: 'body/seam', preserve: [box(54, 57, 6, 2)] }), /directReason/);
          await bake(task, 'body/seam', { directReason: 'short seam visible between straight edges',
            preserve: [box(54, 57, 6, 2)], regenerate: [box(60, 57, 3, 2)] });
          await assert.rejects(call(task, 'trace_part_alpha', { groupId: 'body/lining' }), /完全遮挡/);
          await bake(task, 'body/lining', { regenerate: [box(75, 42, 12, 20)] }, true);
        }
        return { images: [], text: '', threadId: id };
      } };
    },
  };
  await assert.rejects(runSvgLayering({ ...f, groups: null }, agents, environment), /fixture interrupted/);
  const drawThread = (await readRoleSession(f.directory, 'draw'))!.threadId;
  const initialThread = (await readRoleSession(f.directory, 'initial'))!.threadId;
  const final = await runSvgLayering({ ...f, groups: null }, agents, environment);
  const drawDepth2Thread = (await readRoleSession(f.directory, 'draw', 'depth02'))!.threadId;
  const groupThread = (await readRoleSession(f.directory, 'groups'))!.threadId;
  assert.equal(final.status, 'completed');
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(sessions, 5); // Initial grouping, per-depth draw agents, recurring groups role, and final depth planning.
  assert.notEqual(drawDepth2Thread, drawThread);
  assert.ok(turns.filter(([name]) => name === '分层SVG制作-depth01').every(([, id]) => id === drawThread));
  assert.ok(turns.filter(([name]) => name === '分层SVG制作-depth02').every(([, id]) => id === drawDepth2Thread));
  assert.ok(turns.filter(([name]) => name.startsWith('逐层结构拆分')).every(([, id]) => id === groupThread));
  assert.deepEqual(turns.find(([name]) => name === '首次分组识别'), ['首次分组识别', initialThread]);
  assert.notEqual(groupThread, initialThread);
  await assert.rejects(readFile(artifactPath(f.directory, 'body', 'image')), { code: 'ENOENT' });
  const body = await readPartition(artifactPath(f.directory, 'body', 'completion'), canvas);
  assert.ok(body.preserve[30 * 100 + 40] && body.regenerate[25 * 100 + 80]);
  assert.equal(body.preserve[22 * 100 + 22], 0);
  assert.equal((await readPartition(artifactPath(f.directory, 'body/lining', 'completion'), canvas)).regenerate[50 * 100 + 85], 255);
  assert.equal((await readStep(join(f.directory, 'step10_reduce'))).status, 'absent');
  assert.equal((await readStep(join(f.directory, 'step11_completion'))).status, 'absent');
  stubHistoryReader(t);
  const task = await managedTask(dirname(f.directory));
  const targets = ['body/lining', 'body/torso'];
  await applyStepAction({ name: basename(dirname(f.directory)), dir: dirname(dirname(f.directory)),
    section: 'part-layering', step: groupStep(f.directory, 'body/lining', 'outline').id, action: 'retry' });
  await assert.rejects(readFile(artifactPath(f.directory, targets[0], 'completion')), {code:'ENOENT'});
  assert.ok(await readFile(artifactPath(f.directory, targets[1], 'completion')));
  await assert.rejects(readFile(join(dirname(f.directory),'preview.svg')), {code:'ENOENT'});
});

test('提交追踪稿时发布画布对齐 PNG，参考图只依赖正式 SVG', async t => {
  const f = await fixture(t), canvas = { width: 100, height: 100 };
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="20" y="20" width="60" height="60"/></svg>')).png().toBuffer();
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).contents[0].parts[0].text);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] });
  });
  const environment = loadWorkflowEnvironment({ part_outline_image_model: 'gemini-nano-banana-3',
    google_image_base_url: 'https://fixture.invalid/v1beta', google_image_api_key: 'fixture' }, f.directory);
  const outline = stepKnowledge('part-layering', 'step09_outline');
  const children = stepKnowledge('part-layering', 'step12_children');
  const facePrior = (await readFile(join(children.directory, 'prompts/priors/face.md'), 'utf8')).trim();
  const hairBoard = children.reference('hair/01-发区组织与前侧发拆分-Milly.png');
  const guidance = 'Complete the forehead and cheek contours under the bangs.';
  const otherGuidance = 'The visible green badge is partly behind the fold.';
  const agents: Pick<AgentDispatcher, 'createSession'> = {
    createSession() {
      return { async close() {}, async run(task) {
        if (task.step === 'part_initial_groups') {
          await call(task, 'write_groups', { groups: [
            { name: 'face', groups: [], note: 'face' }, { name: 'badge', groups: [], note: 'badge' },
          ] });
        } else if (task.step === 'part_children') {
          assert.equal(task.prompt.split(facePrior).length - 1, 1);
          assert.ok(!task.prompt.includes(hairBoard));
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
          assert.equal(task.step, 'part_outline');
          assert.ok(task.prompt.includes(outline.reference('face/complete-faces.png')));
          assert.ok(!task.tools?.some(tool => tool.name === 'read_part_prior'));
          const tool = task.tools?.find(tool => tool.name === 'imagegen');
          assert.deepEqual(tool?.inputSchema, toolDefinition('imagegen').inputSchema);
          assert.equal((await readStep(join(f.directory, 'step09_outline/depth01'))).status, 'running');
          await generate(task, 'face', guidance);
          const { path: draft } = await call(task, 'trace_part_alpha', { groupId: 'face', alignment: { x: 4, y: 1, scale: 0.9 } });
          await call(task, 'preview_svg', { path: draft, mode: 'svg' });
          await call(task, 'preview_svg', { path: draft, mode: 'blend' });
          await call(task, 'preview_svg', { path: draft, mode: 'edge' });
          const savedPath = join(f.references.directory, workspaceKey(task.assignment!), 'parts/face/extracted.png');
          await writeFile(savedPath, Buffer.concat([png, Buffer.from('changed after tracing')]));
          await assert.rejects(call(task, 'submit_part_svg', { groupId: 'face', reuseExtraction: true }), /追踪后发生变化/);
          await writeFile(savedPath, png);
          const face = await call(task, 'submit_part_svg', { groupId: 'face', reuseExtraction: true });
          assert.equal(face.path, artifactPath(f.directory, 'face', 'completion'));
          assert.equal(face.reuseExtraction, true);
          assert.equal(face.reuseImagePath, artifactPath(f.directory, 'face', 'image'));
          const { data, info } = await sharp(face.reuseImagePath).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
          assert.deepEqual([info.width, info.height], [100, 100]);
          assert.equal(data[25 * 100 + 25], 255);
          assert.equal(data[25 * 100 + 18], 0);
          assert.deepEqual(await readFile(face.path), await readFile(draft));
          await generate(task, 'badge', otherGuidance);
          const { path } = await call(task, 'trace_part_alpha', { groupId: 'badge' });
          await call(task, 'preview_svg', { path, mode: 'svg' });
          await call(task, 'preview_svg', { path, mode: 'blend' });
          await call(task, 'preview_svg', { path, mode: 'edge' });
          const badge = await call(task, 'submit_part_svg', { groupId: 'badge', reuseExtraction: true });
          assert.deepEqual(await readFile(badge.reuseImagePath), png);
        }
        return { images: [], text: '' };
      } };
    },
  };
  await runSvgLayering({ ...f, groups: null, range: { from: 8, to: 9 } }, agents, environment);
  assert.deepEqual(sent, [guidance, otherGuidance]);
  const tool = createPartReferenceTool({ directory: f.directory, parts: join(f.references.directory, 'parts/character') }, f.references.baseSubject);
  const prepare = (name: string) => call({ tools: [tool] } as AgentTask, 'prepare_part_reference',
    { part_id: 'face', output_dir: join(f.directory, 'workspace', name) });
  const reference = await prepare('reused');
  assert.deepEqual(Object.keys(reference).sort(), ['canvas', 'controlPath', 'crop', 'part_id', 'placement', 'referencePath']);
  const published = artifactPath(f.directory, 'face', 'image');
  for (const path of [reference.referencePath, reference.controlPath]) assert.equal((await sharp(path).metadata()).format, 'png');
  const step = groupStep(f.directory, 'face', 'outline');
  const formal = artifactPath(f.directory, 'face', 'completion');
  await assert.rejects(readdir(step.directory), { code: 'ENOENT' });
  assert.deepEqual(await stepDeliveries(f.directory, 'part-layering', step.id), [formal]);
  assert.deepEqual(await missingDeliveries(f.directory, 'part-layering', step.id), []);
  await writeFile(published, await sharp({ create: { ...canvas, channels: 3, background: 'white' } }).png().toBuffer());
  await assert.rejects(runSvgLayering({ ...f, groups: null, range: { from: 9, to: 9 } }, agents, environment), /请对该步骤重试/);
  await rm(published);
  assert.deepEqual(await missingDeliveries(f.directory, 'part-layering', step.id), []);
  assert.deepEqual(await reconcileLayer(f.directory, 'face', canvas), { status: 'completed', complete: true });
  const tree = await readStepTree(f.directory, new Map());
  assert.deepEqual((tree.groups.find((group: any) => group.id === 'face') as { steps: object }).steps,
    { outline: { status: 'completed', output: { path: formal } }, children: { status: 'pending' } });
  const redraw = await prepare('redraw');
  assert.deepEqual(await readFile(redraw.referencePath), await readFile(reference.referencePath));
  assert.deepEqual(await readFile(redraw.controlPath), await readFile(reference.controlPath));
  const svg = await readFile(formal, 'utf8');
  await writeFile(formal, svg.replace('data-group-path="face"', 'data-group-path="badge"'));
  await assert.rejects(reconcileLayer(f.directory, 'face', canvas), /请对该步骤重试/);
  await rm(formal);
  assert.deepEqual(await missingDeliveries(f.directory, 'part-layering', step.id), [formal]);
  await assert.rejects(reconcileLayer(f.directory, 'face', canvas), /请对该步骤重试/);
  await writeFile(formal, svg);
  const afterGrouping = await runSvgLayering({ ...f, groups: null, range: { from: 12, to: 12 } }, agents, environment);
  assert.deepEqual(afterGrouping.groups.find(group => group.id === 'face')?.groups.map(group => group.id), ['face/ears']);
  assert.deepEqual(await readFile(artifactPath(f.directory, 'badge', 'image')), png);
});

test('原生图片只接收已经登记的 PNG，每张只归一个部件', async t => {
  const f = await fixture(t);
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="20" y="20" width="60" height="60"/></svg>')).png().toBuffer();
  const native = join(f.directory, 'native.png'), other = join(f.directory, 'other.png');
  await Promise.all([writeFile(native, png), writeFile(other, png)]);
  const environment = loadWorkflowEnvironment({
    part_draw_agent_model: 'gemini-4-argon-high', part_outline_image_model: 'agy-native',
  }, f.directory);
  const agents: Pick<AgentDispatcher, 'createSession'> = {
    createSession() {
      return { async close() {}, async run(task) {
        if (task.step === 'part_initial_groups') {
          await call(task, 'write_groups', { groups: [
            { name: 'face', groups: [], note: 'face' }, { name: 'badge', groups: [], note: 'badge' },
          ] });
        } else {
          assert.equal(task.step, 'part_outline');
          assert.ok(!task.tools?.some(tool => tool.name === 'imagegen'));
          await assert.rejects(call(task, 'trace_part_alpha', { groupId: 'face', imagePath: native }), /此轮原生生图/);
          for (const [id, imagePath] of [['face', native], ['badge', other]]) {
            await task.onImageSaved?.({ savedPath: imagePath });
            if (id === 'badge') await assert.rejects(call(task, 'trace_part_alpha', { groupId: id, imagePath: native }), /其他部件/);
            const { path } = await call(task, 'trace_part_alpha', { groupId: id, imagePath });
            for (const mode of ['svg', 'blend', 'edge']) await call(task, 'preview_svg', { path, mode });
            const approval = await call(task, 'submit_part_svg', { groupId: id, reuseExtraction: true });
            assert.deepEqual(await readFile(approval.reuseImagePath), png);
          }
        }
        return { images: [], text: '' };
      } };
    },
  };
  await runSvgLayering({ ...f, groups: null, range: { from: 8, to: 9 } }, agents, environment);
});

test('局部裁剪提取按 crop 自动回贴原画布，纯 erase 清理可复用并裁净透明图，下层按父组拆批执行', async t => {
  const f = await fixture(t), canvas = { width: 100, height: 100 };
  const cropPng = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect x="16" y="16" width="48" height="48" fill="#d46"/></svg>')).png().toBuffer();
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{ content: { parts: [{ inlineData: { data: cropPng.toString('base64') } }] } }],
  }));
  const environment = loadWorkflowEnvironment({ part_outline_image_model: 'gemini-nano-banana-3',
    google_image_base_url: 'https://fixture.invalid/v1beta', google_image_api_key: 'fixture' }, f.directory);
  const outlineBatches: { name: string; todo: string[]; threadId: string }[] = [];
  let threadSeq = 0;
  const agents: Pick<AgentDispatcher, 'createSession'> = {
    createSession(saved, options) {
      const threadId = saved ?? `scoped-thread-${++threadSeq}`;
      return { async close() {}, async run(task) {
        await mockRequest(task, threadId);
        if (task.step === 'part_initial_groups') {
          await call(task, 'write_groups', { groups: [
            { name: 'arms', groups: [], note: 'arms' }, { name: 'legs', groups: [], note: 'legs' },
          ] });
        } else if (task.step === 'part_children') {
          for (const { id } of layerInputs(task).groups) {
            const path = artifactPath(f.directory, id, 'completion');
            await call(task, 'preview_svg', { path, mode: 'svg' });
            await call(task, 'preview_svg', { path, mode: 'blend' });
            await call(task, 'submit_layer_groups', { parentId: id, note: 'split', children: [
              { name: `${id}_a`, kind: 'part', note: 'part a' },
              { name: `${id}_b`, kind: 'part', note: 'part b' },
            ] });
          }
        } else if (task.step === 'part_outline') {
          const inputs = layerInputs(task);
          outlineBatches.push({ name: task.name, todo: inputs.todo, threadId });
          for (const id of inputs.todo) {
            if (id === 'arms/arms_a') {
              await generate(task, id, 'Extract local cropped part.');
              await assert.rejects(call(task, 'trace_part_alpha', { groupId: id, crop: [20, 20, 40, 40], alignment: { x: 0, y: 0, scale: 1 } }), /二选一/);
              await assert.rejects(call(task, 'trace_part_alpha', { groupId: id, crop: [20, 20, 60, 20] }), /宽高比/);
              const traced = await call(task, 'trace_part_alpha', { groupId: id, crop: [20, 20, 40, 40] });
              // Erase a corner inside the 40x40 crop (mapped to [28..52, 28..52] on 100x100 canvas)
              await call(task, 'edit_part_svg', { groupId: id, erase: [box(28, 28, 8, 8)], preview: 'svg' });
              await call(task, 'preview_svg', { path: traced.path, mode: 'edge' });
              const submitted = await call(task, 'submit_part_svg', { groupId: id, reuseExtraction: true });
              assert.equal(submitted.reuseExtraction, true);
              const { data, info } = await sharp(submitted.reuseImagePath).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
              assert.deepEqual([info.width, info.height], [canvas.width, canvas.height]);
              assert.equal(data[30 * 100 + 30], 0); // erased region is masked transparent
              assert.equal(data[44 * 100 + 44], 255); // preserved region inside crop remains opaque
              assert.equal(data[10 * 100 + 10], 0); // outside crop remains transparent
            } else {
              await call(task, 'edit_part_svg', { groupId: id, preserve: [box(10, 10, 80, 80)], directReason: 'fixture', preview: 'svg' });
              await call(task, 'edit_part_svg', { groupId: id, preview: 'edge' });
              await call(task, 'submit_part_svg', { groupId: id });
            }
          }
        }
        return { images: [], text: '', threadId };
      } };
    },
  };
  await runSvgLayering({ ...f, groups: null, range: { from: 8, to: 12 }, maxDepth: 2, maxRecursiveCounts: 1 }, agents, environment);
  assert.equal(outlineBatches[0].name, '分层SVG制作-depth01');
  assert.deepEqual(outlineBatches.map(({ name, todo }) => ({ name, todo })).sort((a, b) => a.name.localeCompare(b.name)), [
    { name: '分层SVG制作-depth01', todo: ['arms', 'legs'] },
    { name: '分层SVG制作-depth02-arms', todo: ['arms/arms_a', 'arms/arms_b'] },
    { name: '分层SVG制作-depth02-legs', todo: ['legs/legs_a', 'legs/legs_b'] },
  ]);
  // Concurrent roots have independent sessions and clear on retry.
  assert.equal(new Set(outlineBatches.map(b => b.threadId)).size, 3);
  assert.ok((await readRoleSession(f.directory, 'draw', 'depth02-arms'))?.threadId);
  assert.ok((await readRoleSession(f.directory, 'draw', 'depth02-legs'))?.threadId);
  stubHistoryReader(t);
  const task = await managedTask(dirname(f.directory));
  const targets = ['arms/arms_a', 'legs/legs_a'];
  await applyStepAction({ name: basename(dirname(f.directory)), dir: dirname(dirname(f.directory)),
    section: 'part-layering', step: groupStep(f.directory, 'arms/arms_a', 'outline').id, action: 'retry' });
  await assert.rejects(readFile(artifactPath(f.directory, targets[0], 'completion')), {code:'ENOENT'});
  assert.ok(await readFile(artifactPath(f.directory, targets[1], 'completion')));
  await assert.rejects(readFile(join(dirname(f.directory),'preview.svg')), {code:'ENOENT'});
});
