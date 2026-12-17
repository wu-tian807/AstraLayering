import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import type { AgentResult, AgentTask, AgentDispatcher } from '../../shared/agents/dispatcher.ts';
import { managedTask, mockRequest } from '../../shared/tests/managed-task.ts';
import { runSection } from '../../shared/step-section.ts';
import { executionPaths, workspacePrompt } from '../../shared/agents/workspace.ts';
import { knowledgeDirectory, useKnowledge } from '../../shared/knowledge.ts';
import { listSteps } from '../../workflow/step-actions.ts';
import { createFramesHead } from '../run.ts';

type Callbacks = NonNullable<Parameters<AgentDispatcher['createSession']>[1]>;
async function put(path: string, value: string) {
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, value);
}

test('Step02 单独选帧的会话归属本步，保存参考帧和通过的最终回复', async t => {
  const step = 'step02_frames';
  const root = await mkdtemp(join(tmpdir(), 'nine-axis-sessions-')), previous = knowledgeDirectory();
  t.after(async () => { useKnowledge(previous); await rm(root, { recursive: true, force: true }); });
  const section = join(root, 'case/nine-axis'), knowledge = join(root, 'knowledge'), output = join(root, 'case/frames');
  useKnowledge(knowledge);
  await put(join(knowledge, 'shared/prompts/runtime/agent-turn.md'), 'Session task root: {uri:.}');
  await put(join(knowledge,'head-nine-axis',step,'agent.json'),JSON.stringify({main:{initial:['prompts/main.md'],tools:[]}}));
  await put(join(knowledge,'head-nine-axis',step,'prompts/main.md'),'choose frames');
  await mkdir(output, {recursive:true});
  const manager = await managedTask(dirname(section));
  const names=['left','up','down'];
  const videos=join(root,'case/videos');
  for (const view of names) await put(join(videos, view + '.mp4'), 'fixture video');
  const png=await sharp({create:{width:4,height:4,channels:3,background:'#888'}}).png().toBuffer();
  const agents={
    async run(): Promise<AgentResult> {assert.fail('frames use their saved step session');},
    createSession(id?:string,options:Callbacks={}) {return {
      async run(task: AgentTask): Promise<AgentResult> {
        assert.equal(task.prompt, workspacePrompt('choose frames', executionPaths(task, section)));
        const finish = await mockRequest(task, 'frames-thread');
        for(const name of names) for(const file of [`${name}.png`,`frames/${name}.png`]) { await mkdir(dirname(join(output,file)),{recursive:true}); await writeFile(join(output,file),png); }
        await put(join(output,'selected-frames.json'),JSON.stringify({version:1,frames:Object.fromEntries(names.map(name=>[name,{video:join(videos,name+'.mp4'),path:name+'.png',frameIndex:0,reason:'fixture'}]))}));
        return finish('已选帧');
      }, async close() {},
    };},
  };
  await manager.run(() => runSection({ directory: section, steps: [{ number: 2, id: step, outputs: ['frames/selected-frames.json'] }],
    async step() { return () => createFramesHead(agents, async () => [], undefined, section)(output, 'choose frames'); } }));
  assert.deepEqual((await listSteps(section,'nine-axis')).map(item => [item.id, item.threadId]), [[step, 'frames-thread']]);
  assert.deepEqual(await readFile(join(output,names[0]+'.png')),png);
});
