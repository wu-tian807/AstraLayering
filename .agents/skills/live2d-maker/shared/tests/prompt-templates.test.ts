import assert from 'node:assert/strict';
import {appendFile,cp,mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,sep} from 'node:path';
import {test,type TestContext} from 'node:test';
import {renderPrompt,renderPromptFile} from '../prompts/render.ts';
import {checkKnowledge,defaultKnowledgeDirectory,renderKnowledge,runtimePrompt,stepKnowledge} from '../knowledge.ts';

const taskRoot=join(sep,'runs','case');

test('模板明确要求变量和必要插入位置，填入的数据不进行二次求值',()=>{
  assert.throws(()=>renderPrompt('正文 {runtime_context}',{}),Error);
  assert.throws(()=>renderPrompt('自定义正文',{runtime_context:'data'},'custom',['runtime_context']),Error);
  assert.equal(renderPrompt('{task_prompt} / {runtime_context}',{task_prompt:'原文 {runtime_context}',runtime_context:'本次数据'}),'原文 {runtime_context} / 本次数据');
});
test('姿态与衣服提示词展开输入图片路径',()=>{
  const root = resolve(sep, 'task');
  for(const [section,step,inputs] of [
    ['part-layering','step04_standard',[join(root,'part-layering','references','subject.png')]],
    ['clothing-part-layering','step01_preparation',[
      join(root,'part-layering','references','simplified-subject.png'),
      join(root,'part-layering','references','base-subject.png'),
    ]],
  ] as const){
    const prompt=stepKnowledge(section,step).render('main',{width:'24',height:'32',input:join(root,'input.png'),image_generation_tool_name:'fixture-image-tool'},{taskRoot:root});
    assert.doesNotMatch(prompt,/\{[a-z_]+\}/);
    for(const input of inputs) assert.ok(prompt.includes(input), input);
    if (section === 'clothing-part-layering') assert.ok(prompt.includes('fixture-image-tool'));
  }
});
test('外层 CLI 与背景适配也由 Markdown 声明替换位置',()=>{
  const cli=runtimePrompt('agent-turn',{},{taskRoot});
  assert.ok(cli.includes(taskRoot));
  const image=renderPromptFile(new URL('../prompts/image-request.md',import.meta.url),{drawing_prompt:'原绘图要求',background_instructions:'背景要求'});
  assert.ok(image.includes('原绘图要求'));
  assert.ok(image.includes('背景要求'));
});
test('先验知识只替换已知变量和路径前缀，其余花括号原样保留',()=>{
  const text=renderKnowledge('{known} {unknown} {"json":1} {uri:a/{layer_depth}/{other}.svg} {shared_reference:x.png}',{known:'值',layer_depth:'2'},{taskRoot});
  assert.equal(text,`值 {unknown} {"json":1} ${join(taskRoot,'a','2','{other}.svg')} ${join(defaultKnowledgeDirectory,'shared','references','x.png')}`);
  assert.throws(()=>renderKnowledge('{reference:x.png}',{}),Error);
});
test('默认先验知识目录完整可用',()=>{ checkKnowledge(defaultKnowledgeDirectory); });
async function temporaryKnowledge(t: TestContext): Promise<string> {
  const root=await mkdtemp(join(tmpdir(),'knowledge-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('启动检查固定引用、专项先验文件和声明的工具',async t=>{
  const root=await temporaryKnowledge(t);
  await cp(defaultKnowledgeDirectory,root,{recursive:true});
  const task=join(root,'part-layering/step05_simplified/prompts/2-简化图片.md');
  await appendFile(task,'\n{uri:不存在/x.png}\n');
  checkKnowledge(root);
  const withUri=await readFile(task);
  await appendFile(task,'{shared_reference:不存在.png}\n');
  assert.throws(()=>checkKnowledge(root),/shared_reference:不存在/);
  await writeFile(task,withUri);

  for (const reference of [
    'part-layering/step09_outline/references/fingers/complete-fingers.png',
    'part-layering/step09_outline/references/face/complete-faces.png',
    'part-layering/step09_outline/references/shoulder/arm-body-joint.png',
    'part-layering/step12_children/references/hair/05-前发覆盖额角-后发外壳与呆毛-Ren-Haru-Tsumiki.png',
    'head-nine-axis/step01_video/references/angles.json',
  ]) {
    const path=join(root,reference);
    await rename(path,path+'.saved');
    assert.throws(()=>checkKnowledge(root),error=>String(error).includes(reference.split('/').at(-1)!));
    await rename(path+'.saved',path);
  }

  const outline=stepKnowledge('part-layering','step09_outline',root);
  for (const [step, name] of [['step09_outline', 'fingers.md'], ['step12_children', 'shoes.md']]) {
    const prior=join(stepKnowledge('part-layering',step,root).directory,'prompts/priors',name);
    const original=await readFile(prior);
    await rename(prior,prior+'.saved');
    assert.throws(()=>checkKnowledge(root),error=>String(error).includes(name));
    await rename(prior+'.saved',prior);
    await writeFile(prior,' \n');
    assert.throws(()=>checkKnowledge(root),error=>String(error).includes(name));
    await writeFile(prior,'{reference:missing.png}');
    assert.throws(()=>checkKnowledge(root),/reference:missing\.png/);
    await writeFile(prior,original);
  }

  const groupPrompt=join(root,'head-nine-axis/step03_angles/prompts/groups/fixture/nested/extra.md');
  await mkdir(dirname(groupPrompt),{recursive:true});
  await writeFile(groupPrompt,'{reference:missing-group.png}');
  assert.throws(()=>checkKnowledge(root),/reference:missing-group\.png/);
  await rm(groupPrompt);

  const invalidConfigPath=join(outline.directory,'agent.json');
  const originalConfig=await readFile(invalidConfigPath,'utf8');
  const invalidConfig=JSON.parse(originalConfig);
  invalidConfig.main.priors[0].match=['face//ears'];
  await writeFile(invalidConfigPath,JSON.stringify(invalidConfig));
  assert.throws(()=>checkKnowledge(root),/main\.priors/);
  await writeFile(invalidConfigPath,originalConfig);

  const description=join(root,'shared/tools/copy_parent_region/description.md');
  const original=await readFile(description);
  await writeFile(description,' \n');
  assert.throws(()=>checkKnowledge(root),/copy_parent_region/);
  await writeFile(description,original);
  const agentPath=join(outline.directory,'agent.json');
  const config=JSON.parse(await readFile(agentPath,'utf8'));
  config.main.tools.push('unknown_tool');
  await writeFile(agentPath,JSON.stringify(config));
  assert.throws(()=>checkKnowledge(root),/unknown_tool/);
});

test('只接受已登记且位于 main.then 末尾的可重复轮次',async t=>{
  const root=await temporaryKnowledge(t);
  const hair=stepKnowledge('nine-axis','step05_hair',root);
  const agentPath=join(hair.directory,'agent.json');
  const config=JSON.parse(await readFile(join(defaultKnowledgeDirectory,'head-nine-axis/step05_hair/agent.json'),'utf8'));
  const originalRounds=config.main.then;
  await mkdir(hair.directory,{recursive:true});
  const write=(then: unknown[])=>writeFile(agentPath,JSON.stringify({main:{...config.main,then}}));

  await write(originalRounds);
  assert.deepEqual(hair.rounds('main'),[{id:'initial',prompts:config.main.initial},...originalRounds]);
  const repeat=[{...originalRounds[0],repeat:false},{...originalRounds[1],repeat:true}];
  await write(repeat);
  assert.deepEqual(hair.rounds('main'),[{id:'initial',prompts:config.main.initial},...repeat]);
  const multiRepeat=[{...originalRounds[0],repeat:true},{...originalRounds[1],repeat:true}];
  await write(multiRepeat);
  assert.deepEqual(hair.rounds('main'),[{id:'initial',prompts:config.main.initial},...multiRepeat]);
  const leadingRepeat=[{...originalRounds[0],repeat:true},originalRounds[1]];
  await write(leadingRepeat);
  assert.deepEqual(hair.rounds('main'),[{id:'initial',prompts:config.main.initial},...leadingRepeat]);

  for (const then of [
    [{...originalRounds[0],id:'unregistered',repeat:true}],
    [{...originalRounds[0],repeat:'true'}],
    [{...originalRounds[0],unexpected:true}],
  ]) {
    await write(then);
    assert.throws(()=>hair.rounds('main'),/agent\.json/);
  }
  const raster=stepKnowledge('raster-layering','step01',root);
  await mkdir(raster.directory,{recursive:true});
  await writeFile(join(raster.directory,'agent.json'),JSON.stringify({
    main:{initial:['main.md']},
    review:{initial:['review.md'],repair:{initial:['repair.md'],then:[{id:'second',prompts:['repair.md'],repeat:true}]}},
  }));
  assert.throws(()=>raster.rounds('repair'),/repeat/);
});

test('main.priors 的规则、路径和插入位置必须有效', async t => {
  const root = await temporaryKnowledge(t);
  const outline = stepKnowledge('part-layering', 'step09_outline', root);
  const path = join(outline.directory, 'agent.json');
  await mkdir(outline.directory, { recursive: true });
  const prior = { match: ['face'], prompts: ['prior.md'] };
  for (const priors of [
    null, {}, [], [null], [{ ...prior, extra: true }],
    [{ match: prior.match }], [{ prompts: prior.prompts }],
    ...[[], [''], [1], ['face//eyes'], ['/face'], ['face/'], ['face/../eyes'], ['face/eye?'], ['face.eyes'], ['face\\eyes']]
      .map(match => [{ ...prior, match }]),
    ...[[], [''], [1], ['@priors'], ['/prior.md'], ['C:\\prior.md'], ['C:prior.md'], ['../prior.md'], ['prompts\\..\\prior.md']]
      .map(prompts => [{ ...prior, prompts }]),
  ]) {
    await writeFile(path, JSON.stringify({ main: { initial: ['@priors'], priors } }));
    assert.throws(() => outline.rounds('main'), /main\.priors/, JSON.stringify(priors));
  }
  for (const main of [
    { initial: ['@priors'] },
    { initial: ['first.md'], then: [{ id: 'layer', prompts: ['@priors'] }] },
    { initial: ['first.md'], priors: [prior] },
  ]) {
    await writeFile(path, JSON.stringify({ main }));
    assert.throws(() => outline.rounds('main'), /main\.priors.*@priors/);
  }
  await writeFile(path, JSON.stringify({
    main: { initial: ['first.md'], priors: [prior], then: [{ id: 'layer', prompts: ['@priors'] }] },
  }));
  const [initial, layer] = outline.rounds('main');
  assert.deepEqual(outline.files('main', ['face'], initial), [join(outline.directory, 'first.md')]);
  assert.deepEqual(outline.files('main', ['face'], layer), [join(outline.directory, 'prior.md')]);
});

test('review 和 repair 拒绝 priors 声明和 @priors 插入位置', async t => {
  const root = await temporaryKnowledge(t);
  const raster = stepKnowledge('raster-layering', 'step01', root);
  const path = join(raster.directory, 'agent.json');
  await mkdir(raster.directory, { recursive: true });
  const repair = { initial: ['repair.md'] };
  const review = { initial: ['review.md'], repair };
  const priors = [{ match: ['face'], prompts: ['prior.md'] }];
  for (const value of [
    { ...review, priors },
    { ...review, repair: { ...repair, priors } },
    { ...review, initial: ['@priors'] },
    { ...review, tools: ['@priors'] },
    { ...review, repair: { initial: ['@priors'] } },
    { ...review, repair: { ...repair, then: [{ id: 'finish', prompts: ['@priors'] }] } },
  ]) {
    await writeFile(path, JSON.stringify({ main: { initial: ['main.md', '@priors'], priors }, review: value }));
    assert.throws(() => raster.rounds('review'), /agent\.json/);
  }
});

test('既有九轴单组覆盖仍解析到原有文件',()=>{
  const axis=stepKnowledge('nine-axis','step01_video');
  const group='up';
  const files=axis.files('main',group);
  const [round]=axis.rounds('main');
  assert.deepEqual(files,round.prompts.map(file=>join(axis.directory,'prompts/groups',group,file.slice('prompts/'.length))));
  assert.equal(axis.render('main',{},{group}),axis.render('main',{},{group,round}));
});
