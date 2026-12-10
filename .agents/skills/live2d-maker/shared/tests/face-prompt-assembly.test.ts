import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { defaultKnowledgeDirectory, stepKnowledge } from '../knowledge.ts';

const taskRoot = join(defaultKnowledgeDirectory, 'assembly-fixture');
const outline = '5-三态轮廓与补全.md', joint = '5-关节胶水约定.md', reference = '参考图片.md';
const finger = 'arms/arm_left/hand/index_finger';

test('人物初始轮与续轮按节点加载脸部和手指先验，同一份通用输入只注入一次', () => {
  const knowledge = stepKnowledge('part-layering', 'step09_outline');
  const prompts = join(knowledge.directory, 'prompts');
  const own = (group: string, ...files: string[]) => files.map(file => join(prompts, 'groups', group, file));
  const groups = ['face/face_base', 'face/ears', 'face', finger];
  const [initial, layer] = knowledge.rounds('main');

  assert.equal(layer.id, 'layer');
  assert.equal(layer.repeat, true);
  for (const [round, generic] of [[initial, [outline, joint, '5-操作与工具约定.md']], [layer, ['5-下层续做.md']]] as const) {
    assert.deepEqual(knowledge.files('main', groups, round), [
      ...generic.map(file => join(prompts, file)),
      ...own('face/face_base', outline),
      ...own('face', outline, reference),
      ...own(finger, outline, joint, reference),
      join(prompts, reference),
    ]);
    const layerContext = 'fixture-layer-context';
    const prompt = knowledge.render('main', { layer_context: layerContext }, { taskRoot, groups, round });
    assert.equal(prompt.split(layerContext).length - 1, 1);
    for (const path of [
      join(taskRoot, 'part-layering/references/base-subject.png'),
      join(taskRoot, 'part-layering/parts/arms/arm_left/hand/palm.svg'),
      join(knowledge.directory, 'references/face/complete-faces.png'),
      join(knowledge.directory, 'references/fingers/complete-fingers.png'),
    ]) assert.ok(prompt.includes(path), path);
    assert.doesNotMatch(prompt, /\{(?:uri:|reference:|[a-z_]+\})/);
  }
});

test('直属拆分保留发区参考，衣服两步均注入纯衣服与穿衣参考', () => {
  const layerContext = 'fixture-layer-context';
  const children = stepKnowledge('part-layering', 'step12_children');
  const groups = ['hair/back_hair', 'hair/no-prior'];
  const [, layer] = children.rounds('main');
  assert.deepEqual(children.files('main', groups, layer), [
    join(children.directory, 'prompts/10-下层续拆.md'),
    join(children.directory, 'prompts/groups/hair/back_hair/10-直属结构拆分.md'),
    join(children.directory, 'prompts', reference),
  ]);
  const split = children.render('main', { layer_context: layerContext }, { taskRoot, groups, round: layer });
  for (const path of [
    join(children.directory, 'references/hair/01-发区组织与前侧发拆分-Milly.png'),
    join(taskRoot, 'part-layering/references/base-subject.png'),
  ]) assert.ok(split.includes(path), path);
  assert.equal(split.split(layerContext).length - 1, 1);
  assert.doesNotMatch(split, /\{(?:uri:|reference:|[a-z_]+\})/);

  for (const step of ['step09_outline', 'step12_children']) {
    const knowledge = stepKnowledge('clothing-part-layering', step);
    for (const round of knowledge.rounds('main')) {
      const prompt = knowledge.render('main', { layer_context: layerContext }, { taskRoot, groups: ['jacket'], round });
      assert.equal(prompt.split(layerContext).length - 1, 1);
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
  await write('prompts/groups/body/one.md', '{group_id}|{width}|{height}|{uri:parts/{group_dir}/depth{layer_depth}.svg}\n');
  await write('prompts/groups/body/nested/two.md', '{reference:step09_outline/references/one.png}\n');
  await write('prompts/groups/face/ears/nested/two.md', '{group_id}|{width}|{height}\n');
  await write('prompts/groups/body/last.md', 'last:{group_id}\n');

  const groups = ['body', 'face/eyes', 'face/ears'] as const;
  assert.deepEqual(knowledge.files('main', groups), [
    'prompts/generic.md', 'prompts/groups/body/one.md', 'prompts/groups/body/nested/two.md',
    'prompts/groups/face/ears/nested/two.md', 'prompts/between.md', 'prompts/groups/body/last.md',
  ].map(path => join(knowledge.directory, path)));
  const values = { width: '1086', height: '1448' };
  const groupValues = (group: string) => ({ group_id: group, group_dir: group, layer_depth: '02', width: '320' });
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
