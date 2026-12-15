import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { readStep, type StepStatus } from '../shared/step-chain.ts';
import { missingDeliveries, nativeHeadStep, stepDeliveries } from '../shared/step-deliveries.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { optionalTables } from '../shared/deformer/snapshot-chain.ts';
import { readStepTable, STEP_FILES } from '../shared/deformer/snapshot.js';
import { fromTaskPath, taskRootOf } from '../shared/task-paths.ts';
import { within } from '../shared/raster/run-store.ts';
import { clearStepSession, readStepSession } from '../shared/agents/step-session.ts';
import { invalidatePartArtifacts } from '../shared/part/part-steps.ts';
import { clearRoleSession, drawSessionLookup, latestRoleSession, roleForPartStep, rolesInvalidatedByPartRetry, type PartSessionRole } from '../shared/part/role-session.ts';
import { clothingPreparationStep, partSteps, standardReferenceSteps, stepNeedsRecovery, stepNumber, stepPattern } from '../shared/step-paths.js';
import { readClothingDecision } from '../shared/part/dressup.ts';
import { sectionIds, type SectionId } from '../shared/paths.ts';
import { migrateHairDirectory } from '../nine-axis/hair-migration.ts';
import { headHairStep, legacyHairStep, legacyHeadArtifacts, legacyHeadSteps, headModels, headModelSteps, headVtubeStep, headPhysicsStep, headRollStep, nineAxisProgressSteps, nineAxisBranchSteps, nineAxisPitchSteps } from '../shared/nine-axis.ts';
import { acquireTaskLock, directoryFor, readRun, sectionId, selectedSections, taskRoute, type TaskOptions } from './state.ts';

// Step recovery, for one step (CLI --section/--step) or for every step still
// interrupted (web toolbar and CLI, applyTaskAction). Resume includes unmarked
// steps; retry also takes the completed steps that lost a delivery:
//   continue: change nothing; the next run continues the step with its
//             products and session.
//   resume:   drop the step's session and keep its products, so the next run
//             continues them in a new session.
//   retry:    reset the step (directory, its products outside it, session and
//             the agent attempts that worked in it); the next run reruns it
//             from a clean step.
// Every section keeps a step's session in agents/steps/<step>/session.json
// (shared/agents/step-session.ts). Steps without a session (one-shot agents)
// simply rerun when they have no product, so resume equals continue.
// The empty step id continues the whole section.
export const stepActions = ['continue', 'resume', 'retry'] as const;
export type StepAction = typeof stepActions[number];
// missing: the deliveries a completed step lost, relative to the section.
export type StepEntry = { id: string; status: Exclude<StepStatus, 'absent'>; session: boolean; missing?: string[] };

const partSections: readonly SectionId[] = ['part-layering', 'clothing-part-layering'];
const safeSegment = (segment: string) => !!segment && segment !== '.' && segment !== '..' && !/[\\\0]/.test(segment);
// Step ids are the step directories relative to the section (see part-steps.ts and step-section.ts).
const itemSteps: readonly string[] = [partSteps.outline, partSteps.children];
const headPitchStep = 'step09_head-pitch';
export function validStepId(section: SectionId, id: string): boolean {
  if (typeof id !== 'string' || !id.split('/').every(safeSegment)) return false;
  if (section === 'nine-axis') return nineAxisProgressSteps.includes(id) || legacyHeadArtifacts.some(step => step === id) || nineAxisPitchSteps.includes(id);
  const [step, ...items] = id.split('/'), item = items.join('/');
  if (!stepPattern.test(step)) return false;
  if (!partSections.includes(section)) return !items.length;
  if (itemSteps.includes(step)) return /^[\p{L}\p{N}_-]+(?:\/children\/[\p{L}\p{N}_-]+)*$/u.test(item);
  return !items.length && (stepNumber(step)! < stepNumber(partSteps.initial)! ||
    step === partSteps.initial || step === partSteps.merge || step === partSteps.occlusion);
}

export const sectionRoot = (directory: string, section: SectionId): string => join(directory, section);

// Only descend through directories that can contain a valid step ID. In
// particular, agent CLI data and step workspaces are not step directories.
function containsStep(section: SectionId, path: string): boolean {
  if (section === 'nine-axis') {
    return [...nineAxisProgressSteps, ...nineAxisPitchSteps].some(id => id.startsWith(path + '/'));
  }
  if (!partSections.includes(section)) return false;
  const [step, ...items] = path.split('/');
  if (!itemSteps.includes(step)) return false;
  if (!items.length || validStepId(section, path)) return true;
  return path.endsWith('/children') && validStepId(section, path.slice(0, -'/children'.length));
}

// Every marked or unmarked step directory of a section, in path order.
export async function listSteps(root: string, section: SectionId): Promise<StepEntry[]> {
  const ids = new Set<string>(), pending = [''];
  while (pending.length) {
    const parent = pending.pop()!;
    let entries;
    try { entries = await readdir(join(root, parent), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    for (const entry of entries) {
      if (partSections.includes(section) && itemSteps.includes(parent) && entry.name === 'workspace'
          && (await readStep(join(root, parent, entry.name))).status === 'unmarked') continue;
      const id = parent ? `${parent}/${entry.name}` : entry.name;
      if (validStepId(section, id)) ids.add(id);
      if (entry.isDirectory() && containsStep(section, id)) pending.push(id);
    }
  }
  const steps: StepEntry[] = [];
  let drawSession: Awaited<ReturnType<typeof drawSessionLookup>> | undefined;
  for (const id of [...ids].sort()) {
    const { status } = await readStep(join(root, id));
    if (status === 'absent') continue;
    const role = partSections.includes(section) ? roleForPartStep(id) : undefined;
    const session = role === 'draw' ? (drawSession ??= await drawSessionLookup(root))([id])
      : role ? await latestRoleSession(root, role) : await readStepSession(root, id);
    const missing = status === 'completed' ? (await missingDeliveries(root, section, id)).map(path => relative(root, path).split(/[\\/]/).join('/')) : [];
    steps.push({ id, status, session: !!session?.threadId, ...(missing.length ? { missing } : {}) });
  }
  return steps;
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
      const decision = await readClothingDecision(directory, undefined, { inferLegacy: false });
      if (decision?.dressed === false && decision.source) throw new Error('此任务的衣服管线无需执行。');
    }
    const root = sectionRoot(directory, section);
    if (whole) return `${section}：保留全部产物，下次运行续跑。`;
    if (section === 'nine-axis' && (options.step === legacyHairStep || headModelSteps.some(id => id === options.step)
      || options.step === 'step03_angles')) await migrateHairDirectory(root);
    const step = section === 'nine-axis' && options.step === legacyHairStep &&
      (await readStep(join(root, legacyHairStep))).status === 'absent' ? headHairStep : options.step;
    return await actOnStep(root, section, step, options.action as StepAction);
  } finally { await release(); }
}

// The task-wide form the web toolbar uses: the action applies to every step
// still marked .running in every section; interrupted and failed steps both
// keep that marker. Retry also redoes completed steps that lost a delivery.
// Continue with no such step just runs the task on from where it stopped.
export async function applyTaskAction(options: Pick<TaskOptions, 'name' | 'dir' | 'from' | 'to' | 'live' | 'normalDepth' | 'clothingMode'> & { action: string; section?: SectionId }): Promise<string> {
  if (!(stepActions as readonly string[]).includes(options.action)) throw new Error('未知操作：' + options.action + '；可选：' + stepActions.join(', '));
  const action = options.action as StepAction, directory = directoryFor(options);
  const release = await acquireTaskLock(directory);
  try {
    const messages: string[] = [];
    const saved = options.section ? undefined : await readRun(directory);
    const route = taskRoute(options, saved);
    const mapsSelected = selectedSections(route.from, route.to, route.normalDepth, route.clothingMode).includes('normal-depth');
    const clothing = !options.section || options.section.startsWith('clothing-')
      ? await readClothingDecision(directory, options.section ? undefined : route.clothingMode, { inferLegacy: false })
      : undefined;
    for (const section of options.section ? [sectionId(options.section)] : sectionIds) {
      if (section === 'normal-depth' && !options.section && !mapsSelected) continue;
      if (clothing?.dressed === false && clothing.source && section.startsWith('clothing-')) {
        if (options.section) throw new Error('此任务的衣服管线无需执行。');
        continue;
      }
      const root = sectionRoot(directory, section);
      if (section === 'nine-axis' && (options.section || route.to === 'nine-axis')) await migrateHairDirectory(root);
      const steps = await listSteps(root, section);
      const clearedRoles = new Set<PartSessionRole>();
      const pitchRunning = section === 'nine-axis' && steps.some(step => step.id === headPitchStep && step.status === 'running');
      const selected = steps.filter(step => stepNeedsRecovery(step, action)
        || pitchRunning && nineAxisPitchSteps.includes(step.id) && step.status !== 'completed');
      for (const step of selected) {
        // A missing inherited table is repaired on the next normal run.
        // Only an explicit retry should discard the authoring session for it.
        const model = section === 'nine-axis' && headModelSteps.find(id => step.id === id);
        if (model && action === 'retry' && step.status === 'completed' && step.missing?.length) {
          const stage = headModels.stage(model);
          const inherited = optionalTables.filter(key => !stage.writes.includes(key))
            .map(key => model + '/' + STEP_FILES[key]);
          if (stage.previous && step.missing.every(path => inherited.includes(path))) {
            messages.push(model + ' 已保留，续跑时补齐继承的映射、物理或动画文件。');
            continue;
          }
        }
        if (section === 'nine-axis' && step.id === 'step03_angles' && selected.some(child => child.id.startsWith(step.id + '/'))) continue;
        if (section === 'nine-axis' && step.id === headPitchStep && selected.some(child => nineAxisPitchSteps.includes(child.id))) continue;
        if (action === 'retry' && (await readStep(join(root, step.id))).status === 'absent') continue;
        messages.push(`${section}/` + await actOnStep(root, section, step.id, action, clearedRoles));
      }
    }
    if (!messages.length) {
      if (action !== 'continue') throw new Error(`没有中断或失败的步骤可${action === 'resume' ? '恢复' : '重试'}；继续运行即可。`);
      return '没有中断或失败的步骤，保留全部产物，从未完成处续跑。';
    }
    return messages.join('\n');
  } finally { await release(); }
}

async function actOnStep(root: string, section: SectionId, step: string, action: StepAction, clearedRoles = new Set<PartSessionRole>()): Promise<string> {
  const stepDirectory = join(root, step);
  const { status } = await readStep(stepDirectory);
  if (status === 'absent') throw new Error(`步骤 ${section}/${step} 不存在，下次运行会直接执行。`);
  const part = partSections.includes(section);
  const role = part ? roleForPartStep(step) : undefined;
  if (action === 'continue') {
    if (status === 'completed') throw new Error(`步骤 ${step} 已完成；需要重做请选择重试。`);
    return `${step}：保留产物和会话，下次运行继续。`;
  }
  if (action === 'resume') {
    if (status === 'completed') throw new Error(`步骤 ${step} 已完成；只能对中断或失败的步骤恢复。`);
    if (section === 'nine-axis' && ['step03_angles', headPitchStep].includes(step)) {
      const branches = step === headPitchStep ? nineAxisPitchSteps : nineAxisBranchSteps;
      const children = (await listSteps(root, section)).filter(child => branches.includes(child.id) && child.status !== 'completed');
      const messages = [];
      for (const child of children) messages.push(await actOnStep(root, section, child.id, action));
      return messages.join('\n') || `${step}：保留产物，下次运行继续未完成分支。`;
    }
    if (role && clearedRoles.has(role)) return `${step}：共用的 ${role} 会话已清除，保留产物；下次运行在新会话中继续。`;
    const reason = '网页恢复：清除会话，保留产物';
    const dropped = role ? await clearRoleSession(root, role, reason) : await clearStepSession(root, step, reason);
    if (role && dropped) clearedRoles.add(role);
    if (!dropped) return `${step} 没有保存的会话，恢复等同继续：下次运行沿用产物。`;
    return `${step}：已清除会话${dropped.threadId ? ' ' + dropped.threadId : ''}，保留产物；下次运行在新会话中继续。`;
  }
  if (section === 'nine-axis' && step === headPitchStep) {
    const children = (await listSteps(root, section)).filter(child => nineAxisPitchSteps.includes(child.id) && (child.status !== 'completed' || child.missing));
    const messages = [];
    for (const child of children) messages.push(await actOnStep(root, section, child.id, action));
    await reopenHeadPitch(root);
    return [...messages, `${step}：保留已完成方向，下次继续未完成方向并重新合并。`].join('\n');
  }
  if (section === 'nine-axis' && step === 'step03_angles') {
    const [model] = nineAxisBranchSteps;
    if ((await readStep(join(root, model))).status !== 'absent') return actOnStep(root, section, model, action);
    await reopenStage(root);
    return `${step}：下次运行重新制作头部二维模型。`;
  }
  if (part && (role || step === partSteps.merge)) {
    await invalidatePartArtifacts(root, step);
    for (const affected of rolesInvalidatedByPartRetry(step)) {
      await clearRoleSession(root, affected, '重试分层步骤：换新会话');
    }
    const attempts = [stepDirectory, ...(step === partSteps.initial
      ? [join(root, partSteps.outline), join(root, partSteps.children)] : [])];
    let removed = 0;
    for (const directory of attempts) removed += await clearAgentAttempts(root, directory);
    return `${step}：已删除步骤产物、会话${removed ? `和 ${removed} 次 agent 尝试记录` : ''}；下次运行重做该步骤。`;
  }
  // Some preparation products live outside the step directory.
  const outputs: string[] = [];
  if (section === 'part-layering') {
    if (standardReferenceSteps.some(id => id === step) || step === partSteps.simplified || step === partSteps.base) {
      outputs.push(...await stepDeliveries(root, section, step));
    }
    if (step === partSteps.subject) {
      for (const id of standardReferenceSteps) {
        const marker = (await readStep(join(root, id))).status;
        if (marker === 'completed' || marker === 'running') throw new Error('标准参考已开始制作。改选主体请使用新任务。');
      }
      outputs.push(...await stepDeliveries(root, section, step));
    }
    // Historical step IDs still accept explicit recovery for their saved files.
    if (step === 'step03_pose') for (const id of standardReferenceSteps) {
      if ((await readStep(join(root, id))).status !== 'absent') await actOnStep(root, section, id, 'retry');
    }
  }
  if (section === 'clothing-part-layering' && step === clothingPreparationStep) {
    outputs.push(...await stepDeliveries(root, section, step));
  }
  const outside = outputs.filter(path => !within(root, path));
  if (outside.length) throw new Error(`${step} 的产物在管线目录之外（${outside.join('、')}），不能在此重试。`);
  for (const path of outputs) await rm(path, { force: true });
  if (section === 'nine-axis') {
    // Invalidate the tail belonging to the selected generation only.
    const tail = [headPhysicsStep, headVtubeStep] as const;
    const historical = ['step10_head-angle-xy', legacyHeadSteps[headRollStep], legacyHeadSteps[headPhysicsStep]];
    const order: readonly string[] = historical.includes(step) ? historical : tail;
    const index = order.indexOf(step);
    if (index >= 0) for (const id of order.slice(index + 1)) {
      await rm(join(root, id), { recursive: true, force: true });
      await rm(join(root, 'agents', 'steps', id), { recursive: true, force: true });
      await clearAgentAttempts(root, join(root, id));
    }
  }
  const model = section === 'nine-axis' && headModelSteps.find(id => id === step);
  if (model) {
    const stage = headModels.stage(model);
    const downstream = headModelSteps.slice(headModelSteps.indexOf(model) + 1);
    if (stage.writableForms.length || !stage.previous || stage.artwork !== stage.previous.artwork) {
      // Replacing authored geometry invalidates every dependent native snapshot.
      for (const id of downstream.toReversed()) {
        if ((await readStep(join(root, id))).status !== 'absent' && await nativeHeadStep(root, id)) {
          await actOnStep(root, section, id, 'retry');
        }
      }
    } else {
      // A mapping/physics retry invalidates only proven copies up to the next writer.
      const task = taskRootOf(root);
      for (const key of stage.writes) {
        for (const id of downstream) {
          const later = headModels.stage(id);
          if (later.writes.includes(key)) break;
          if (!await nativeHeadStep(root, id)) continue;
          const inherited = await readStepTable(task, later.path, key);
          if (inherited !== undefined && equalJson(inherited, await readStepTable(task, stage.path, key))) {
            await rm(join(root, id, STEP_FILES[key]));
          }
        }
      }
    }
  }
  await rm(stepDirectory, { recursive: true, force: true });
  await rm(join(root, 'agents', 'steps', step), { recursive: true, force: true });
  const attempts = await clearAgentAttempts(root, stepDirectory);
  if (section === 'nine-axis' && nineAxisPitchSteps.includes(step)) await reopenHeadPitch(root);
  else if (section === 'nine-axis' && nineAxisBranchSteps.includes(step)) await reopenStage(root);
  if (section === 'part-layering' && step === 'step03_pose') return `${step}：已清除旧姿态记录，下次沿当前参考准备路线执行。`;
  return `${step}：已删除步骤产物、会话${attempts ? `和 ${attempts} 次 agent 尝试记录` : ''}；下次运行重做该步骤。`;
}

async function reopenHeadPitch(root: string): Promise<void> {
  const parent = join(root, headPitchStep);
  await mkdir(parent, { recursive: true });
  await rm(join(parent, '.completed'), { force: true });
  await writeFile(join(parent, '.running'), '', { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  for (const file of ['deformers.json', 'source.json', 'notes.md']) await rm(join(parent, file), { force: true });
}

async function reopenStage(root: string): Promise<void> {
  const parent = join(root, 'step03_angles');
  await mkdir(parent, { recursive: true });
  await rm(join(parent, '.completed'), { force: true });
  await writeFile(join(parent, '.running'), '', { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
}

// Each agent call leaves agents/<time>-<name>-*/ (request, events, CLI data) and a
// sessions.json entry. A retried step drops the ones whose output went to that step,
// so its new agent does not find and repeat the earlier attempts. Attempts with no
// recorded output directory are kept: their step is unknown.
export async function clearAgentAttempts(root: string, stepDirectory: string): Promise<number> {
  const agents = join(root, 'agents'), taskRoot = taskRootOf(root);
  const inside = (directory: string, path: unknown) => {
    if (typeof path !== 'string') return false;
    try { return within(directory, fromTaskPath(taskRoot, path)); } catch { return false; }
  };
  const inStep = (path: unknown) => inside(stepDirectory, path);
  let entries;
  try { entries = await readdir(agents, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'steps' || entry.name === 'sessions') continue;
    let request;
    try { request = JSON.parse(await readFile(join(agents, entry.name, 'request.json'), 'utf8')); } catch { continue; }
    if (!inStep(request?.outputDirectory ?? request?.task?.outputDirectory)) continue;
    await rm(join(agents, entry.name), { recursive: true, force: true });
    removed.push(join(agents, entry.name));
  }
  const file = join(agents, 'sessions.json');
  let sessions: Record<string, { data?: string; workspace?: string }>;
  try { sessions = JSON.parse(await readFile(file, 'utf8')); } catch { return removed.length; }
  const kept = Object.fromEntries(Object.entries(sessions).filter(([, session]) =>
    !inStep(session?.workspace) && !removed.some(directory => inside(directory, session?.data))));
  if (Object.keys(kept).length !== Object.keys(sessions).length) {
    const temporary = `${file}.retry.tmp`;
    await writeFile(temporary, JSON.stringify(kept, null, 2), { mode: 0o600 }); await rename(temporary, file);
  }
  return removed.length;
}
