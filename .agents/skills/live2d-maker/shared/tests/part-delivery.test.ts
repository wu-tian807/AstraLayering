import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { fixture as clothing } from '../../clothing-part-layering/tests/layering-fixture.ts';
import {
  callTool, fakeResult, fixture as character, layerInputs, runFixture, seedGeometry, seedInitialGroups,
  shape, signal, submitDepth, submitDraft, submitSplit, workingTurn,
} from '../../part-layering/tests/layering-fixture.ts';
import { artifactPath, partPath, readJson } from '../part/artifact-facts.ts';
import { normalizeGroups, writeAtomic } from '../part/groups.ts';
import { editPartition, readPartition } from '../part/layer-geometry.ts';
import { mergePartSvgs } from '../part/merge-svg.ts';
import { readOcclusionPlan, restoreOcclusionPlan } from '../part/occlusion-plan.ts';
import { readOutline, validateOutline } from '../part/outline.ts';
import { reconcileLayer } from '../part/part-steps.ts';
import { saveSvgChildren } from '../part/svg-layer-agents.ts';
import { createStructureTools } from '../raster/structure-tools.ts';
import { createPartReferenceTool } from '../tools/prepare_part_reference/index.ts';
import { createSvgPreviewTool } from '../tools/preview_svg/index.ts';
import { renderSvgAlpha, renderSvgCropAlpha } from '../tools/svg-render.ts';
import { managedTask } from './managed-task.ts';

const canvas = { width: 100, height: 100 };
const outline = { range: { from: 9, to: 9 } };

for (const [name, fixture] of [['人物', character], ['服装', clothing]] as const) {
  test(name + '的遮挡候选须匹配规划输入，已提交的结果可由绘制工具更新并复用', async t => {
    const f = await fixture(t), { directory } = f;
    await runFixture(f, workingTurn(directory, { roots: [{ id: 'front' }, { id: 'back' }] }));
    const path = partPath(directory, 'occlusion'), original = await readFile(path);
    const { groups } = await readJson(partPath(directory, 'groups'));
    groups[0].note = '补充绘制阶段确认的细节';
    const [edit] = createStructureTools({ directory, parts: partPath(directory, 'parts') });
    await edit.execute({ groups }, signal);
    const context = { ...f, groups: normalizeGroups(groups), preview: { path: partPath(directory, 'preview') } };
    await assert.rejects(readOcclusionPlan(context), /指纹/);
    assert.equal(await restoreOcclusionPlan(context), undefined);
    const reopen = () => runFixture(f, async () => assert.fail('不能重跑已完成的规划'));
    assert.equal((await reopen()).status, 'completed');
    assert.deepEqual(await readFile(path), original);
    const broken = await readJson(path);
    broken.layers.pop();
    await writeAtomic(path, JSON.stringify(broken));
    await assert.rejects(reopen(), /终止 part/);
  });

  test(name + '的父子轮廓在工具、轮末直接写入、恢复时同判，仅返修错误节点', async t => {
    const f = await fixture(t), { directory } = f;
    await seedInitialGroups(directory, [{ id: 'top' }]);
    await seedGeometry(directory, 'top', shape('top', 20, 80));
    const child = 'top/front', other = 'top/ribbon';
    await saveSvgChildren(directory, 'top', [
      { id: child, kind: 'part' }, { id: other, kind: 'part' },
    ], 'split');
    const path = artifactPath(directory, child, 'completion'), ribbon = artifactPath(directory, other, 'completion');
    const bad = shape(child), good = shape(child, 30, 70);
    let runs = 0, session: string | undefined, draft = '';
    const result = await runFixture(f, async task => {
      runs++;
      if (runs === 1) {
        session = task.assignment!.sessionId;
        const entries = layerInputs(task).groups;
        draft = entries.find(g => g.id === child)!.draft;
        const otherDraft = entries.find(g => g.id === other)!.draft;
        await writeAtomic(otherDraft, shape(other));
        await callTool(task, 'submit_part_svg', { groupId: other, outOfParent: true });
        assert.equal(await readFile(otherDraft, 'utf8'), shape(other));
        assert.match(await readFile(ribbon, 'utf8'), /<svg [^>]*data-out-of-parent="true"/);
        const stale = bad.replace('<svg ', "<svg data-out-of-parent='true' ");
        await writeAtomic(draft, stale);
        await assert.rejects(callTool(task, 'submit_part_svg', { groupId: child, outOfParent: 'true' }), /outOfParent/);
        await assert.rejects(callTool(task, 'submit_part_svg', { groupId: child }), /超出父轮廓.+outsideBox/);
        await assert.rejects(callTool(task, 'submit_part_svg', { groupId: child, outOfParent: false }), /超出父轮廓/);
        assert.equal(await readFile(draft, 'utf8'), stale);
        await assert.rejects(readFile(path), { code: 'ENOENT' });
        await callTool(task, 'submit_part_svg', { groupId: child, outOfParent: true });
        assert.equal((await reconcileLayer(directory, child, canvas)).complete, true);
        await writeAtomic(path, bad);
        await assert.rejects(reconcileLayer(directory, child, canvas), /超出父轮廓/);
      } else {
        assert.equal(task.assignment!.sessionId, session);
        assert.match(task.prompt, /top\/front/);
        await assert.rejects(callTool(task, 'submit_part_svg', { groupId: other }));
        await writeAtomic(draft, good);
        await callTool(task, 'submit_part_svg', { groupId: child });
      }
      return fakeResult;
    }, outline);
    assert.equal(runs, 2);
    assert.equal(await readFile(path, 'utf8'), good);
    assert.ok(result.groups[0].groups.every(g => !('outOfParent' in g)));
    assert.ok(result.groups[0].groups.every(g => g.steps.outline.status === 'completed'));
    assert.equal((await reconcileLayer(directory, other, canvas)).complete, true);
    const sibling = await readFile(ribbon);
    await runFixture(f, async () => assert.fail('已通过的部件无需再画'), outline);
    assert.deepEqual(await readFile(ribbon), sibling);
    const step = await (await managedTask(f.references.directory)).execution(f.profile.id + '/step09_outline/depth02');
    assert.equal(step.units[0].repairsUsed, 1);
  });

  test(name + '的越界声明仅认当前正式 SVG 的根属性，原分组字段和父件声明均不授权', async t => {
    const { directory } = await fixture(t);
    const id = 'top/front', path = artifactPath(directory, id, 'completion');
    const group = { id, outOfParent: true };
    const marked = (svg: string) => svg.replace('<svg ', "<svg data-out-of-parent='true' ");
    await writeAtomic(artifactPath(directory, 'top', 'completion'), marked(shape('top', 20, 80)));
    const bad = shape(id);
    for (const svg of [bad, bad.replace('<g ', '<g data-out-of-parent="true" '),
      '<!-- data-out-of-parent="true" -->' + bad, bad.replace('<svg ', '<svg data-out-of-parent="false" ')]) {
      await writeAtomic(path, svg);
      await assert.rejects(readOutline(directory, group, canvas), /超出父轮廓/);
    }
    await writeAtomic(path, marked(bad));
    assert.equal(await readOutline(directory, { id }, canvas), path);
    await writeAtomic(path, marked(shape('top/wrong')));
    await assert.rejects(readOutline(directory, group, canvas), /data-group-path/);
    await writeAtomic(path, marked(bad.replace('<path ', '<path data-region="preserve" ')));
    await assert.rejects(readOutline(directory, { id, hiddenInReference: true }, canvas), /完全遮挡/);
  });
}

test('缺件与非法文件共享两轮返修，第三次仍失败不发布，工具错误不占次数', async t => {
  const f = await character(t), id = 'face';
  await seedInitialGroups(f.directory, [{ id }]);
  const path = artifactPath(f.directory, id, 'completion');
  let calls = 0;
  await assert.rejects(runFixture(f, async task => {
    calls++;
    await assert.rejects(callTool(task, 'submit_part_svg', { groupId: 'bogus' }));
    await submitDraft(task, f.directory, id);
    if (calls === 2) await rm(path);
    else await writeAtomic(path, shape('wrong'));
    return fakeResult;
  }, outline), error => {
    assert.equal((error as { details?: { repairs?: number } }).details?.repairs, 2);
    return true;
  });
  assert.equal(calls, 3);
  const service = await managedTask(f.references.directory);
  const step = await service.execution(f.profile.id + '/step09_outline/depth01');
  assert.notEqual(step.state, 'completed');
  assert.equal(await service.history.find(step.executionId, step.dir), undefined);
});

test('分组与遮挡提交后以正式文件为准，同一会话可补交并保留同层成功记录', async t => {
  const f = await character(t);
  const groups = partPath(f.directory, 'groups'), plan = partPath(f.directory, 'occlusion');
  const calls = new Map<string, number>();
  const normal = workingTurn(f.directory, { roots: [{ id: 'head' }, { id: 'neck' }] });
  const result = await runFixture(f, async (task, signal) => {
    const step = task.step!;
    const attempt = (calls.get(step) ?? 0) + 1;
    calls.set(step, attempt);
    if (step.endsWith('_initial_groups')) {
      await callTool(task, 'write_groups', { groups: [{ name: 'head', groups: [] }, { name: 'neck', groups: [] }] });
      if (attempt === 1) await writeAtomic(groups, JSON.stringify({ groups: [{ id: 'head', kind: 'part' }] }));
    } else if (step.endsWith('_children')) {
      await submitSplit(task, f.directory, 'head', []);
      if (attempt === 1) {
        await submitSplit(task, f.directory, 'neck', []);
        const raw = await readJson(groups);
        raw.groups[0].hiddenInReference = 'true';
        await writeAtomic(groups, JSON.stringify(raw));
      }
    } else if (step.endsWith('_occlusion')) {
      await submitDepth(task, f.directory);
      const raw = await readJson(plan);
      if (attempt === 1) raw.layers.pop();
      else raw.layers[0].note = 'accepted from disk';
      await writeAtomic(plan, JSON.stringify(raw));
    } else return normal(task, signal);
    assert.ok(attempt <= 2);
    return fakeResult;
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual([...calls.values()], [2, 1, 2, 2]);
  assert.equal((await readJson(plan)).layers[0].note, 'accepted from disk');
  assert.deepEqual((await readJson(groups)).groups.map((g: { id: string }) => g.id), ['head', 'neck']);
});

test('首次分组版本错误在本轮和未完成续跑时都可修复，正常分组保留', async t => {
  const f = await character(t);
  const path = partPath(f.directory, 'groups'), initial = { range: { from: 8, to: 8 } };
  const groups = [{ name: 'head', groups: [] }];
  const invalid = JSON.stringify({ version: 99, groups: [{ id: 'head' }] });
  await assert.rejects(runFixture(f, async task => {
    await callTool(task, 'write_groups', { groups });
    await writeAtomic(path, invalid);
    throw Error('interrupted');
  }, initial), /interrupted/);
  let calls = 0;
  await runFixture(f, async task => {
    await callTool(task, 'write_groups', { groups });
    if (++calls === 1) await writeAtomic(path, invalid);
    else assert.match(task.prompt, /groups.version/);
    return fakeResult;
  }, initial);
  assert.equal(calls, 2);
  assert.deepEqual((await readJson(path)).groups.map((g: { id: string }) => g.id), ['head']);
});

test('恢复拆分会重开单个 part 包装组，保留合法的同层结果', async t => {
  const f = await character(t), path = partPath(f.directory, 'groups');
  await seedInitialGroups(f.directory, [{ id: 'head' }, { id: 'neck' }]);
  for (const id of ['head', 'neck']) await seedGeometry(f.directory, id);
  const children = { range: { from: 12, to: 12 } };
  await assert.rejects(runFixture(f, async task => {
    await submitSplit(task, f.directory, 'head', []);
    await submitSplit(task, f.directory, 'neck', []);
    const doc = await readJson(path);
    doc.groups[0].groups = [{ id: 'head/only', kind: 'part', groups: [] }];
    await writeAtomic(path, JSON.stringify(doc));
    throw Error('interrupted');
  }, children), /interrupted/);
  const other = (await readJson(path)).groups[1];
  let calls = 0;
  await runFixture(f, async task => {
    calls++;
    assert.deepEqual(layerInputs(task).groups.map(g => g.id), ['head']);
    await submitSplit(task, f.directory, 'head', []);
    return fakeResult;
  }, children);
  assert.equal(calls, 1);
  const doc = await readJson(path);
  assert.deepEqual(doc.groups[0].groups, []);
  assert.deepEqual(doc.groups[1], other);
});

// The shapes deliberately share a fill color. Region semantics and inherited
// transforms must survive clipping, preview, cropping and merging.
test('单引号与嵌套变换在区域读取、返修、预览、分件参考与合并中一致', async t => {
  const f = await character(t), { directory, references } = f;
  const id = 'face', group = { id, kind: 'part' as const };
  await seedInitialGroups(directory, [group]);
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
    <g data-group-path='face' id='face' transform='translate(20 30)' fill='#009900'>
      <g transform='scale(2)'>
        <path data-region='preserve' d='M0 0h10v10h-10Z'/>
        <path data-region='regenerate' transform='translate(15 0)' d='M0 0h10v10h-10Z'/>
      </g>
    </g></svg>`;
  const path = await seedGeometry(directory, id, source);
  await assert.rejects(validateOutline(directory, { ...group, hiddenInReference: true }, canvas, path), /完全遮挡/);
  const masks = await readPartition(path, canvas);
  const union = (m: typeof masks) => m.preserve.map((x, i) => Math.max(x, m.regenerate[i]));
  assert.deepEqual(union(masks), await renderSvgAlpha(path, canvas));
  assert.equal(masks.preserve[3020], 255);
  assert.equal(masks.regenerate[3050], 255);
  const frame = { crop: { left: 10, top: 25, width: 70, height: 50 }, output: { width: 140, height: 100 } };
  assert.deepEqual(union(await readPartition(path, canvas, { frame })), await renderSvgCropAlpha(path, canvas, frame.crop, frame.output));
  const png = await readFile(references.baseSubject);
  await assert.rejects(validateOutline(directory, group, canvas, path, png), /待补全/);
  const image = artifactPath(directory, id, 'image');
  await writeAtomic(image, png);
  await assert.rejects(readOutline(directory, group, canvas), /待补全/);
  await rm(image);
  const edited = await editPartition(id, canvas, source, { erase: [{ d: 'M21 31h3v3h-3Z' }] });
  const draft = join(directory, 'changed.svg');
  await writeAtomic(draft, edited);
  const changed = await readPartition(draft, canvas);
  assert.equal(changed.preserve[3222], 0);
  assert.equal(changed.preserve[3525], 255);
  assert.deepEqual(changed.regenerate, masks.regenerate);
  const view = createSvgPreviewTool({ directory, canvas, reference: references.baseSubject, observationDirectory: directory });
  const result = await view.execute({ path, mode: 'edge', crop: [0, 0, 100, 100] }, signal);
  const item = result.contentItems.find(i => i.type === 'inputImage');
  assert.ok(item?.type === 'inputImage');
  const pixels = await sharp(Buffer.from(item.imageUrl.split(',')[1], 'base64')).removeAlpha().raw().toBuffer();
  assert.deepEqual([...pixels.subarray(3025 * 3, 3026 * 3)], [235, 35, 55]);
  assert.deepEqual([...pixels.subarray(3055 * 3, 3056 * 3)], [245, 145, 20]);
  const tool = createPartReferenceTool({ directory, parts: partPath(directory, 'parts') }, references.baseSubject);
  const prepared = await tool.execute({ part_id: id, output_dir: join(directory, 'sample') }, signal);
  const data = prepared.contentItems.find(i => i.type === 'inputText');
  assert.ok(data?.type === 'inputText');
  const { crop } = JSON.parse(data.text);
  assert.deepEqual(crop.map(Math.round), [20, 30, 50, 20]);
  const merged = join(directory, 'merged.svg');
  await mergePartSvgs({ directory, groups: normalizeGroups([group]), parts: [{ groupId: id, svg: { path } }], outputPath: merged });
  const alpha = await renderSvgAlpha(merged, canvas);
  assert.equal(alpha[3525], 255);
  assert.equal(alpha[3555], 255);
  assert.equal(alpha[505], 0);
});

test('未提交的分件在恢复保存时仍须合法，重试补交不再调 Agent', async t => {
  const f = await character(t);
  await seedInitialGroups(f.directory, [{ id: 'face' }]);
  const service = await managedTask(f.references.directory);
  let calls = 0;
  const start = () => service.run(() => runFixture(f, async task => {
    calls++;
    await submitDraft(task, f.directory, 'face');
    return fakeResult;
  }, outline));
  const crash = t.mock.method(service.history, 'commit', async () => { throw Error('before commit'); });
  await assert.rejects(start(), /before commit/);
  crash.mock.restore();
  const key = 'part-layering/step09_outline/depth01', prior = await service.execution(key);
  assert.equal(prior.state, 'saving');
  const path = artifactPath(f.directory, 'face', 'completion'), bytes = await readFile(path);
  await writeAtomic(path, shape('wrong'));
  await assert.rejects(start(), /data-group-path/);
  assert.equal(await service.history.find(prior.executionId, prior.dir), undefined);
  await writeAtomic(path, bytes);
  await start();
  assert.equal((await service.execution(key)).state, 'completed');
  assert.equal(calls, 1);
});

test('未完成的分件再次派发时仅重开被破坏的部件', async t => {
  const f = await clothing(t);
  await seedInitialGroups(f.directory, [{ id: 'sleeves' }, { id: 'collar' }]);
  await assert.rejects(runFixture(f, async task => {
    await submitDraft(task, f.directory, 'sleeves');
    await submitDraft(task, f.directory, 'collar');
    await writeAtomic(artifactPath(f.directory, 'sleeves', 'completion'), '<svg/>');
    throw Error('interrupted after edit');
  }, outline), /interrupted after edit/);
  const sibling = artifactPath(f.directory, 'collar', 'completion');
  const saved = await readFile(sibling);
  let calls = 0;
  await runFixture(f, async task => {
    calls++;
    assert.deepEqual(layerInputs(task).todo, ['sleeves']);
    await callTool(task, 'submit_part_svg', { groupId: 'sleeves' });
    return fakeResult;
  }, outline);
  assert.equal(calls, 1);
  assert.deepEqual(await readFile(sibling), saved);
  assert.ok(await readOutline(f.directory, { id: 'sleeves' }, canvas));
});

test('非整数放大时边缘预览与区域掩码使用相同的像素窗口', async t => {
  const { directory, references } = await character(t);
  const path = await seedGeometry(directory, 'face',
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">' +
    '<g data-group-path="face" id="face"><path data-region="regenerate" d="M16 23h44v50h-44Z"/></g></svg>');
  const view = createSvgPreviewTool({ directory, canvas, reference: references.baseSubject, observationDirectory: directory });
  const result = await view.execute({ path, mode: 'edge', crop: [0, 18, 95, 9], scale: 1.13 }, signal);
  const item = result.contentItems.find(i => i.type === 'inputImage');
  assert.ok(item?.type === 'inputImage');
  const pixels = await sharp(Buffer.from(item.imageUrl.split(',')[1], 'base64')).removeAlpha().raw().toBuffer();
  const mask = await renderSvgCropAlpha(path, canvas, { left: 0, top: 18, width: 95, height: 9 }, { width: 107, height: 10 });
  for (let x = 0; x < 107; x++) {
    const i = 9 * 107 + x;
    assert.equal(pixels[i * 3] === 245 && pixels[i * 3 + 1] === 145, mask[i] >= 128, 'x=' + x);
  }
});
