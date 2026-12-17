import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AgentTask } from './dispatcher.ts';
import type { FunctionTool } from '../harness/function-tools.ts';
import { runtimePrompt } from '../knowledge.ts';
import { stageStep, type PreparationStage } from '../part/preparation-steps.ts';
import { clothingPreparationStep, partSteps, shadowStep } from '../step-paths.js';
import { taskRootOf } from '../task-paths.ts';
import { runLayout, workspaceKey } from '../run-layout.ts';

// root is the single base of every relative path an agent reads or writes.
export type ExecutionPaths = { root: string; directory: string; outputDirectory: string; workspace: string; session?: string };
type WorkspaceTask = Pick<AgentTask, 'cwd' | 'outputDirectory' | 'assignment'> & { step?: string };

// The CLI works in the step's workspace, where drafts go;
// relative task/tool paths still use the task root. Callers name their step directory; the step id covers those with a
// fixed one, and anything else works in its own directory rather than a guessed step.
export function executionPaths(task: WorkspaceTask, fallback: string): ExecutionPaths {
  const directory = resolve(task.cwd || fallback);
  if (task.assignment) {
    const root = taskRootOf(directory);
    return { root, directory, outputDirectory: root, workspace: join(root, workspaceKey(task.assignment)) };
  }
  const outputDirectory = resolve(directory, task.outputDirectory || stepDirectory(task.step) || '.');
  return { root: taskRootOf(directory), directory, outputDirectory, workspace: join(outputDirectory, 'workspace') };
}

export function stepDirectory(step: string | undefined): string | undefined {
  const raster = step?.match(/(?:^|_)raster_(step\d+)/)?.[1];
  const preparation = ({ part_subject_selection: 'subject', part_standardize: 'standard',
    part_simplify: 'simplified', part_base_subject: 'base' } as Record<string, PreparationStage>)[step || ''];
  return raster || (preparation ? stageStep(preparation)
    : step === 'clothing_preparation' ? clothingPreparationStep
    : step === 'assembly' ? 'step01'
    : step === 'shadow_mask' ? shadowStep('mask') : step === 'shadow_maps' ? shadowStep('normal-depth')
    : step?.endsWith('initial_groups') ? partSteps.initial
      : step?.endsWith('occlusion') ? partSteps.occlusion : undefined);
}

export async function prepareWorkspace(task: WorkspaceTask, fallback: string): Promise<ExecutionPaths> {
  const paths = executionPaths(task, fallback);
  if (task.assignment) {
    const layout = runLayout(paths.root);
    await layout.workspace(task.assignment);
    paths.session = await layout.session(task.assignment.sessionId);
    await mkdir(paths.session, { recursive: true, mode: 0o700 });
  }
  await mkdir(paths.workspace, { recursive: true });
  return paths;
}

export function workspacePrompt(prompt: string, paths: ExecutionPaths): string {
  // The path conventions follow the task once; the CLI works in the workspace.
  const conventions = runtimePrompt('agent-turn', {}, { taskRoot: paths.root });
  const references = paths.session ? join(paths.session, 'references') : undefined;
  const hint = references && existsSync(references) ? '\n本会话的只读参考目录为 ' + references : '';
  return prompt.includes(conventions) ? prompt : `${prompt}\n\n${conventions}${hint}`;
}

export function workspaceTools(tools: readonly FunctionTool[], paths: ExecutionPaths): FunctionTool[] {
  return tools.map(tool => ({ ...tool, execute: (args, signal) => tool.execute(args, signal, paths) }));
}
