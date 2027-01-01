import { loadWorkflowEnvironment, type WorkflowEnvironment, type ModelSelection } from '../harness/environment.ts';
import type { AgentWork } from '../agents/work.ts';
import type { ReviewSource } from '../agents/system-tools.ts';
import { type AgentTask } from '../agents/dispatcher.ts';
import { checkedTurn, type TurnValidator } from '../harness/checked-turn.ts';
import type { ThreadEvent } from '@openai/codex-sdk';
import type { FunctionTool } from '../harness/function-tools.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { parseAgentModel, type AgentStep } from '../agents/models.ts';
import { join } from 'node:path';
import { AgentRuntime, type AgentRetry } from '../agents/runtime.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { validateProviderModel } from '../agents/providers.ts';
import { executionPaths, prepareWorkspace } from '../agents/workspace.ts';

export type StepResult = { logDirectory?: string; status: 'completed' | 'blocked'; summary: string };
export type AgentRequest = {
  task?: AgentTask;
  work?: AgentWork;
  assignment?: AgentTask['assignment'];
  feedback?: ReviewSource;
  role?: 'review' | 'reviewed';
  imageNormalization?: ImageProcessingOptions;
  step?: AgentStep;
  onThreadReplacement?: (oldId: string, reason: string) => Promise<void>;
  prompt: string;
  resumeContext?: string;
  validators?: TurnValidator[];
  verify?: (directory?: string) => Promise<void>;
  directory: string;
  outputDirectory?: string;
  model: string;
  effort: ModelSelection['effort'];
  environment?: WorkflowEnvironment;
  threadId?: string;
  tools?: FunctionTool[];
  signal?: AbortSignal;
  onEvent: (event: ThreadEvent) => Promise<void>;
  onRetry?: (retry: AgentRetry) => Promise<void> | void;
};
export type Agent = (request: AgentRequest) => Promise<StepResult>;
// Every harness runs through the shared session: Codex over the app-server
// protocol, other CLIs through their own adapters.
export async function runAgent(request: AgentRequest, runtime = new AgentRuntime(1), adapter?: Agent): Promise<StepResult> {
  const task = { assignment: request.assignment, cwd: request.directory, outputDirectory: request.outputDirectory, step: request.step };
  const paths = executionPaths(task, request.directory);
  // Keep the configured login and tool providers; image capability is per step.
  const environment = request.environment ?? loadWorkflowEnvironment();
  const selected = adapter ? undefined : parseAgentModel(`${request.model}-${request.effort}`, request.step || 'raster agent');
  if (selected) validateProviderModel(environment.providers, selected, request.step);
  // A rejected model leaves no directories behind.
  await prepareWorkspace(task, request.directory);
  const agents = new AgentDispatcher({ environment, selectedModel: selected, cwd: request.directory, imageNormalization: request.imageNormalization,
    logDirectory: join(request.directory, 'agents'), runtime, onRetry: request.onRetry,
    onEvent: request.onEvent, onThreadReplacement: request.onThreadReplacement });
  const run = adapter ? {
    async run(input: AgentTask) {
      const response = await adapter({ ...request, prompt: input.prompt, task: input });
      if (response.status !== 'completed') throw new Error(response.summary);
      return { text: response.summary, images: [], logDirectory: response.logDirectory };
    },
  } : { run: agents.run.bind(agents), createSession: (id?: string, options?: Parameters<AgentDispatcher['createSession']>[1]) =>
    agents.createSession(id ?? request.threadId, options) };
  return checkedTurn<StepResult, void[]>({
    validators: request.validators,
    agents: run, work: request.work, signal: request.signal,
    task: { ...task, name: request.work?.unit ?? request.step ?? 'raster', prompt: request.prompt,
      resumeContext: request.resumeContext, outputDirectory: paths.outputDirectory, tools: request.tools,
      role: request.role, feedback: request.feedback },
    check: async result => {
      await request.verify?.(result.logDirectory);
      return { status: 'completed', summary: result.text, logDirectory: result.logDirectory };
    },
  });
}
