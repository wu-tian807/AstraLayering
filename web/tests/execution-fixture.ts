import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentIndex } from '../../.agents/skills/live2d-maker/shared/agents/assignments.ts';
import { writeExecution, type Execution, type Member } from '../../.agents/skills/live2d-maker/workflow/executions.ts';
import { workspaceKey } from '../../.agents/skills/live2d-maker/shared/run-layout.ts';
import { configureRun, readRun, saveRun } from '../../.agents/skills/live2d-maker/workflow/state.ts';

export async function putFile(root: string, path: string, value: unknown = 'fixture') {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
}

// Build the same serialized records as the task writer, without a live CLI.
export async function recordStep(root: string, key: string, state: Execution['state'], options: {
  outputs?: string[]; units?: Member[]; thread?: string; name?: string; unit?: string; targets?: string[];
} = {}) {
  await mkdir(root, {recursive:true});
  const run = await readRun(root) ?? await configureRun({name: basename(root), standard: false}, root);
  const dir = key.split('/').slice(0, 2).join('/');
  const executionId = randomUUID();
  (run.executions ??= {})[key] = executionId;
  const units = [...options.units ?? []];
  const execution: Execution = { executionId, dir, step: key, baseCommit: 'b'.repeat(40), state, units, outputs: options.outputs ?? [] };
  const save = () => writeExecution(root, execution);
  async function agent(name: string, unit = 'main', targets?: string[], thread?: string) {
    const index = await AgentIndex.open(root, 'write');
    const owner = await index.allocate({ id: randomUUID(), step: key, executionId, work: unit, dir, reason: 'start' });
    const requestId = randomUUID(), session = 'agents/' + owner.sessionId;
    const request = session + '/requests/' + requestId;
    const member: Member = { id: unit, assignment: owner.id, requestId, state: execution.state === 'saving' ? 'completed' : execution.state, targets };
    if (member.state === 'pending') member.state = 'running';
    units.push(member);
    await putFile(root, request + '/request.json', { task: { name, step: key, outputDirectory: root } });
    if (thread) await putFile(root, session + '/session.json', { threadId: thread, harness: 'codex' });
    await save();
    return { request, workspace: workspaceKey(owner), member };
  }
  const current = options.name && await agent(options.name, options.unit, options.targets, options.thread);
  await save();
  await saveRun(root, run);
  return { run, agent, execution, save, workspace: current ? current.workspace : 'workspace/' + dir,
    request: current ? current.request : undefined };
}
