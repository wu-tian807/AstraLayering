import { managedTask } from './managed-task.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { AgentBlocked, blockerSink, readDecision, systemTurn } from '../agents/system-tools.ts';
import { renderKnowledge } from '../knowledge.ts';
import { renderImageTool, traceStep } from '../prompt-bindings.ts';
import { checkedTurn } from '../harness/checked-turn.ts';
import { retryableAgentError } from '../agents/runtime.ts';
import { createMcpBridge } from '../agents/mcp.ts';
import { runSection, StepInputError } from '../step-section.ts';
import { AgentDispatcher, type AgentTask } from '../agents/dispatcher.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { runCliTask } from '../agents/cli.ts';
import { parseAgentModel } from '../agents/models.ts';

const scope = { assignment: 'm1', executionId: 'e1', unit: 'review-01', revision: 'drawing-a' };
const task: AgentTask = { name: 'step', prompt: 'work', scope };
const signal = new AbortController().signal;

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'astra-system-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'agents/session/requests/r1');
  const workspace = join(root, 'workspace/raster-layering/step01/001');
  await mkdir(directory, { recursive: true });
  await mkdir(workspace, { recursive: true });
  const context = { root, directory: root, workspace, outputDirectory: root };
  function bind(input: AgentTask = task) {
    const turn = systemTurn(input, context);
    turn.bind(directory);
    return { ...turn, call: (name: string, data: unknown) => turn.tools.find(tool => tool.name === name)!.execute(data, signal) };
  }
  return { directory, workspace, bind, root };
}

test('all roles receive one blocker including empty business tools, only reviewer can submit', async t => {
  const { bind } = await fixture(t);
  const tools = bind().tools;
  assert.deepEqual(tools.map(tool => tool.name), ['report_blocker']);
  const reviewer = bind({ ...task, role: 'review', tools: [...tools, ...tools] });
  assert.deepEqual(reviewer.tools.map(tool => tool.name), ['report_blocker', 'submit_review']);
  const reviewed = bind({ ...task, role: 'reviewed', tools: reviewer.tools });
  assert.deepEqual(reviewed.tools.map(tool => tool.name), ['report_blocker', 'read_review']);
  await assert.rejects(reviewed.call('read_review', {}));
});

test('accepted blocker wins over existing output and prevents retries and late calls', async t => {
  const { root, directory, bind } = await fixture(t);
  await writeFile(join(root, 'character.kra'), 'sample');
  const events: AgentBlocked[] = [];
  const turn = blockerSink.run(error => events.push(error), () => bind());
  const submit = (args: unknown) => turn.call('report_blocker', args);
  await assert.rejects(submit({ reason: '   ' }));
  await assert.rejects(submit({ reason: 'a', files: ['../other'] }));
  await assert.rejects(submit({ reason: 'a', files: ['agents/agent.jsonl'] }));
  assert.equal(await readDecision(directory, false, scope), undefined);
  let calls = 0;
  const agents = { async run(): Promise<never> {
    calls++;
    await submit({ reason: '图层粘连', files: [join(root, 'character.kra')] });
    await turn.finish();
    throw new Error('unexpected success');
  } };
  await assert.rejects(checkedTurn({ task, agents, check: () => assert.fail() }), error =>
    error instanceof AgentBlocked && !retryableAgentError(error) && error.message === '图层粘连');
  assert.equal(calls, 1);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].files, ['character.kra']);
  assert.equal((await readDecision(directory, false, scope))?.verdict, 'blocked');
  await assert.rejects(submit({ reason: '迟到' }));
});

test('MCP review persists once and a new reviewed turn reads the exact revision without an event log', async t => {
  const { bind, directory, workspace } = await fixture(t);
  const turn = bind({ ...task, role: 'review' });
  const bridge = await createMcpBridge(turn.tools, signal);
  t.after(() => bridge.close());
  const invoke = async (name: string, args: unknown) => {
    const response = await fetch(bridge.env.LAYERING_MCP_URL, { method: 'POST',
      headers: { Authorization: 'Bearer ' + bridge.env.LAYERING_MCP_TOKEN },
      body: JSON.stringify({ id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return (await response.json()).result;
  };
  assert.ok((await invoke('submit_review', { verdict: 'revise', summary: '缺问题清单' })).isError);
  const proof = join(workspace, 'inspection.png');
  await writeFile(proof, 'evidence');
  const report = { verdict: 'revise', summary: '修正边缘', issues: [{ id: '1', description: '修复袖口' }], evidence: [proof] };
  assert.equal((await invoke('submit_review', report)).isError, false);
  assert.equal((await invoke('submit_review', report)).isError, false);
  assert.ok((await invoke('report_blocker', { reason: 'conflict' })).isError);
  const saved = await readDecision(directory, true, scope);
  assert.deepEqual(saved, { ...report, evidence: ['workspace/raster-layering/step01/001/inspection.png'] });
  await assert.rejects(readDecision(directory, true, { ...scope, revision: 'old' }));
  await writeFile(join(directory, 'events.jsonl'), '{"verdict":"pass"}\n');
  const reviewed = bind({ ...task, role: 'reviewed', feedback: { directory, scope } });
  const reply = (await reviewed.call('read_review', {})).contentItems[0];
  assert.equal(reply.type, 'inputText');
  assert.deepEqual(JSON.parse(reply.text), saved);
});

test('a reviewer blocker and review race for a single request receipt', async t => {
  const { bind, directory } = await fixture(t);
  const turn = bind({ ...task, role: 'review' });
  const results = await Promise.allSettled([turn.call('report_blocker', { reason: '不可修复' }),
    turn.call('submit_review', { verdict: 'pass', summary: 'late' })]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected']);
  assert.equal((await readDecision(directory, true, scope))?.verdict, 'blocked');
  assert.equal(await readDecision(directory, false, scope), undefined);
  await assert.rejects(turn.finish(), AgentBlocked);
});

for (const harness of ['codex', 'claude', 'agv'] as const) for (const reviewer of [false, true]) {
  test(harness + (reviewer ? ' submits a review' : ' blocks a plain turn'), { timeout: 15000 }, async t => {
    nodeExecutables(t);
    const { root } = await fixture(t);
    const input: AgentTask = { ...task, cwd: root, role: reviewer ? 'review' : undefined, onlyTools: [] };
    const call = reviewer ? { tool: 'submit_review', arguments: { verdict: 'pass', summary: 'ok' } }
      : { tool: 'report_blocker', arguments: { reason: '图层粘连' } };
    const run = async () => {
      const logDirectory = join(root, 'agents');
      if (harness === 'codex') {
        const server = await fakeAppServer(root, [call]);
        return new AgentDispatcher({ environment: loadWorkflowEnvironment({}, root), cwd: root, logDirectory,
          codexPathOverride: server.executable }).run(input);
      }
      const executable = join(root, 'fake.mjs');
      await writeFile(executable, `#!${process.execPath}
for await (const chunk of process.stdin) {}
const call = ${JSON.stringify(call)};
const response = await fetch(process.env.LAYERING_MCP_URL, {method:'POST',
  headers:{Authorization:'Bearer '+process.env.LAYERING_MCP_TOKEN},
  body:JSON.stringify({id:1,method:'tools/call',params:{name:call.tool,arguments:call.arguments}})});
if ((await response.json()).result.isError) process.exit(1);
console.log(JSON.stringify(${harness === 'claude'
        ? "{type:'result',session_id:'cli',result:'done'}"
        : "{event:'result',result:{conversation_id:'cli',status:'SUCCESS',response:'done'}}"}));
`, { mode: 0o700 });
      const model = parseAgentModel(harness === 'claude' ? 'claude-sonnet-5-5-high' : 'gemini-4-argon-high', 'test');
      const env = loadWorkflowEnvironment({ [harness + '_path']: executable, CLAUDE_CONFIG_DIR: join(root, 'empty') }, root);
      return runCliTask(input, model, env, { cwd: root, logDirectory }, signal);
    };
    if (!reviewer) {
      await assert.rejects(run(), error => error instanceof AgentBlocked && error.message === '图层粘连');
      return;
    }
    const result = await traceStep({ executionId: 'e1', step: 'sample/step01', dir: 'sample/step01',
      state: 'running', baseCommit: 'a'.repeat(40), inputs: ['drawing.kra'], units: [] }, () => {
      const template = '{uri:drawing.kra} {review_round} {image_generation_tool_name}';
      input.prompt = renderImageTool(renderKnowledge(template, { review_round: '2' }, {
        source: join(root, 'phase.md'), knowledge: root, taskRoot: root,
        versions: { 'drawing.kra': { path: join(root, '.cache/source/drawing.kra'), commit: 'b'.repeat(40) } },
      }), 'sample-tool');
      return run();
    });
    const metadata = JSON.parse(await readFile(join(result.logDirectory!, 'request.json'), 'utf8'));
    assert.equal(await readFile(join(result.logDirectory!, 'prompt.md'), 'utf8'), metadata.prompt);
    const entries = metadata.promptBindings.filter((b: any) => b.source === 'phase.md');
    assert.deepEqual(entries.map((entry: any) => entry.value), [join(root, '.cache/source/drawing.kra'), '2', 'sample-tool']);
    assert.equal(entries[0].inputRevision, 'b'.repeat(40));
    assert.equal(entries[0].taskPath, 'drawing.kra');
    assert.equal(entries[0].access, 'read');
    assert.deepEqual(await readDecision(result.logDirectory!, true, scope), call.arguments);
  });
}

test('input contract precedes step start, follows selection and rechecks on continue', async t => {
  const { root } = await fixture(t);
  let clothes = true, starts = 0;
  const task = await managedTask(root);
  const run = () => task.run(() => runSection({ directory: join(root, 'character-assembly'), steps: [{ number: 1, outputs: [], inputs: () => clothes ? [
    { path: 'clothing.kra', source: 'clothing-raster-layering', async check(path) {
      if (await readFile(path, 'utf8') !== 'valid') throw new Error('invalid KRA');
    } },
  ] : [] }], async step() { starts++; return async () => {}; }, async finished() { return false; } }));
  await assert.rejects(run(), error => error instanceof StepInputError && error.message.includes('clothing-raster-layering'));
  assert.deepEqual(task.state.executions, {});
  await writeFile(join(root, 'clothing.kra'), 'broken');
  await assert.rejects(run(), /invalid KRA/);
  assert.equal(starts, 0);
  await writeFile(join(root, 'clothing.kra'), 'valid');
  await run();
  await rm(join(root, 'clothing.kra'));
  await assert.rejects(run(), StepInputError);
  assert.equal(starts, 1);
  clothes = false;
  await run();
  assert.equal(starts, 2);
});
