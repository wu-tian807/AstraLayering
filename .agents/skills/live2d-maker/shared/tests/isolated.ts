import { basename, dirname, join } from 'node:path';
import { AgentIndex } from '../agents/assignments.ts';
import { readNativeSession } from '../agents/session-data.ts';
import { runLayout } from '../run-layout.ts';
import { taskDirectory } from '../paths.ts';
import { prepareReferences as person } from '../../part-layering/preparation.ts';
import { prepareReferences as clothing } from '../../clothing-part-layering/preparation.ts';
import { runSvgLayering as layer } from '../part/layer-scheduler.ts';
import { managedTask } from './managed-task.ts';
import { readRun } from '../../workflow/state.ts';
import { readExecution, steps, writeExecution } from '../../workflow/executions.ts';

export async function isolated<T>(root: string, run: () => Promise<T>, standard?: boolean) {
  if (steps.getStore()) return run();
  const task = await managedTask(root, standard);
  for (const key of Object.keys(task.state.executions ?? {})) {
    const execution = await task.execution(key);
    if (execution.state === 'failed') await task.recover(key, 'continue');
  }
  return task.run(run);
}

export const preparePerson: typeof person = (...args) =>
  isolated(taskDirectory(args[0].runName, args[0].dir), () => person(...args), args[0].standard);
export const prepareClothing: typeof clothing = (...args) =>
  isolated(taskDirectory(args[0].runName, args[0].dir), () => clothing(...args));
export const runSvgLayering: typeof layer = (...args) =>
  isolated(dirname(args[0].directory), () => layer(...args));

export async function recorded(step: string) {
  const section = dirname(step), root = dirname(section);
  const id = (await readRun(root))?.executions?.[basename(section) + '/' + basename(step)];
  if (!id) throw Error('missing execution: ' + step);
  return readExecution(root, id);
}

export async function interruptStep(step: string) {
  const execution = await recorded(step);
  await writeExecution(dirname(dirname(step)), { ...execution, state: 'interrupted' });
}

export async function draftDirectory(section: string, id: string) {
  const entry = await recorded(join(section, id));
  return join(dirname(section), 'workspace', entry.dir, 'step-' + entry.executionId);
}

export async function readRoleSession(directory: string, role: string, scope?: string) {
  const root = dirname(directory), index = await AgentIndex.open(root);
  const ids = (await readRun(root))?.executions;
  const owner = [...index.entries()].reverse().find(item =>
    item.step.startsWith(basename(directory) + '/') && ids?.[item.step] === item.executionId &&
    item.work === [role, scope].filter(Boolean).join('/'));
  if (owner) return readNativeSession(await runLayout(root).session(owner.sessionId));
}
