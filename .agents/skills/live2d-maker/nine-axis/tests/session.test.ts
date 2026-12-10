import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import type { AgentResult, AgentTask, AgentDispatcher } from '../../shared/agents/dispatcher.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import { executionPaths, workspacePrompt } from '../../shared/agents/workspace.ts';
import { knowledgeDirectory, useKnowledge } from '../../shared/knowledge.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { createFramesHead } from '../run.ts';

type Callbacks = NonNullable<Parameters<AgentDispatcher['createSession']>[1]>;
async function put(path: string, value: string) {
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, value);
}

for (const step of ['step02_frames', 'step04_frames'] as const) test(`${step} 单独选帧的会话归属本步，现有恢复可清除它并保留参考帧`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'nine-axis-sessions-')), previous = knowledgeDirectory();
  t.after(async () => { useKnowledge(previous); await rm(root, { recursive: true, force: true }); });
  const section = join(root, 'case/nine-axis'), knowledge = join(root, 'knowledge'), output = join(section, step);
  useKnowledge(knowledge);
  await put(join(knowledge, 'shared/prompts/runtime/agent-turn.md'), 'Session task root: {uri:.}');
  await put(join(knowledge,'head-nine-axis',step,'agent.json'),JSON.stringify({main:{initial:['prompts/main.md'],tools:[]}}));
  await put(join(knowledge,'head-nine-axis',step,'prompts/main.md'),'choose frames');
  await put(join(output,'.running'),'');
  const names=step==='step02_frames'?['left','up','down']:['left-up','left-down'];
  const videos=join(section,step==='step02_frames'?'step01_video':'step03_angles/video');
  for (const view of names) await put(join(videos, view + '.mp4'), 'fixture video');
  const png=await sharp({create:{width:4,height:4,channels:3,background:'#888'}}).png().toBuffer();
  const agents={
    async run(): Promise<AgentResult> {assert.fail('frames use their saved step session');},
    createSession(id?:string,options:Callbacks={}) {return {
      async run(task: AgentTask): Promise<AgentResult> {
        assert.equal(task.prompt, workspacePrompt('choose frames', executionPaths({ cwd: section, outputDirectory: output }, section)));
        await options.onSessionStarted?.(id??'frames-thread','codex');
        for(const name of names) for(const file of [`${name}.png`,`frames/${name}.png`]) { await mkdir(dirname(join(output,file)),{recursive:true}); await writeFile(join(output,file),png); }
        await put(join(output,'selected-frames.json'),JSON.stringify({version:1,frames:Object.fromEntries(names.map(name=>[name,{video:join(videos,name+'.mp4'),path:name+'.png',frameIndex:0,reason:'fixture'}]))}));
        return {text:'{"error":null}',images:[],threadId:'frames-thread',harness:'codex'};
      }, async close() {},
    };},
  };
  await createFramesHead(agents,async()=>[],step,undefined,section)(output,'choose frames');
  assert.equal((await readStepSession(section,step))?.threadId,'frames-thread');
  assert.equal(await readStepSession(section,step+'/frames'),undefined);
  await applyStepAction({name:'case',dir:root,section:'nine-axis',step,action:'resume'});
  assert.equal(await readStepSession(section,step),undefined);
  assert.deepEqual(await readFile(join(output,names[0]+'.png')),png);
});
