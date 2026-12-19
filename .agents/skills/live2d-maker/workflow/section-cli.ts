import { parseSectionArguments, sectionRangeHelp } from '../shared/section-options.ts';
import { formatAgentError } from '../shared/harness/diagnostics.ts';
import { loadWorkflowEnvironment } from '../shared/harness/environment.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { coordinator, steps, type Coordinator } from './executions.ts';
import { acquireTaskLock, configureRun, readRun, saveRun, registeredSectionId } from './state.ts';
import { applyStepAction, applyTaskAction, validStepId } from './step-actions.ts';
import { prepareSectionInvocation, sectionOptionsFrom, sections, type SectionDefinition } from './sections.ts';
import { ensurePython } from '../shared/python.ts';
import { ensureUpscayl } from '../shared/upscayl.ts';
import { ensureFFmpeg } from '../shared/ffmpeg.ts';
import { prepareHistory } from './task-history.ts';
import { sectionVideo } from '../shared/model-sections.ts';
import { probeUpscaleEnvironment, resolveUpscaleSize, type UpscaleEnvironmentCheck } from '../shared/upscale-environment.ts';
import { createTaskLog } from './log.ts';

export async function runSectionCommand(
  argv: string[], registry: Readonly<Record<string, SectionDefinition>> = sections, log = console.log,
  upscaleEnvironment: UpscaleEnvironmentCheck = probeUpscaleEnvironment,
  prepareFFmpeg: typeof ensureFFmpeg = ensureFFmpeg,
): Promise<void> {
  const [id, ...rest] = argv;
  if (id === undefined || id === '--help' || id === '-h') {
    log('pnpm section <section-id> --name <任务名> --knowledge <先验知识目录> [选项]');
    log('可用 section：' + Object.keys(registry).join('、'));
    log(sectionRangeHelp);
    return;
  }
  if (!Object.hasOwn(registry, id)) throw new Error('未知 section：' + id);
  const section = registry[id], args = parseSectionArguments(rest);
  if (args.help) {
    log(typeof section.help === 'function' ? await section.help() : section.help ?? id);
    log(sectionRangeHelp);
    return;
  }
  if (args['check-krita']) {
    if (!args.krita?.trim()) throw new Error('必须提供 --krita <已安装的 Krita 可执行文件路径>。');
    log(JSON.stringify(await checkKrita(args.krita, loadWorkflowEnvironment().env), null, 2));
    return;
  }
  if (!args.name?.trim()) throw new Error('必须提供 --name <任务名>。');
  if (!args.knowledge?.trim()) throw new Error('必须提供 --knowledge <先验知识目录>；独立 section 每次启动都须指定。');
  if (args['dry-run'] && !section.dryRun) throw new Error(id + ' 不支持 --dry-run');
  if (args.action && !section.checkRecovery) throw new Error('请使用总入口执行此 section 的继续、恢复或重试');

  // Whole-step selection uses the common range. A child target and a recovery
  // target still use the section's established step identity.
  const explicitTarget = args.step !== undefined && (args.action !== undefined || args.step.includes('/'));
  if (explicitTarget && (!section.targetedSteps || !validStepId(registeredSectionId(id), args.step!))) {
    throw new Error('无效的步骤或分支：' + args.step);
  }
  if (explicitTarget && args.selection) throw new Error('步内分支与步骤范围不能同时选择');
  const selection = args.step !== undefined && !explicitTarget ? { ...args.selection, fromStep: args.step } : args.selection;
  const controller = new AbortController();
  const { directory, options } = prepareSectionInvocation({
    ...sectionOptionsFrom({ ...args, jobs: args.agentConcurrency }), name: args.name, image: args.image,
    step: explicitTarget ? args.step : undefined, selection, standalone: true,
    dryRun: args['dry-run'], signal: controller.signal, progress: log,
  });
  const stop = () => controller.abort(new Error('运行已中断；可用相同任务名和运行目录续跑。'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let release: (() => Promise<void>) | undefined;
  let dispatch: Coordinator | undefined;
  try {
    let sizeNotice: string | undefined;
    options.size = await resolveUpscaleSize(options.size, upscaleEnvironment, message => { sizeNotice = message; });
    if (args.action) {
      await section.checkRecovery!(options, args.action);
      const target = { name: options.name, dir: options.dir, section: registeredSectionId(id), action: args.action };
      log(await (options.step ? applyStepAction({ ...target, step: options.step }) : applyTaskAction(target)));
    }
    if (options.dryRun) { if (sizeNotice) log(sizeNotice); }
    else {
      release = await acquireTaskLock(directory);
      const taskLog = createTaskLog(directory, log);
      try {
        if (sizeNotice) taskLog.write(sizeNotice);
        if (registry === sections) {
          const video = sectionVideo(id);
          if (!args.action && video && await video.selected(options)) {
            await video.check(directory, loadWorkflowEnvironment());
          }
          const run = await readRun(directory) ?? await configureRun({
            name: options.name, dir: options.dir, from: registeredSectionId(id), to: registeredSectionId(id), size: options.size,
            image: options.image, standard: options.standard,
          }, directory);
          const history = await prepareHistory(directory, { signal: controller.signal, report: event => taskLog.preparation('standalone', event) });
          dispatch = await coordinator(directory, history, run, () => saveRun(directory, run));
          await ensurePython({ signal: controller.signal, report: event => taskLog.preparation('standalone', event) });
          if (options.size !== '1K') {
            await ensureUpscayl({ signal: controller.signal, report: event => taskLog.preparation('standalone', event) });
          }
          if (await video?.needsFFmpeg(options)) {
            await prepareFFmpeg({ signal: controller.signal, report: event => taskLog.preparation('standalone', event) });
          }
        }
      } finally { await taskLog.flush(); }
    }
    const execute = () => section.run(options, {});
    log((await (dispatch ? steps.run(dispatch, execute) : execute())).summary);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await release?.();
  }
}

export async function launchSection(alias?: string): Promise<void> {
  const args = process.argv.slice(2);
  try {
    await runSectionCommand(alias ? [alias, ...args] : args);
  } catch (error) {
    console.error(formatAgentError(error));
    process.exitCode = 1;
  }
}

if (import.meta.main) await launchSection();
