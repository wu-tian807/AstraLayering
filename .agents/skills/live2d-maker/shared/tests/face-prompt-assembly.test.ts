import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { defaultKnowledgeDirectory, stepKnowledge } from '../knowledge.ts';

const taskRoot = join(defaultKnowledgeDirectory, 'assembly-fixture');
const reference = '参考图片.md';
const hairBoards = [
  'hair/01-发区组织与前侧发拆分-Milly.png',
  'hair/02-长发主束与细束的粒度对照-莉尔.png',
  'hair/03-长卷发整束与多尖发面-樱桃蛋糕天使.png',
  'hair/04-侧发与后发按脸前后深度区分-Hiyori-Mao.png',
  'hair/05-前发覆盖额角-后发外壳与呆毛-Ren-Haru-Tsumiki.png',
];

const outline = stepKnowledge('part-layering', 'step09_outline');
const children = stepKnowledge('part-layering', 'step12_children');
const fingerGroups = ['arms/arm_left/hand/thumb', 'arms/arm_left/hand/index_finger', 'arms/arm_right/hand/little_finger'];
const eyeGroups = ['face/eyes/eye_left', 'face/eyes/eye_right', 'face/eyes/right_eye'];

for (const { knowledge, initialFiles, continuation, initialGroups, layerGroups, initialPriors, layerPriors,
  initialBoards, layerBoards, assets } of [
  {
    knowledge: outline, initialFiles: ['5-三态轮廓与补全.md', '5-关节胶水约定.md', '5-操作与工具约定.md'],
    continuation: '5-下层续做.md',
    initialGroups: ['face', 'body'], layerGroups: fingerGroups, initialPriors: ['face', 'arms-body'], layerPriors: ['fingers'],
    initialBoards: ['face/complete-faces.png', 'shoulder/arm-body-joint.png'], layerBoards: ['fingers/complete-fingers.png'],
    assets: ['part-layering/parts/arms/arm_left/hand/palm.svg', 'part-layering/parts/arms/arm_right/hand/palm.svg'],
  },
  {
    knowledge: children, initialFiles: ['10-直属结构拆分.md', '10-拆分操作约定.md'],
    continuation: '10-下层续拆.md',
    initialGroups: ['hair', 'face'], layerGroups: ['hair/back_hair', ...eyeGroups],
    initialPriors: ['face', 'hair'], layerPriors: ['eye', 'back-hair'],
    initialBoards: hairBoards, layerBoards: hairBoards, assets: [],
  },
]) test(basename(knowledge.directory) + ' 每轮只加载待办对应的先验', () => {
  const [initial, layer] = knowledge.rounds('main');
  const promptPaths = (files: string[]) => files.map(file => join(knowledge.directory, 'prompts', file));
  assert.equal(layer.id, 'layer');
  assert.equal(layer.repeat, true);
  for (const { round, files, groups, priors, boards, depth } of [
    { round: initial, files: initialFiles, groups: initialGroups, priors: initialPriors, boards: initialBoards, depth: '01' },
    { round: layer, files: [continuation], groups: layerGroups, priors: layerPriors, boards: layerBoards, depth: '04' },
  ]) {
    assert.deepEqual(knowledge.files('main', groups, round), promptPaths([...files, ...priors.map(name => `priors/${name}.md`), reference]));
    const values = {
      image_generation_tool_name: 'fixture-image-tool',
      width: '1086', height: '1448', layer_depth: depth,
      layer_todo: groups.join(', '), layer_groups: groups.map(id => `- ${id} (group, todo)`).join('\n'),
    };
    const prompt = knowledge.render('main', values, { taskRoot, groups, round });
    for (const text of [values.layer_todo, values.layer_groups]) {
      assert.equal(prompt.split(text).length - 1, 1, text);
    }
    assert.ok(prompt.includes(values.width));
    assert.ok(prompt.includes(values.height));
    assert.ok(prompt.includes(`depth${depth}`));
    assert.ok(prompt.includes(join(taskRoot, 'part-layering/references/base-subject.png')));
    for (const board of new Set([...initialBoards, ...layerBoards])) {
      assert.equal(prompt.split(knowledge.reference(board)).length - 1, Number(boards.includes(board)), board);
    }
    for (const asset of assets) assert.equal(prompt.split(join(taskRoot, asset)).length - 1, Number(round === layer), asset);
    assert.doesNotMatch(prompt, /\{(?:uri:|reference:|[a-z_]+\})/);
  }
  assert.deepEqual(knowledge.files('main', undefined, initial), promptPaths([...initialFiles, reference]));
  assert.deepEqual(knowledge.files('main', [], initial), knowledge.files('main', undefined, initial));
  const resume = knowledge.render('main', {}, { taskRoot, round: initial });
  for (const board of new Set([...initialBoards, ...layerBoards])) assert.ok(!resume.includes(knowledge.reference(board)));
});

test('衣服的初始与续轮均注入纯衣服与穿衣参考', () => {
  const values = {
    image_generation_tool_name: 'fixture-image-tool',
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

test('按完整层级匹配 ID，跨规则、分组和插入位置按解析路径去重', async t => {
  const root = await mkdtemp(join(tmpdir(), 'group-prompts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const knowledge = stepKnowledge('part-layering', 'step09_outline', root);
  const files = {
    'generic.md': 'generic:{width}\n',
    'between.md': 'between:{height}\n\n',
    'last.md': 'last',
    'eyes.md': '{reference:step09_outline/references/eye.png}',
    'hand.md': '{uri:fixture/palm.svg}',
    'exact.md': 'exact',
  };
  await mkdir(knowledge.directory, { recursive: true });
  await Promise.all(Object.entries(files).map(([name, body]) => writeFile(join(knowledge.directory, name), body)));
  await writeFile(join(knowledge.directory, 'agent.json'), JSON.stringify({
    main: {
      initial: ['generic.md', '@priors', 'between.md', '@priors', 'last.md'],
      priors: [
        { match: ['face/eyes/eye_*', 'face/eyes/*_eye'], prompts: ['eyes.md'] },
        { match: ['arms/*/hand/*_finger'], prompts: ['hand.md'] },
        { match: ['face', '额-头'], prompts: ['./eyes.md', 'exact.md'] },
      ],
    },
  }));

  const names = (groups: readonly string[]) => knowledge.files('main', groups).map(path => path.slice(knowledge.directory.length + 1));
  assert.deepEqual(names(['face/eyes/eye_left', 'face/eyes/eye_right', 'face/eyes/right_eye']), ['generic.md', 'eyes.md', 'between.md', 'last.md']);
  assert.deepEqual(names(['face/eyes/right_eye']), ['generic.md', 'eyes.md', 'between.md', 'last.md']);
  assert.deepEqual(names(['额-头']), ['generic.md', 'eyes.md', 'exact.md', 'between.md', 'last.md']);
  assert.deepEqual(names(['face/eyes/eye', 'hair/face', 'face/eyes/eye_left/pupil', 'arms/left/extra/hand/index_finger',
    'arms/left/hand/finger', 'arms/left/hand/index_finger_tip']), ['generic.md', 'between.md', 'last.md']);
  const groups = [...fingerGroups, ...eyeGroups, 'face'];
  assert.deepEqual(names(groups), ['generic.md', 'eyes.md', 'hand.md', 'exact.md', 'between.md', 'last.md']);
  const values = { width: '1086', height: '1448' };
  const options = { taskRoot };
  const expected = ['generic:1086', knowledge.reference('eye.png'), join(taskRoot, 'fixture/palm.svg'),
    'exact', 'between:1448', 'last'].join('\n\n');
  assert.equal(knowledge.render('main', values, { ...options, groups }), expected);
  assert.equal(knowledge.render('main', values, { ...options, groups }), expected);
  assert.equal(knowledge.render('main', values, options), 'generic:1086\nbetween:1448\n\nlast');
  assert.throws(() => knowledge.files('main', ['body', '../face']), /Invalid group prompt id/);
  assert.throws(() => knowledge.render('main', values, { groups: ['face//ears'] }), /Invalid group prompt id/);
});
