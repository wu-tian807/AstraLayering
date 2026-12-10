import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeChildren } from '../../shared/part/svg-layer-agents.ts';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { GroupStore, nodeSeed, normalizeGroups, writeAtomic } from '../../shared/part/groups.ts';
import { readPartition } from '../../shared/part/layer-geometry.ts';
import { validateGroupSvg } from '../../shared/part/svg-tools.ts';
import { fixture, seedInitialGroups, shape, workingTurn, runFixture } from './layering-fixture.ts';

test('hidden 标签可选，类型验证保留；历史未知字段不参与语义', () => {
  const ordinary = nodeSeed(normalizeGroups([{ id: 'face' }])[0]);
  assert.equal('hiddenInReference' in ordinary, false);
  const result = decodeChildren('face', { children: [
    { name: 'iris', kind: 'part', note: '闭眼内侧', hiddenInReference: true },
    { name: 'eyelid', kind: 'part', note: '可见闭合眼睑', hiddenInReference: false },
  ], note: '按显隐职责拆分' });
  assert.deepEqual(result.groups.map(g => g.hiddenInReference), [true, false]);
  for (const value of ['true', 1, null]) assert.throws(() => decodeChildren('face', { children: [
    { name: 'iris', kind: 'part', note: 'test', hiddenInReference: value },
    { name: 'eyelid', kind: 'part', note: 'test' },
  ], note: 'test' }), Error);
  const legacy = { id: 'face/iris', allowOutsideParent: 'obsolete unvalidated metadata' };
  const saved = normalizeGroups([legacy])[0];
  assert.equal((saved as unknown as Record<string, unknown>).allowOutsideParent, legacy.allowOutsideParent);
  assert.equal('allowOutsideParent' in nodeSeed(saved), false);
});

test('历史字段在续跑和保存中原样保留，但不进入 agent 输入', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'face', kind: 'part' }]);
  await writeAtomic(join(f.directory, 'groups.json'), JSON.stringify({ groups: [{ id: 'face', kind: 'part',
    allowOutsideParent: 'legacy value', customHistorical: { kept: true } }] }));
  const store = await GroupStore.open(f.directory);
  const node = store.snapshot().groups[0];
  assert.equal((node as unknown as Record<string, unknown>).allowOutsideParent, 'legacy value');
  assert.equal('allowOutsideParent' in nodeSeed(node), false);
  assert.equal('customHistorical' in nodeSeed(node), false);
  await store.update(document => { document.groups[0].note = 'edited'; });
  const saved = JSON.parse(await readFile(join(f.directory, 'groups.json'), 'utf8')).groups[0];
  assert.equal(saved.allowOutsideParent, 'legacy value');
  assert.deepEqual(saved.customHistorical, { kept: true });
  assert.equal(saved.note, 'edited');
});

test('描边父边界始终生效，格式、画布、归属和非空检查保留', async t => {
  const f = await fixture(t), parent = join(f.directory, 'parent.svg'), child = join(f.directory, 'child.svg');
  const canvas = { width: 100, height: 100 }, id = 'face/iris';
  await writeAtomic(parent, shape('face', 40, 60)); await writeAtomic(child, shape(id));
  await assert.rejects(validateGroupSvg(child, id, canvas, parent), Error);
  for (const [content, error] of [
    [shape('other'), /仅绑定当前组/], [shape(id, 10, 90, true), /没有可见/],
    [shape(id).replace('0 0 100 100', '0 0 50 50'), /viewBox/],
    [shape(id).replace('</g>', '<image href="reference.png"/></g>'), /可编辑矢量/],
  ] as const) { await writeAtomic(child, content); await assert.rejects(validateGroupSvg(child, id, canvas, parent), error); }
});

test('完全遮挡部件交付全部待补全区域，可见稿为空，深度仍包含该件', async t => {
  const f = await fixture(t), id = 'head/hidden';
  const run = workingTurn(f.directory, { children: { head: [
    { id, kind: 'part', hiddenInReference: true }, { id: 'head/visible', kind: 'part' },
  ] } });
  const result = await runFixture(f, run);
  assert.equal(result.status, 'completed');
  const canvas = { width: 100, height: 100 };
  const full = await readPartition(artifactPath(f.directory, id, 'completion'), canvas);
  assert.ok(full.regenerate.some(value => value));
  assert.ok(!full.preserve.some(value => value));
  assert.doesNotMatch(await readFile(artifactPath(f.directory, id, 'outline'), 'utf8'), /<path/);
  assert.ok(JSON.parse(await readFile(result.occlusionPath!, 'utf8')).layers.some((row: { id: string }) => row.id === id));
});
