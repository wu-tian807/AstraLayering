import { currentPartRoleSession, roleForPartStep } from '../shared/part/role-session.ts';
import { sectionSize, type SectionSize } from '../shared/section-size.ts';
import { stepPattern } from '../shared/step-paths.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { sectionIds, resolveInput, resolveRunsDirectory, taskDirectory, type SectionId } from '../shared/paths.ts';
import { defaultAgentConcurrency } from '../shared/agents/runtime.ts';
import { readTaskLog } from './log.ts';
import { requireCurrentLayout } from './layout.ts';
import { currentSession, readStepSession } from '../shared/agents/step-session.ts';
import { readStep } from '../shared/step-chain.ts';
import { nineAxisProgressSteps } from '../shared/nine-axis.ts';
import { installedVersion } from '../shared/version.ts';
import { copyAsPng, pngBytes } from '../shared/png.ts';
import { standardChoiceRequired } from '../shared/part/preparation-cache.ts';
import { clothingModeLocked, parseClothingMode, type ClothingMode } from '../shared/part/dressup.ts';

export type TaskOptions = {
  name: string; dir?: string; image?: string; krita?: string; knowledge?: string;
  size?: SectionSize;
  from?: SectionId; to?: SectionId; jobs?: number; standard?: boolean; normalDepth?: boolean; live?: boolean; clothingMode?: ClothingMode;
};
export type SectionProgress = {
  status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted';
  updatedAt: string; summary?: string;
  // Completed without running: the base subject has no dress-up, so there is no clothing to make.
  skipped?: true;
};
export type TaskRun = {
  version: 1; archive?: boolean; from: SectionId; to: SectionId;
  krita?: string; jobs: number; standard?: boolean; normalDepth?: boolean; live?: boolean; clothingMode?: ClothingMode;
  shadowMode?: 'normal-depth'; // Saved by older map-only routes.
  size?: SectionSize; // Older run.json files have no size.
  // The knowledge directory given with --knowledge; absent, the skill's own knowledge/.
  knowledge?: string;
  status: 'ready' | 'running' | 'completed' | 'failed' | 'interrupted';
  createdAt: string; updatedAt: string;
  // Release labels (shared/version.ts) of the version that created the task and that last configured a run.
  createdWith?: string; lastRunWith?: string;
  // Sections running now; after a failed or stopped run, the ones that ended it.
  activeSections?: SectionId[];
  // childPids: the worker process of each running section.
  runner?: { id: string; pid: number; childPids?: Partial<Record<SectionId, number>>; startedAt: string; finishedAt?: string };
  sections: Partial<Record<SectionId, SectionProgress>>;
  error?: string; output?: string;
};

export const now = () => new Date().toISOString();
export function sectionId(value: string): SectionId {
  if (!(sectionIds as readonly string[]).includes(value)) throw new Error('未知管线：' + value + '；可选：' + sectionIds.join(', '));
  return value as SectionId;
}
export function selectedSections(from: SectionId, to: SectionId, normalDepth = false, clothingMode: ClothingMode = 'auto'): SectionId[] {
  const start = sectionIds.indexOf(from), end = sectionIds.indexOf(to);
  if (start < 0 || end < start) throw new Error('--from 必须位于 --to 之前或与其相同。');
  if (clothingMode === 'off' && (from.startsWith('clothing-') || to.startsWith('clothing-'))) {
    throw new Error('衣服拆分关闭时，执行范围的起点和终点须选择其他阶段。');
  }
  const maps = normalDepth || from === 'normal-depth' || to === 'normal-depth';
  const selected = sectionIds.slice(start, end + 1).filter(id =>
    (maps || id !== 'normal-depth') && (clothingMode !== 'off' || !id.startsWith('clothing-')));
  if (normalDepth && to === 'shadow') selected.push('normal-depth');
  return selected;
}
export function directoryFor(options: Pick<TaskOptions, 'name' | 'dir'>): string {
  // A total run may reach raster even when it starts with part.
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,127}$/u.test(options.name)) throw new Error('--name 必须以字母或数字开头，只含字母、数字、点、下划线和短横线，最多 128 字符。');
  return taskDirectory(options.name, resolveRunsDirectory(options.dir));
}
export async function readRun(directory: string): Promise<TaskRun | undefined> {
  await requireCurrentLayout(directory);
  let contents: string;
  try { contents = await readFile(join(directory, 'run.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const run = JSON.parse(contents) as TaskRun;
  // Ignore obsolete manual FFmpeg paths stored in older run.json records.
  delete (run as Record<string, unknown>).ffmpeg;
  if (run.shadowMode !== 'normal-depth') delete run.shadowMode;
  if (run.version !== 1 || !run.sections || typeof run.sections !== 'object'
    || !Number.isSafeInteger(run.jobs) || run.jobs < 1 || (run.standard !== undefined && typeof run.standard !== 'boolean')
    || (run.knowledge !== undefined && typeof run.knowledge !== 'string')
    || (run.normalDepth !== undefined && typeof run.normalDepth !== 'boolean')
    || (run.live !== undefined && typeof run.live !== 'boolean')
    || !['ready', 'running', 'completed', 'failed', 'interrupted'].includes(run.status)) {
    throw new Error('无效的总控记录：' + join(directory, 'run.json'));
  }
  selectedSections(sectionId(run.from), sectionId(run.to), run.normalDepth, parseClothingMode(run.clothingMode));
  if (run.size !== undefined) sectionSize(run.size);
  return run;
}
export async function saveRun(directory: string, run: TaskRun, replace = rename): Promise<void> {
  run.updatedAt = now();
  const temporary = join(directory, '.run-' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(run, null, 2) + '\n', { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await replace(temporary, join(directory, 'run.json')); break; }
      catch (error) {
        // Readers/antivirus can briefly hold the destination on Windows.
        if (!['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') || attempt >= 4) throw error;
        await delay(20 * 2 ** attempt);
      }
    }
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
export async function acquireTaskLock(directory: string): Promise<() => Promise<void>> {
  await mkdir(directory, { recursive: true });
  try {
    return await lockfile.lock(directory, {
      lockfilePath: join(directory, '.runner.lock'), stale: 30_000, update: 10_000, retries: 0,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') {
      throw new Error('该任务已有总调度或恢复操作，不能重复启动。先用 --status 查看；意外退出的锁最多约 30 秒后过期。', { cause: error });
    }
    throw error;
  }
}
export function processAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
// The task's original image, input/original.<ext>; undefined before one is given.
export async function taskOriginal(directory: string): Promise<string | undefined> {
  const folder = join(directory, 'input');
  const names = await readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });
  const originals = names.filter(name => /^original\.[^.]+$/.test(name));
  if (originals.length > 1) throw new Error('原图不唯一：' + folder);
  return originals[0] && join(folder, originals[0]);
}
// Keeps the given image as the task's original.
async function keepOriginal(directory: string, input?: string): Promise<void> {
  if (!input) return;
  if (!(await stat(input)).isFile()) throw new Error('输入图像不是文件：' + input);
  const retained = await taskOriginal(directory);
  if (retained) {
    if (!(await pngBytes(input)).equals(await pngBytes(retained))) {
      throw new Error('任务已有不同的原图：' + retained + '。制作另一张图请使用新的 --name。');
    }
  } else {
    await mkdir(join(directory, 'input'), { recursive: true });
    await copyAsPng(input, join(directory, 'input', 'original.png'));
  }
}
export const usesKrita = (selected: SectionId[]) => selected.some(id => id.includes('raster') || id === 'character-assembly' || id === 'shadow' || id === 'nine-axis');
// The route is shared by startup and preflight. Explicit ranges still select
// their own endpoint. Changing the saved automatic nine-axis setting moves
// the default endpoint of a whole run. Narrow saved ranges remain narrow.
export function taskRoute(options: Pick<TaskOptions, 'from' | 'to' | 'live' | 'normalDepth' | 'clothingMode'>, saved?: Pick<TaskRun, 'from' | 'to' | 'live' | 'normalDepth' | 'clothingMode' | 'shadowMode'>) {
  const live = options.live ?? saved?.live ?? false;
  const from = options.from ?? saved?.from ?? 'part-layering';
  const savedEnd = saved?.to;
  const changeEnd = options.live !== undefined && (savedEnd === undefined || savedEnd === 'shadow' || savedEnd === 'nine-axis' && from !== savedEnd);
  const to = options.to ?? (changeEnd ? live ? 'nine-axis' : 'shadow' : savedEnd ?? (live ? 'nine-axis' : 'shadow'));
  const clothingMode = parseClothingMode(options.clothingMode ?? saved?.clothingMode);
  selectedSections(from, to, false, clothingMode);
  return { from, to, live, clothingMode, normalDepth: options.normalDepth ?? saved?.normalDepth ?? (saved?.shadowMode === 'normal-depth') };
}
// The Krita executable for this run: the one given now, else the one the task recorded.
export function taskKrita(options: Pick<TaskOptions, 'name' | 'dir' | 'krita'>, saved: Pick<TaskRun, 'krita'> | undefined): string | undefined {
  return options.krita !== undefined ? options.krita ? resolveInput(options.name, options.krita, options.dir) : undefined : saved?.krita;
}
export function taskPreparationRoute(options: TaskOptions, saved?: TaskRun) {
  if (options.live === true) throw new Error(liveUnavailableMessage);
  const route = taskRoute(options, saved);
  const preparesCharacter = route.from === 'part-layering';
  if (options.standard !== undefined && !preparesCharacter) {
    throw new Error('--standard / --no-standard 需要本次路线包含 part-layering；请用 --from part-layering 运行人物 preparation。');
  }
  if (options.standard !== undefined && saved?.standard !== undefined && options.standard !== saved.standard) {
    throw new Error('任务已保存人物姿态选项。切换姿态标准化请新建任务。');
  }
  const standard = options.standard ?? saved?.standard;
  if (preparesCharacter && standard === undefined) throw new Error(standardChoiceRequired);
  // Previously accepted live runs can resume on their recorded route.
  if (route.live && standard !== true && options.standard !== undefined) {
    throw new Error('--live 自动接续头部九轴需要开启 --standard。保留原姿态时可单独指定九轴制作范围。');
  }
  return { ...route, standard };
}

export const liveUnavailableMessage = '--live 自动接续头部九轴暂不可用：内核已升级至 Cubism 原生原语，头部九轴流程正在迁移中。请先制作至阴影；已有旧任务可使用根目录迁移脚本转换为新版原生原语格式预览。';
export const liveOptionsMessage = '已有任务请在工作台「执行参数」中保存自动九轴设置，续跑沿用保存值。';

export function taskExecutionRoute(options: TaskOptions, saved?: TaskRun) {
  if (options.live === true) throw new Error(liveUnavailableMessage);
  if (saved && options.live !== undefined) throw new Error(liveOptionsMessage);
  const route = taskPreparationRoute(options, saved);
  if (route.live && route.to === 'nine-axis') throw new Error(liveUnavailableMessage);
  return route;
}

export async function configureRun(options: TaskOptions, directory: string, { execution = false } = {}): Promise<TaskRun> {
  const saved = await readRun(directory);
  const { from, to, live, standard, normalDepth: routeMaps, clothingMode } = (execution ? taskExecutionRoute : taskPreparationRoute)(options, saved);
  // Keep a finished legacy route exportable until the new route is requested or started.
  const normalDepth = !execution && saved?.shadowMode && options.normalDepth === undefined ? saved.normalDepth : routeMaps;
  if (clothingMode !== (saved?.clothingMode ?? 'auto') && await clothingModeLocked(directory, !!saved?.runner)) {
    throw new Error('任务开始执行后会锁定衣服拆分选项。如需更改，请新建任务。');
  }
  const selected = selectedSections(from, to, normalDepth, clothingMode);
  const size = sectionSize(options.size ?? saved?.size);
  const jobs = options.jobs ?? saved?.jobs ?? defaultAgentConcurrency;
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('--jobs 必须为正整数。');
  await keepOriginal(directory, options.image && resolveInput(options.name, options.image, options.dir));
  const run: TaskRun = saved ?? {
    version: 1, from, to, jobs, status: 'ready', createdAt: now(), updatedAt: now(), sections: {},
  };
  Object.assign(run, { from, to, live, jobs, size, standard, normalDepth, clothingMode });
  const { label } = await installedVersion();
  if (!saved) run.createdWith = label;
  run.lastRunWith = label;
  run.krita = taskKrita(options, run);
  if (options.knowledge !== undefined) run.knowledge = options.knowledge ? resolveInput(options.name, options.knowledge, options.dir) : undefined;
  for (const id of selected) run.sections[id] ??= { status: 'pending', updatedAt: now() };
  return run;
}
export async function observeRun(directory: string, run: TaskRun) {
  const runnerAlive = !run.runner?.finishedAt && processAlive(run.runner?.pid);
  const lockHeld = await lockfile.check(directory, { lockfilePath: join(directory, '.runner.lock'), stale: 30_000 });
  return { status: run.status === 'running' && (!runnerAlive || !lockHeld) ? 'interrupted' as const : run.status,
    runnerAlive: Boolean(runnerAlive), lockHeld };
}
export async function taskStatus(options: Pick<TaskOptions, 'name' | 'dir'>) {
  const directory = directoryFor(options);
  const run = await readRun(directory);
  if (!run) throw new Error('缺少总控记录：' + join(directory, 'run.json') + '。先用总入口启动；已有上游产物可指定 --from。');
  const activity = await observeRun(directory, run), { runnerAlive, lockHeld } = activity;
  const sections = await Promise.all(selectedSections(run.from, run.to, run.normalDepth, run.clothingMode).map(async id => {
    const path = join(directory, id);
    let threadId: string | null | undefined, steps: { name: string; status: string; threadId?: string }[] = [];
    try {
      if (id === 'nine-axis') {
        // Fixed public paths include steps, branches and independent sessions.
        // Read them here rather than importing step-actions back into state.
        for (const name of nineAxisProgressSteps) {
          const { status } = await readStep(join(path, name));
          if (status === 'absent') continue;
          const session = await readStepSession(path, name);
          steps.push({ name, status, ...(session?.threadId ? { threadId: session.threadId } : {}) });
        }
        threadId = steps.find(step => step.status === 'running' && step.threadId)?.threadId
          ?? [...steps].reverse().find(step => step.threadId)?.threadId ?? null;
      } else {
        const entries = await readdir(path);
        steps = await Promise.all(entries.filter(name => stepPattern.test(name)).sort().map(async name => ({
          name, status: await stat(join(path, name, '.completed')).then(() => 'completed', () =>
            stat(join(path, name, '.running')).then(() => 'running', () => 'unmarked')),
        })));
        // The thread of the running step, else of the last step that kept one.
        const statusEntries = steps.map(step => ({ id: step.name, status: step.status }));
        if (id === 'part-layering' || id === 'clothing-part-layering') {
          const { listSteps } = await import('./step-actions.ts');
          const actual = await listSteps(path, id);
          const running = actual.find(step => step.status === 'running');
          const session = running && !roleForPartStep(running.id)
            ? await readStepSession(path, running.id)
            : await currentPartRoleSession(path, actual);
          const preparation = !session && !running
            ? await currentSession(path, actual.filter(step => !roleForPartStep(step.id))) : undefined;
          threadId = session?.threadId ?? preparation?.threadId ?? null;
        } else threadId = (await currentSession(path, statusEntries))?.threadId ?? null;
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const saved = run.sections[id];
    return { id, ...saved,
      ...(saved?.status === 'running' && (!runnerAlive || !lockHeld) ? { status: 'interrupted' as const } : {}),
      directory: path, ...(threadId === undefined ? {} : { threadId }), steps };
  }));
  const log = await readTaskLog(directory);
  return {
    ...run, ...activity, directory, sections,
    lastMessage: log.message, log: log.path, logUpdatedAt: log.updatedAt,
    monitor: join(directory, 'monitor.md'),
  };
}
