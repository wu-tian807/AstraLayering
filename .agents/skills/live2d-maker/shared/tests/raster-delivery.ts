import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentRequest, StepResult } from '../raster/agent.ts';
import { systemTurn } from '../agents/system-tools.ts';
import { prepareWorkspace } from '../agents/workspace.ts';
import type { StepDefinition } from '../raster/steps.ts';

export const isRasterReview = (request: AgentRequest) => request.role === 'review';

// Exercise the same tool receipts and request callback as each CLI.
export async function mockRaster(request: AgentRequest, thread: string) {
  const task = request.task!;
  const context = await prepareWorkspace(task, request.directory);
  const session = context.session ?? join(context.root, 'agents', thread);
  const id = randomUUID(), logDirectory = join(session, 'requests', id);
  await mkdir(logDirectory, { recursive: true });
  await task.onRequest?.(id);
  const threadId = request.threadId ?? thread;
  await writeFile(join(session, 'session.json'), JSON.stringify({ threadId, harness: 'codex' }));
  await request.onEvent({ type: 'thread.started', thread_id: threadId });
  const tools = systemTurn(task, context);
  tools.bind(logDirectory);
  return {
    context, logDirectory,
    call: (name: string, data: unknown) => tools.tools.find(tool => tool.name === name)!.execute(data, new AbortController().signal),
    async finish(summary = 'fixture completed'): Promise<StepResult> {
      await tools.finish();
      await writeFile(join(logDirectory, 'result.json'), JSON.stringify({ status: 'completed', finalResponse: summary, threadId }));
      return { status: 'completed', summary, logDirectory };
    },
  };
}

export async function deliverRasterStep(request: AgentRequest, step: StepDefinition, thread = 'fixture-thread', text = 'fixture'): Promise<StepResult> {
  const reviewer = isRasterReview(request);
  const mock = await mockRaster(request, reviewer ? 'independent-reviewer' : thread);
  if (reviewer) await mock.call('submit_review', { verdict: 'pass', summary: '已逐项检查本测试交付。' });
  else for (const file of step.requiredFiles) await writeFile(join(mock.context.root, file), text + step.id);
  return mock.finish();
}
