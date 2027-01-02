import { rasterAppServer } from './raster-app-server.ts';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalizeGroups } from '../part/groups.ts';
import { createSvgPreviewTool, type SvgObservation } from '../tools/preview_svg/index.ts';
import { decodeChildren } from '../part/svg-layer-agents.ts';
import { runAgent } from '../raster/agent.ts';
import { AgentRuntime } from '../agents/runtime.ts';
import { fixture, shape } from '../../part-layering/tests/layering-fixture.ts';

test('分组进度拒绝数组状态', () => {
  for (const status of ['pending', 'running', 'completed', 'failed']) {
    assert.throws(() => normalizeGroups([{ id: 'head', steps: {
      outline: { status: [status], output: { path: 'head.svg' } },
    } }]), Error);
  }
});

test('SVG 预览拒绝数组模式，不产生与请求不符的图片或观察记录', async t => {
  const f = await fixture(t), path = join(f.directory, 'head.svg');
  await writeFile(path, shape('head'));
  const observations: SvgObservation[] = [];
  const preview = createSvgPreviewTool({ directory: f.directory, reference: f.references.baseSubject,
    canvas: { width: 100, height: 100 }, observationDirectory: join(f.directory, 'observations'),
    observed: item => observations.push(item),
  });
  const signal = new AbortController().signal;
  for (const mode of ['svg', 'blend', 'edge']) {
    await assert.rejects(preview.execute({ path, mode: [mode] }, signal), Error);
  }
  assert.equal(observations.length, 0);
  await preview.execute({ path, mode: 'blend' }, signal);
  assert.equal(observations[0].mode, 'blend');
});

test('直属拆分拒绝无效结构，只生成当前父组的子 ID', () => {
  const valid = [
    { name: 'front', kind: 'part', note: 'front', hiddenInReference: false },
    { name: 'back', kind: 'part', note: 'back', hiddenInReference: true },
  ];
  for (const children of [
    ['not-an-object'], valid.slice(0, 1), [valid[0], valid[0]], [{ ...valid[0], name: '../other' }],
    [{ ...valid[0], kind: ['part'] }, valid[1]], [{ ...valid[0], outOfParent: true }, valid[1]],
  ]) assert.throws(() => decodeChildren('coat', { children, note: 'fixture' }));
  assert.throws(() => decodeChildren('coat', { children: valid, note: ['fixture'] }));
  assert.deepEqual(decodeChildren('coat', { children: valid, note: 'fixture' }).groups.map(group => group.id),
    ['coat/front', 'coat/back']);
});

test('raster 不从文本声明推断完成或阻断', async t => {
  const execute = async (status: unknown) => {
    const server = await rasterAppServer(t, JSON.stringify({ status, summary: '步骤结果' }));
    return runAgent({ prompt: 'test', directory: server.directory, model: 'gpt-6.1-sol', effort: 'xhigh', environment: server.environment,
      onEvent: async () => {} }, new AgentRuntime(1, async () => assert.fail('invalid result must not retry')));
  };
  for (const status of ['completed', 'blocked']) {
    for (const value of [status, [status]]) {
      const result = await execute(value);
      assert.equal(result.status, 'completed');
      assert.equal(result.summary, JSON.stringify({ status: value, summary: '步骤结果' }));
    }
  }
});
