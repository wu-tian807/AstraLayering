import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { defaultKnowledgeDirectory, stepKnowledge } from '../knowledge.ts';

const taskRoot = join(defaultKnowledgeDirectory, 'assembly-fixture');
const reference = '参考图片.md';

for (const [step, initialFiles, continuation, assets, boards] of [
  ['step09_outline', ['5-三态轮廓与补全.md', '5-关节胶水约定.md', '5-部位先验.md', '5-操作与工具约定.md'],
    '5-下层续做.md',
    ['part-layering/parts/arms/arm_left/hand/palm.svg', 'part-layering/parts/arms/arm_right/hand/palm.svg'],
    ['face/complete-faces.png', 'shoulder/arm-body-joint.png', 'fingers/complete-fingers.png']],
  ['step12_children', ['10-直属结构拆分.md', '10-部位拆分先验.md', '10-拆分操作约定.md'],
    '10-下层续拆.md', [],
    ['hair/01-发区组织与前侧发拆分-Milly.png', 'hair/02-长发主束与细束的粒度对照-莉尔.png',
      'hair/03-长卷发整束与多尖发面-樱桃蛋糕天使.png', 'hair/04-侧发与后发按脸前后深度区分-Hiyori-Mao.png',
      'hair/05-前发覆盖额角-后发外壳与呆毛-Ren-Haru-Tsumiki.png']],
] as const) test(`${step} 首轮加载完整部位先验，续轮只注入当层输入`, () => {
  const knowledge = stepKnowledge('part-layering', step);
  const groups = ['face/face_base', 'arms/arm_left/hand/index_finger', 'hair/back_hair'];
  const [initial, layer] = knowledge.rounds('main');
  assert.equal(layer.id, 'layer');
  assert.equal(layer.repeat, true);
  for (const [round, files] of [[initial, initialFiles], [layer, [continuation]]] as const) {
    assert.deepEqual(knowledge.files('main', groups, round), [...files, reference].map(file => join(knowledge.directory, 'prompts', file)));
    const values = {
      width: '1086', height: '1448', layer_depth: '02',
      layer_todo: 'face/face_base, hair/back_hair',
      layer_groups: '- face/face_base (part, todo)\n- hair/back_hair (part, todo)',
    };
    const prompt = knowledge.render('main', values, { taskRoot, groups, round });
    assert.equal(prompt.split(values.layer_todo).length - 1, 1);
    assert.equal(prompt.split(values.layer_groups).length - 1, 1);
    assert.ok(prompt.includes('1086'));
    assert.ok(prompt.includes('1448'));
    assert.ok(prompt.includes('depth02'));
    assert.ok(prompt.includes(join(taskRoot, 'part-layering/references/base-subject.png')));
    for (const path of [...assets.map(asset => join(taskRoot, asset)), ...boards.map(board => join(knowledge.directory, 'references', board))]) {
      assert.equal(prompt.split(path).length - 1, round === initial ? 1 : 0, path);
    }
    assert.doesNotMatch(prompt, /\{(?:uri:|reference:|[a-z_]+\})/);
  }
});

test('衣服的初始与续轮均注入纯衣服与穿衣参考', () => {
  const values = {
    width: '1086', height: '1448', layer_depth: '01',
    layer_todo: 'fixture-layer-todo',
    layer_groups: '- jacket (group, todo)',
  };
  for (const step of ['step09_outline', 'step12_children']) {
    const knowledge = stepKnowledge('clothing-part-layering', step);
    for (const round of knowledge.rounds('main')) {
      const prompt = knowledge.render('main', values, { taskRoot, groups: ['jacket'], round });
      assert.equal(prompt.split(values.layer_todo).length - 1, 1);
      assert.equal(prompt.split(values.layer_groups).length - 1, 1);
      assert.ok(prompt.includes('1086'));
      assert.ok(prompt.includes('1448'));
      assert.ok(prompt.includes('depth01'));
      for (const path of [
        join(taskRoot, 'clothing-part-layering/references/clothing.png'),
        join(taskRoot, 'part-layering/references/simplified-subject.png'),
      ]) assert.ok(prompt.includes(path), path);
      assert.doesNotMatch(prompt, /\{(?:uri:|reference:|[a-z_]+\})/);
    }
  }
});

test('组通配块按组展开，逐组值覆盖通用值，空匹配省略', async t => {
  const root = await mkdtemp(join(tmpdir(), 'group-prompts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const knowledge = stepKnowledge('part-layering', 'step09_outline', root);
  const write = async (relative: string, body: string) => {
    const path = join(knowledge.directory, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  };
  await write('agent.json', JSON.stringify({ main: { initial: [
    'prompts/generic.md',
    'prompts/groups/{group}/one.md',
    'prompts/groups/{group}/nested/two.md',
    'prompts/between.md',
    'prompts/groups/{group}/last.md',
  ] } }));
  await write('prompts/generic.md', 'generic:{width}\n');
  await write('prompts/between.md', 'between:{height}\n');
  await write('prompts/groups/body/generic.md', 'legacy override\n');
  await write('prompts/groups/body/one.md', '{group_id}|{width}|{height}|{uri:parts/{group_id}/depth{layer_depth}.svg}\n');
  await write('prompts/groups/body/nested/two.md', '{reference:step09_outline/references/one.png}\n');
  await write('prompts/groups/face/ears/nested/two.md', '{group_id}|{width}|{height}\n');
  await write('prompts/groups/body/last.md', 'last:{group_id}\n');

  const groups = ['body', 'face/eyes', 'face/ears'] as const;
  assert.deepEqual(knowledge.files('main', groups), [
    'prompts/generic.md', 'prompts/groups/body/one.md', 'prompts/groups/body/nested/two.md',
    'prompts/groups/face/ears/nested/two.md', 'prompts/between.md', 'prompts/groups/body/last.md',
  ].map(path => join(knowledge.directory, path)));
  const values = { width: '1086', height: '1448' };
  const groupValues = (group: string) => ({ group_id: group, layer_depth: '02', width: '320' });
  const prompt = knowledge.render('main', values, { taskRoot, groups, groupValues });
  const path = join(taskRoot, 'parts/body/depth02.svg');
  assert.deepEqual(prompt.match(/^.+$/gm), [
    'generic:1086',
    '## 节点特殊先验：body',
    'body|320|1448|' + path,
    join(knowledge.directory, 'references/one.png'),
    '## 节点特殊先验：face/ears',
    'face/ears|320|1448',
    'between:1448',
    '## 节点特殊先验：body',
    'last:body',
  ]);
  assert.throws(() => knowledge.files('main', ['body', '../face']), /Invalid group prompt id/);
  assert.throws(() => knowledge.render('main', values, { groups: ['face//ears'] }), /Invalid group prompt id/);
});
