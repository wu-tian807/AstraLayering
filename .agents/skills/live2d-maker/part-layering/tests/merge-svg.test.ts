import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { normalizeGroups, writeAtomic } from '../../shared/part/groups.ts';
import { publishDepthPreview } from '../../shared/part/depth-preview.ts';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { parseXml } from '../../shared/xml.ts';
import { mergePartSvgs, namespaceSvg } from '../../shared/part/merge-svg.ts';
import { fixture, runFixture, workingTurn } from './layering-fixture.ts';

const sample = async (svg: string, x: number, y: number) => {
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
};

test('资源和样式隔离：相同 ID 的渐变、裁切和 href 仍指向各自 part，源 SVG 不变', async () => {
  const part = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><defs><linearGradient id="paint"><stop stop-color="${fill}"/></linearGradient><clipPath id="clip"><rect width="100" height="100"/></clipPath><path id="geometry" d="M10 10H90V90H10Z"/></defs><style>.paint{fill:url(#paint)} #shape{opacity:1}</style><g id="shape" clip-path="url(#clip)"><use class="paint" href="#geometry"/></g></svg>`;
  const a = part('#ff0000'), b = part('#0000ff');
  const combined = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">${namespaceSvg(a, 'a')}<g transform="translate(100 0)">${namespaceSvg(b, 'b')}</g></svg>`;
  assert.deepEqual(await sample(combined, 50, 50), [255, 0, 0, 255]);
  assert.deepEqual(await sample(combined, 150, 50), [0, 0, 255, 255]);
  assert.match(combined, /href="#a-geometry"/);
  assert.match(combined, /clip-path="url\(#b-clip\)"/);
  assert.ok(!a.includes('a-paint') && !b.includes('b-paint'));
});

test('合并和倒序深度预览使用相同的逐件配色，部件 SVG 保留蓝色与橙色', async t => {
  const f = await fixture(t);
  const ids = ['body/a', 'body/b'];
  const groups = normalizeGroups([{ id: 'body', groups: ids.map(id => ({ id, kind: 'part' })) }]);
  const parts = await Promise.all(ids.map(async groupId => {
    const path = artifactPath(f.directory, groupId, 'completion');
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
      <g id="same" data-group-path="${groupId}">
        <path data-region="preserve" fill="#5797d8" d="M10 10H80V80H10Z"/>
        <path data-region="regenerate" fill="#e9a15a" d="M80 10H90V80H80Z"/>
      </g></svg>`;
    await writeAtomic(path, source);
    return { groupId, svg: { path }, source };
  }));
  const outputPath = join(f.directory, 'preview.svg');
  await mergePartSvgs({ directory: f.directory, groups, parts, outputPath });
  const depthPath = await publishDepthPreview(f.directory, groups, { version: 3, direction: 'back-to-front', sourceHash: 'fixture',
    layers: [...ids].reverse().map((id, level) => ({ id, level, note: 'fixture', check: { passed: true, note: 'fixture' } })),
  });
  async function colors(path: string, order: string[]) {
    const text = await readFile(path, 'utf8'), doc = parseXml(text);
    const leaves = Array.from(doc.getElementsByTagName('g')).filter(node => node.hasAttribute('data-preview-color'));
    assert.deepEqual(leaves.map(leaf => leaf.getAttribute('data-group-path')), order);
    const metadata = JSON.parse(doc.getElementById('part-preview-groups')!.textContent!);
    return Object.fromEntries(leaves.map(leaf => {
      const id = leaf.getAttribute('data-group-path')!, color = leaf.getAttribute('data-preview-color');
      assert.match(color!, /^#[a-f0-9]{6}$/);
      assert.equal(metadata.nodes.find((node: { id: string }) => node.id === id).color, color);
      const [preserve, regenerate] = Array.from(leaf.getElementsByTagName('path'));
      assert.equal(preserve.getAttribute('fill'), color);
      assert.notEqual(regenerate.getAttribute('fill'), color);
      assert.notEqual(regenerate.getAttribute('fill'), '#e9a15a');
      assert.equal(preserve.getAttribute('vector-effect'), 'non-scaling-stroke');
      return [id, color];
    }));
  }
  const original = await colors(outputPath, ids);
  assert.notEqual(original[ids[0]], original[ids[1]]);
  assert.deepEqual(await colors(depthPath, [...ids].reverse()), original);
  for (const { svg, source } of parts) assert.equal(await readFile(svg.path, 'utf8'), source);
});

test('任一 part 未完成时不发布最终预览，已有草稿和 character.svg 不算完成', async t => {
  const pending = await fixture(t);
  for (const name of ['character.svg', 'preview.draft.svg']) await writeAtomic(join(pending.directory, name), '<svg/>');
  const split = { head: [{ id: 'head/eye', kind: 'group' as const }] };
  const partial = await runFixture(pending, workingTurn(pending.directory, { children: split }), { maxDepth: 1 });
  assert.equal(partial.status, 'pending');
  await assert.rejects(readFile(join(pending.directory, 'preview.svg')), { code: 'ENOENT' });
});
