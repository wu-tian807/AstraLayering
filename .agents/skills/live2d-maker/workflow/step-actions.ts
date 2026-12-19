import { join } from 'node:path';
import { AgentIndex } from '../shared/agents/assignments.ts';
import { readNativeSession } from '../shared/agents/session-data.ts';
import { runLayout } from '../shared/run-layout.ts';
import { taskRootOf } from '../shared/task-paths.ts';
import { hasFile } from '../shared/step-section.ts';
import { isModelSection, groupDepth, layerItem, partSteps, stepNeedsRecovery, stepNumber, stepPattern } from '../shared/step-paths.js';
import { readClothingDecision } from '../shared/part/dressup.ts';
import { sectionIds, type SectionId } from '../shared/workflow-graph.ts';
import { isNativeBodyStep } from '../shared/body-nine-axis.ts';
import { facialRigSteps } from '../shared/facial-rig.ts';
import { defaultMotionSteps } from '../shared/default-motion.ts';
import { nineAxisProgressSteps } from '../shared/nine-axis.ts';
import { readExecution } from './executions.ts';
import { recoverExecution } from './recovery.ts';
import { historyReader } from './task-history.ts';
import { requireCurrentLayout } from './layout.ts';
import { acquireTaskLock, directoryFor, readRun, sectionId, selectedSections, taskRoute, type TaskOptions } from './state.ts';

export const stepActions = ['continue', 'resume', 'retry'] as const;
export type StepAction = typeof stepActions[number];
// Steps are logical keys. Output paths are always task-relative.
export type StepEntry = { id: string; status: 'completed' | 'running'; session: boolean; threadId?: string; missing?: string[] };

const partSections: readonly SectionId[] = ['part-layering', 'clothing-part-layering'];
const safeSegment = (segment: string) => !!segment && segment !== '.' && segment !== '..' && !/[\\\0]/.test(segment);
// Support layer-level selection and explicit group targets without walking the filesystem.
const itemSteps: readonly string[] = [partSteps.outline, partSteps.children];
export function validStepId(section: SectionId, id: string): boolean {
  if (typeof id !== 'string' || !id.split('/').every(safeSegment)) return false;
  if (section === 'nine-axis') return nineAxisProgressSteps.includes(id);
  if (section === 'body-nine-axis') return isNativeBodyStep(id);
  if (section === 'facial-rig') return facialRigSteps.some(step => step === id);
  if (section === 'default-motion') return defaultMotionSteps.some(step => step === id);
  const [step, ...items] = id.split('/'), item = items.join('/');
  if (!stepPattern.test(step)) return false;
  if (!partSections.includes(section)) return !items.length;
  if (itemSteps.includes(step)) return /^[\p{L}\p{N}_-]+(?:\/children\/[\p{L}\p{N}_-]+)*$/u.test(item);
  return !items.length && (stepNumber(step)! < stepNumber(partSteps.initial)! ||
    step === partSteps.initial || step === partSteps.merge || step === partSteps.occlusion);
}

export const sectionRoot = (directory: string, section: SectionId): string => join(directory, section);

export async function listSteps(root: string, section: SectionId): Promise<StepEntry[]> {
  const directory = taskRootOf(root);
  const run = await requireCurrentLayout(directory);
  const rows: StepEntry[] = [];
  if (!run || run.archive) return rows;
  const index = await AgentIndex.open(directory);
  const layout = runLayout(directory);
  for (const [key, executionId] of Object.entries(run.executions ?? {})) {
    if (!key.startsWith(section + '/')) continue;
    const execution = await readExecution(directory, executionId);
    if (execution.step !== key) throw Error('步骤记录不一致：' + key);
    if (execution.state === 'pending') continue;
    const status = execution.state === 'completed' ? 'completed' : 'running';
    const missing = [];
    if (status === 'completed') for (const file of execution.outputs ?? []) {
      if (!execution.optional?.includes(file) && !await hasFile(join(directory, file))) missing.push(file);
    }
    let threadId: string | undefined;
    for (const unit of [...execution.units].reverse()) {
      if (!unit.assignment || unit.replace) continue;
      const assignment = index.assignment(unit.assignment);
      if (!assignment || assignment.executionId !== executionId) continue;
      threadId = (await readNativeSession(await layout.session(assignment.sessionId)))?.threadId;
      if (threadId) break;
    }
    rows.push({ id: key.slice(section.length + 1), status, session: !!threadId,
      ...(threadId && { threadId }), ...(missing.length && { missing }) });
  }
  return rows;
}

export async function applyStepAction(options: Pick<TaskOptions, 'name' | 'dir'> & { section: string; step: string; action: string }): Promise<string> {
  const section = sectionId(options.section);
  if (!(stepActions as readonly string[]).includes(options.action)) throw new Error('未知操作：' + options.action + '；可选：' + stepActions.join(', '));
  const whole = options.step === '';
  if (whole ? options.action !== 'continue' : !validStepId(section, options.step)) throw new Error(`${section} 没有步骤 ${options.step}`);
  const directory = directoryFor(options);
  // The task lock keeps a running coordinator and a second recovery out.
  const release = await acquireTaskLock(directory);
  try {
    if (section.startsWith('clothing-')) {
      const decision = await readClothingDecision(directory, undefined);
      if (decision?.dressed === false && decision.source) throw new Error('此任务的衣服管线无需执行。');
    }
    if (whole) return await actOnSection(directory, section, 'continue').then(messages =>
      messages.join('\n') || section + ' 保留全部产物，下次运行续跑。');
    return await actOnStep(directory, section, options.step, options.action as StepAction);
  } finally { await release(); }
}

async function actOnSection(directory: string, section: SectionId, action: StepAction) {
  const messages = [];
  const steps = await listSteps(sectionRoot(directory, section), section);
  for (const step of steps) {
    if (stepNeedsRecovery(step, action)) messages.push(await actOnStep(directory, section, step.id, action));
  }
  return messages;
}

export async function applyTaskAction(options: Pick<TaskOptions, 'name' | 'dir' | 'from' | 'to' | 'live' | 'normalDepth' | 'clothingMode'> & { action: string; section?: SectionId }): Promise<string> {
  if (!(stepActions as readonly string[]).includes(options.action)) throw new Error('未知操作：' + options.action + '；可选：' + stepActions.join(', '));
  const action = options.action as StepAction, directory = directoryFor(options);
  const release = await acquireTaskLock(directory);
  try {
    const messages: string[] = [];
    const saved = options.section ? undefined : await readRun(directory);
    const route = taskRoute(options, saved);
    const selected = selectedSections(route.from, route.to, route.normalDepth, route.clothingMode);
    const clothing = !options.section || options.section.startsWith('clothing-')
      ? await readClothingDecision(directory, options.section ? undefined : route.clothingMode)
      : undefined;
    for (const section of options.section ? [sectionId(options.section)] : sectionIds) {
      if (!options.section && (section === 'normal-depth' || isModelSection(section)) && !selected.includes(section)) continue;
      if (clothing?.dressed === false && clothing.source && section.startsWith('clothing-')) {
        if (options.section) throw new Error('此任务的衣服管线无需执行。');
        continue;
      }
      messages.push(...await actOnSection(directory, section, action));
    }
    if (!messages.length) {
      if (action !== 'continue') throw new Error(`没有中断或失败的步骤可${action === 'resume' ? '恢复' : '重试'}；继续运行即可。`);
      return '没有中断或失败的步骤，保留全部产物，从未完成处续跑。';
    }
    return messages.join('\n');
  } finally { await release(); }
}

async function actOnStep(directory: string, section: SectionId, step: string, action: StepAction): Promise<string> {
  const saved = await requireCurrentLayout(directory);
  if (saved?.archive) throw Error('交付包不能续跑，请选择原任务。');
  const ids = saved?.executions;
  let key = section + '/' + step;
  let target: string | undefined;
  if (ids && !ids[key] && partSections.includes(section)) {
    const [groupStep, ...segments] = step.split('/');
    if (itemSteps.includes(groupStep) && segments.length) {
      target = segments.filter((_, i) => !(i % 2)).join('/');
      key = section + '/' + groupStep + '/' + layerItem(groupDepth(target));
    }
  }
  if (!saved || !ids?.[key]) throw Error('尚未启动该步骤：' + key);
  return recoverExecution(directory, saved, key, action, await historyReader.open(directory), target);
}
