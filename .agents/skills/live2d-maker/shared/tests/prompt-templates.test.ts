import assert from 'node:assert/strict';
import {appendFile,cp,mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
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
    const prompt=stepKnowledge(section,step).render('main',{width:'24',height:'32',input:join(root,'input.png')},{taskRoot:root});
    assert.doesNotMatch(prompt,/\{[a-z_]+\}/);
    for(const input of inputs) assert.ok(prompt.includes(input), input);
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
    'head-nine-axis/step02_video/references/angles.json',
  ]) {
    const path=join(root,reference);
    await rename(path,path+'.saved');
    assert.throws(()=>checkKnowledge(root),error=>String(error).includes(reference.split('/').at(-1)!));
    await rename(path+'.saved',path);
  }

  const outline=stepKnowledge('part-layering','step09_outline',root);
  for (const [step, name] of [['step09_outline', '5-部位先验.md'], ['step12_children', '10-部位拆分先验.md']]) {
    const prior=join(stepKnowledge('part-layering',step,root).directory,'prompts',name);
    const original=await readFile(prior);
    await writeFile(prior,' \n');
    assert.throws(()=>checkKnowledge(root),error=>String(error).includes(name));
    await writeFile(prior,'{reference:missing.png}');
    assert.throws(()=>checkKnowledge(root),/reference:missing\.png/);
    await writeFile(prior,original);
  }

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
  const hair=stepKnowledge('nine-axis','step08_hair',root);
  const agentPath=join(hair.directory,'agent.json');
  const config=JSON.parse(await readFile(join(defaultKnowledgeDirectory,'head-nine-axis/step08_hair/agent.json'),'utf8'));
  const originalRounds=config.main.then;
  await mkdir(hair.directory,{recursive:true});
  const write=(then: unknown[])=>writeFile(agentPath,JSON.stringify({main:{...config.main,then}}));

  await write(originalRounds);
  assert.deepEqual(hair.rounds('main'),[{id:'initial',prompts:config.main.initial},...originalRounds]);
  const repeat=[{...originalRounds[0],repeat:false},{...originalRounds[1],repeat:true}];
  await write(repeat);
  assert.deepEqual(hair.rounds('main'),[{id:'initial',prompts:config.main.initial},...repeat]);

  for (const then of [
    [{...originalRounds[0],repeat:true},originalRounds[1]],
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

test('只在 main 的分组先验路径接受 {group}',async t=>{
  const root=await temporaryKnowledge(t);
  const outline=stepKnowledge('part-layering','step09_outline',root);
  await mkdir(outline.directory,{recursive:true});
  const path=join(outline.directory,'agent.json');
  for (const invalid of [
    'prompts/{group}/prior.md',
    'shared/prompts/groups/{group}/prior.md',
    'prompts/groups/{group}/',
    'prompts/groups/{group}/../prior.md',
    'prompts/groups/{group}/nested\\..\\prior.md',
    'prompts/groups/{group}/nested/{group}.md',
  ]) {
    for (const main of [
      {initial:[invalid]},
      {initial:['generic.md'],then:[{id:'layer',prompts:[invalid]}]},
    ]) {
      await writeFile(path,JSON.stringify({main}));
      assert.throws(()=>outline.rounds('main'),/\{group\}/);
    }
  }
  const raster=stepKnowledge('raster-layering','step01',root);
  await mkdir(raster.directory,{recursive:true});
  await writeFile(join(raster.directory,'agent.json'),JSON.stringify({
    main:{initial:['main.md']},
    review:{initial:['prompts/groups/{group}/prior.md'],repair:{initial:['repair.md']}},
  }));
  assert.throws(()=>raster.rounds('review'),/\{group\}/);
});

test('既有九轴单组覆盖仍解析到原有文件',()=>{
  const axis=stepKnowledge('nine-axis','step04_angles/video');
  const group='left-up';
  const files=axis.files('main',group);
  const [round]=axis.rounds('main');
  assert.deepEqual(files,round.prompts.map(file=>join(axis.directory,'prompts/groups',group,file.slice('prompts/'.length))));
  assert.equal(axis.render('main',{},{group}),axis.render('main',{},{group,round}));
});
