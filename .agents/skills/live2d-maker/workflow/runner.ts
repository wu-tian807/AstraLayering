import { fork, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTaskLog, readTaskLog } from './log.ts';
import { formatAgentError } from '../shared/harness/diagnostics.ts';
import { AgentBlocked, findBlocker } from '../shared/agents/system-tools.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { sectionDependencies, sectionIds, type SectionDependency, type SectionId } from '../shared/workflow-graph.ts';
import { deliveryTargets, pendingDeliveries } from '../shared/artifact-plan.ts';
import { isModelSection, modelSections, sectionVideo } from '../shared/model-sections.ts';
import { characterReferencesAvailable, sectionDeliveryAvailable } from './readiness.ts';
import { checkKrita, type KritaInstallation } from '../shared/raster/krita.ts';
import type { SectionResult } from './sections.ts';
import { acquireTaskLock, configureRun, directoryFor, now, saveRun, selectedSections, type TaskOptions, type TaskRun } from './state.ts';
import { loadWorkflowEnvironment, mergeEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { sectionAgentSteps, preflightAgentSteps } from '../shared/agents/preflight.ts';
import { pendingPartAgentSteps } from '../shared/part/run.ts';
import { section as personPart } from '../part-layering/run.ts';
import { section as clothingPart } from '../clothing-part-layering/run.ts';
import { clearTaskStop, watchTaskStop } from './control.ts';
import { requireKrita } from './krita.ts';
import { ensureFFmpeg } from '../shared/ffmpeg.ts';
import { prepareHistory } from './task-history.ts';
import { coordinator, attachSteps, type Coordinator } from './executions.ts';
import { defaultKnowledgeDirectory, selectKnowledge } from '../shared/knowledge.ts';
import { MissingDependencyError } from '../shared/missing-dependency.ts';
import { readClothingDecision, readDressupDecision } from '../shared/part/dressup.ts';
import { AgentSlotPool, agentSlotsVariable } from './agent-slots.ts';
import { prepareRunCatalog, sharedCatalogVariable, type SharedCatalog } from '../shared/codex/catalog.ts';
import { appServerCommand } from '../shared/codex/tool-agent.ts';
import { ensurePython } from '../shared/python.ts';
import { ensureUpscayl } from '../shared/upscayl.ts';
import { sectionSize } from '../shared/section-size.ts';
import { resolveUpscaleSize, type UpscaleEnvironmentCheck } from '../shared/upscale-environment.ts';
import type { ReportPreparation } from '../shared/preparation-progress.ts';
export { sectionDependencies };

export type SectionExecution = (id: SectionId, run: TaskRun, context: {
  // The task directory, <runs root>/<task name>.
  directory: string;
  signal: AbortSignal; progress(message: string): void; started(pid: number): Promise<void>;
  // The task's agent slots, shared by every section worker it starts.
  slots?: AgentSlotPool; catalog?: SharedCatalog; coordinator?: Coordinator;
  // part-layering has its references: the sections waiting for them may start.
  prepared?(): void;
  blocked?(error: AgentBlocked): void;
}) => Promise<SectionResult>;

function terminate(child: ChildProcess, force = false) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', ...(force ? ['/F'] : [])], { stdio: 'ignore' });
    killer.on('error', () => child.kill(force ? 'SIGKILL' : 'SIGTERM'));
  } else {
    try { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }
}
export const executeChild: SectionExecution = async (id, run, context) => {
  context.signal.throwIfAborted();
  const { directory } = context;
  return new Promise<SectionResult>((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./section-worker.ts', import.meta.url)), [directory, id, run.runner!.id], {
      cwd: directory, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, ...(context.slots ? { [agentSlotsVariable]: 'ipc' } : {}),
        [sharedCatalogVariable]: context.catalog ? JSON.stringify(context.catalog) : undefined },
    });
    context.slots?.attach(child);
    if (context.coordinator) attachSteps(child, context.coordinator);
    let result: SectionResult | undefined, failure = '', output = '', killTimer: NodeJS.Timeout | undefined;
    let blocker: AgentBlocked | undefined;
    const abort = () => { terminate(child); killTimer = setTimeout(() => terminate(child, true), 10_000); killTimer.unref(); };
    context.signal.addEventListener('abort', abort, { once: true });
    for (const stream of [child.stdout, child.stderr]) stream!.on('data', data => {
      const text = String(data); output = (output + text).slice(-64 * 1024); context.progress(text.trimEnd());
    });
    child.on('message', message => {
      const value = message as { type?: string; result?: SectionResult; message?: string; files?: string[] };
      if (value.type === 'blocked' && value.message && !blocker) {
        blocker = new AgentBlocked(value.message, value.files);
        context.blocked?.(blocker);
      }
      if (value.type === 'result') result = value.result;
      if (value.type === 'failure') failure = value.message ?? '';
      if (value.type === 'prepared') context.prepared?.();
    });
    child.once('spawn', () => { void context.started(child.pid!).catch(error => { failure = formatAgentError(error); abort(); }); });
    child.once('error', error => { failure = formatAgentError(error); });
    child.once('close', (code, signal) => {
      context.signal.removeEventListener('abort', abort);
      if (killTimer) clearTimeout(killTimer);
      if (blocker) reject(blocker);
      else if (context.signal.aborted) reject(context.signal.reason);
      else if (code === 0 && result && !failure) resolve(result);
      else reject(new Error(failure || ('管线退出但未交付完成结果：' + id + ' (code=' + code + ', signal=' + signal + ')\n' + output)));
    });
    if (context.signal.aborted) abort();
  });
};

// The route as lanes: the clothing lane runs beside the character lane.
function routeText(selected: SectionId[]) {
  const lanes = [['raster-layering'], ['clothing-part-layering', 'clothing-raster-layering']]
    .map(lane => lane.filter(id => selected.includes(id as SectionId))).filter(lane => lane.length);
  const before = selected.filter(id => id === 'part-layering');
  const after = selected.filter(id => sectionIds.indexOf(id) > sectionIds.indexOf('clothing-raster-layering'));
  const shadow = after.indexOf('shadow');
  const tail = shadow >= 0 && after.includes('normal-depth')
    ? [...after.slice(0, shadow), '[' + after.slice(shadow).filter(id => id !== 'normal-depth').join(' → ') + ' ∥ normal-depth]']
    : after;
  const middle = lanes.length > 1 ? '[' + lanes.map(lane => lane.join(' → ')).join(' ∥ ') + ']' : lanes.flat().join(' → ');
  return [...before, middle, ...tail].filter(Boolean).join(' → ');
}

export async function runTask(options: TaskOptions, dependencies: {
  execute?: SectionExecution; signal?: AbortSignal; progress?: (message: string) => void;
  ready?: (run: TaskRun) => void;
  // Confirm launch while an installation or build is still in progress.
  preparing?: (run: TaskRun) => void;
  environment?: WorkflowEnvironment;
  preflight?: (path: string) => Promise<KritaInstallation>;
  preflightAgents?: typeof preflightAgentSteps;
  preparePython?: typeof ensurePython;
  prepareUpscale?: typeof ensureUpscayl;
  prepareFFmpeg?: typeof ensureFFmpeg;
  prepareHistory?: typeof prepareHistory;
  upscaleEnvironment?: UpscaleEnvironmentCheck;
  prepareCatalog?: typeof prepareRunCatalog;
  save?: typeof saveRun;
} = {}): Promise<TaskRun> {
  const directory = directoryFor(options);
  const release = await acquireTaskLock(directory);
  const stopController = new AbortController();
  let blockedSection: SectionId | undefined;
  const block = (id: SectionId, error: AgentBlocked) => {
    if (stopController.signal.aborted) return;
    blockedSection = id;
    stopController.abort(error);
  };
  const signal = dependencies.signal ? AbortSignal.any([dependencies.signal, stopController.signal]) : stopController.signal;
  let stopWatching: (() => void) | undefined;
  let run: TaskRun | undefined, pending = Promise.resolve();
  const log = createTaskLog(directory, dependencies.progress);
  const persist = () => {
    const snapshot = structuredClone(run!);
    const operation = pending.then(() => (dependencies.save ?? saveRun)(directory, snapshot));
    // A failed snapshot is reported to its caller, but cannot poison later saves.
    pending = operation.catch(() => {});
    return operation;
  };
  const progress = (message: string) => { if (message) log.write(message); };
  try {
    // Check Krita before agent preflight so a refusal leaves run.json as it was.
    const configured = await configureRun(options, directory, { execution: true });
    // Like Krita, the knowledge directory is checked before the run is recorded as running;
    // the scheduler's own preflight then reads the same directory as its section workers.
    selectKnowledge(configured.knowledge ?? defaultKnowledgeDirectory);
    const environment = !dependencies.execute || dependencies.environment ? dependencies.environment ?? loadWorkflowEnvironment() : undefined;
    // A missing system dependency such as Xvfb is the exception: the run is recorded as failed with its install hint.
    const missing = await requireKrita(configured, !!options.krita, dependencies.preflight ?? (path => checkKrita(path, environment?.env)))
      .then(() => undefined, error => { if (error instanceof MissingDependencyError) return error; throw error; });
    configured.size = await resolveUpscaleSize(sectionSize(configured.size), dependencies.upscaleEnvironment, progress);
    run = configured;
    const previousOutput = run.output;
    run.status = 'running'; delete run.error; delete run.output; delete run.activeSections;
    run.runner = { id: randomUUID(), pid: process.pid, startedAt: now() };
    const slots = new AgentSlotPool(run.jobs);
    await persist();
    if (missing) throw missing;
    stopWatching = watchTaskStop(directory, run.runner.id, stopController,
      error => log.write('停止请求读取失败：' + formatAgentError(error)));
    const runId = run.runner.id;
    const report: ReportPreparation = event => log.preparation(runId, event);
    const selected = selectedSections(run.from, run.to, run.normalDepth, run.clothingMode);
    const declared = new Set(selected);
    const available = new Set<SectionId>();
    await Promise.all(selected.map(async id => {
      if (await sectionDeliveryAvailable(directory, id)) available.add(id);
    }));
    const referencesReady = await characterReferencesAvailable(directory);
    const dressup = await readDressupDecision(directory);
    if (dressup?.dressed === false && dressup.source === 'agent') {
      for (const id of ['clothing-part-layering', 'clothing-raster-layering'] as const) {
        if (run.sections[id]?.skipped) available.add(id);
      }
    }
    const edges = (id: SectionId): readonly SectionDependency[] =>
      id === 'clothing-part-layering' && referencesReady ? [] : sectionDependencies[id];
    const inputs = (id: SectionId) => edges(id).map(edge => edge.id);
    // A standalone expression or motion may have used just the head. Its
    // presence alone cannot satisfy the other selected model sections.
    const models = selected.filter(isModelSection);
    const targets = [...new Set([...deliveryTargets(selected, inputs), ...models])];
    // Explicit sections still reach their runner so a targeted step can be
    // redone even if the section's final delivery is already present.
    const demanded = pendingDeliveries(targets.filter(id => options.from === id && options.to === id || !available.has(id)),
      available, inputs, declared);
    const planned = selected.filter(id => demanded.has(id));

    for (const id of models) {
      if (available.has(id) && !demanded.has(id) && run.sections[id]?.status !== 'completed') {
        run.sections[id] = { status: 'completed', updatedAt: now(), summary: '沿用已有模型交付。' };
      }
    }

    const videos = planned.map(sectionVideo).filter(video => video !== undefined);
    if (environment) for (const video of videos) await video.check(directory, environment);
    // Downstream sections check their own model when the preparation outcome is still unknown.
    const pendingBase = !dressup && planned.includes('part-layering');
    const copyAssembly = run.clothingMode === 'off' || dressup?.dressed === false && dressup.source !== undefined;
    const checked = planned.filter(id => !(pendingBase || copyAssembly) || id !== 'character-assembly' && !id.startsWith('clothing-'));
    const steps = (await Promise.all(checked.map(id => {
      if (environment && (id === 'part-layering' || id === 'clothing-part-layering')) {
        return pendingPartAgentSteps(id === 'part-layering' ? personPart : clothingPart, { runName: options.name, dir: dirname(directory) });
      }
      return sectionAgentSteps(id);
    }))).flat()
      .filter(step => step !== 'raster_step03' || !(pendingBase || dressup?.dressed === false));
    if (environment && steps.length) {
      await (dependencies.preflightAgents ?? preflightAgentSteps)(environment, steps, { runsRoot: dirname(directory), progress });
    }
    const history = planned.length && (!dependencies.execute || dependencies.prepareHistory)
      ? await (dependencies.prepareHistory ?? prepareHistory)(directory, { signal, report, preparing: () => dependencies.preparing?.(run!) })
      : undefined;
    const dispatchStep = history && await coordinator(directory, history, run, persist);
    if (planned.length && (!dependencies.execute || dependencies.preparePython)) {
      await (dependencies.preparePython ?? ensurePython)({ signal, report, preparing: () => dependencies.preparing?.(run!) });
    }
    if (planned.length && run.size !== '1K' && (!dependencies.execute || dependencies.prepareUpscale)) {
      await (dependencies.prepareUpscale ?? ensureUpscayl)({ signal, report, preparing: () => dependencies.preparing?.(run!) });
    }
    if (videos.length && (!dependencies.execute || dependencies.prepareFFmpeg)) {
      await (dependencies.prepareFFmpeg ?? ensureFFmpeg)({ signal, report, preparing: () => dependencies.preparing?.(run!) });
    }
    let catalog: SharedCatalog | undefined;
    if (environment && (!dependencies.execute || dependencies.prepareCatalog) && steps.some(step => environment.stepModels[step].harness === 'codex') && environment.codex.codexPathOverride) {
      catalog = await (dependencies.prepareCatalog ?? prepareRunCatalog)(
        appServerCommand(environment.codex.codexPathOverride),
        { ...environment.codex, env: mergeEnvironment(environment.env, environment.codex.env) },
        directory,
      );
    }
    signal.throwIfAborted();
    dependencies.ready?.(run);
    progress('总调度启动：' + directory + '；路线：' + (routeText(planned) || '已有交付可用'));
    if (!planned.length || planned.every(id => id === 'normal-depth') && selected.includes('shadow')) run.output = previousOutput;
    const done = new Set<SectionId>(), prepared = new Set<SectionId>(), stopped = new Set<SectionId>(), unfinished = new Set<SectionId>();
    const errors: unknown[] = [];
    const reused = models.filter(id => available.has(id) && !demanded.has(id)).at(-1);
    let delivered = reused ? sectionIds.indexOf(reused) : -1;
    if (reused) run.output = modelSections[reused].output;
    // All model sections edit the same files. A reusable intermediate stage
    // must not let two remaining writers start together or bypass a failure.
    const waitingOn = (id: SectionId): readonly SectionDependency[] => edges(id).flatMap(edge =>
      isModelSection(edge.id) && available.has(edge.id) && !demanded.has(edge.id) ? waitingOn(edge.id) : [edge]);
    const reached = (dependency: SectionDependency) => !demanded.has(dependency.id)
      || done.has(dependency.id) || (!!dependency.prepared && prepared.has(dependency.id));
    const active = () => { run!.activeSections = sectionIds.filter(id => run!.sections[id]?.status === 'running' || stopped.has(id)); };
    const lane = async (id: SectionId) => {
      signal.throwIfAborted();
      if (id.startsWith('clothing-')) {
        const decision = await readClothingDecision(directory, run!.clothingMode);
        const saved = run!.sections[id];
        // Legacy tasks may already have a completed clothing lane.
        if (decision?.dressed === false && (decision.source || saved?.status !== 'completed' || saved.skipped)) {
          run!.sections[id] = { status: 'completed', skipped: true, updatedAt: now(), summary: decision.reason };
          await persist();
          progress(id + '：无需执行。' + decision.reason);
          return;
        }
      }
      run!.sections[id] = { status: 'running', updatedAt: now() };
      active(); await persist();
      progress('启动或恢复 ' + id + '，核对执行记录与已有产物。');
      try {
        const result = await (dependencies.execute ?? executeChild)(id, run!, {
          directory, signal, progress, slots, catalog, coordinator: dispatchStep, blocked: error => block(id, error),
          started: async pid => { (run!.runner!.childPids ??= {})[id] = pid; await persist(); },
          prepared: () => { if (!prepared.has(id)) { prepared.add(id); schedule(); } },
        });
        if(result.completed===false) {
          unfinished.add(id);
          run!.sections[id]={status:'interrupted',updatedAt:now(),summary:result.summary};
          progress(id+'：'+result.summary); return;
        }
        run!.sections[id] = { status: 'completed', updatedAt: now(), summary: result.summary };
        // The delivery is the one of the furthest section completed.
        if ((id !== 'normal-depth' || !selected.includes('shadow')) && sectionIds.indexOf(id) > delivered) { delivered = sectionIds.indexOf(id); run!.output = result.output && toTaskPath(directory, result.output); }
        progress(id + '：已完成');
      } catch (error) {
        stopped.add(id);
        const blocker = findBlocker(error);
        if (blocker) block(id, blocker);
        run!.sections[id] = { status: blockedSection === id ? 'blocked' : signal.aborted ? 'interrupted' : 'failed',
          updatedAt: now(), summary: formatAgentError(blocker ?? error) };
        throw error;
      } finally {
        delete run!.runner!.childPids?.[id];
        active(); await persist();
      }
    };
    // Starts every section whose upstream is ready; a failed section blocks
    // what depends on it, while the other lane runs on to its own end.
    let schedule: () => void = () => {};
    await new Promise<void>(resolve => {
      const waiting = new Set(planned), blocked = new Set<SectionId>();
      let running = 0;
      schedule = () => {
        for (const id of planned) {
          if (!waiting.has(id)) continue;
          const prerequisites = waitingOn(id);
          if (signal.aborted || prerequisites.some(dependency => blocked.has(dependency.id))) {
            waiting.delete(id); blocked.add(id); continue;
          }
          if (!prerequisites.every(reached)) continue;
          waiting.delete(id); running++;
          void lane(id).then(() => { if(!unfinished.has(id)) done.add(id); }, error => { blocked.add(id); errors.push(error); })
            .finally(() => { running--; schedule(); });
        }
        if (!running) resolve();
      };
      schedule();
    });
    if (errors.length) {
      // Report the lane's own failure rather than the stop it caused elsewhere.
      for (const error of errors.slice(1)) progress(formatAgentError(error));
      throw signal.aborted ? signal.reason : errors[0];
    }
    signal.throwIfAborted();
    if(unfinished.size) {
      run.status='interrupted'; delete run.activeSections;
      progress('当前轮次已保存，所选路线尚有后续制作任务。'); return run;
    }
    run.status = 'completed'; delete run.activeSections;
    progress('所选路线已完成。交付：' + (run.output ? fromTaskPath(directory, run.output) : directory));
    return run;
  } catch (error) {
    if (run) {
      run.status = blockedSection ? 'blocked' : signal.aborted ? 'interrupted' : 'failed';
      run.error = formatAgentError(error);
      progress(run.error);
    } else log.write(formatAgentError(error));
    throw error;
  } finally {
    stopWatching?.();
    try {
      if (run?.runner) { delete run.runner.childPids; run.runner.finishedAt = now(); await persist(); }
      await pending;
    } finally {
      try { if (run?.runner) await clearTaskStop(directory, run.runner.id); }
      finally { try { await log.flush(); } finally { await release(); } }
    }
  }
}

export async function lastLog(directory: string): Promise<string> {
  return (await readTaskLog(directory)).text;
}
