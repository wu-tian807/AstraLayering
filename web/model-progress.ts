import { lstat } from 'node:fs/promises';
import { jsonFile, safePath } from './files.ts';
import { executionIndex, type Observation } from './execution-index.ts';
import { aggregateStatus } from './execution-state.js';
import { currentAgentCalls, throttled } from './agent-progress.ts';
import type { StepEntry } from '../.agents/skills/live2d-maker/workflow/step-actions.ts';
import type { Status } from './snapshot.ts';
import { requireCurrentLayout } from '../.agents/skills/live2d-maker/workflow/layout.ts';

export type Activity = { active?: boolean; failed?: boolean; since?: string; reason?: string; index?: Observation | null };

export async function modelProgress(directory: string, files: Set<string>, errors: string[], section: string,
  ids: readonly string[], activity: Activity = {}) {
  const index = activity.index === undefined
    ? (await executionIndex(directory, (await requireCurrentLayout(directory))?.executions ?? {}, files, errors)).get(section) : activity.index;
  const calls = await currentAgentCalls(directory, section, files, errors, activity.since, true, index?.requests);
  const states: Record<string, Status> = {}, messages: Record<string, string> = {}, products: Record<string, boolean> = {};
  const previews: Record<string, { path: string; savedAt: string }> = {};
  const steps: StepEntry[] = [];
  const orchestrator = section === 'nine-axis';
  for (const id of ids) {
    const entry = index?.steps[id];
    const requests = new Set(entry?.units.map(unit => unit.requestId));
    const call = calls.filter(item => requests.has(item.request.split('/').at(-2))).at(-1);
    const state = entry?.state;
    const active = activity.active && (!call || !call.finished);
    states[id] = !entry || state === 'pending' ? 'pending' : state === 'completed' ? 'done'
      : state === 'blocked' || state === 'skipped' || state === 'failed' ? state
      : active && call && throttled(call) ? 'throttled'
      : activity.failed || call?.failed ? 'failed' : active ? 'running' : 'interrupted';
    if (states[id] === 'throttled') messages[id] = call!.retryError!;
    else if (['blocked', 'failed', 'interrupted'].includes(states[id]) && activity.reason) messages[id] = activity.reason;
    products[id] = !!entry && state !== 'pending' && state !== 'completed' &&
      (entry.units.some(unit => unit.state === 'completed') || [...files].some(path => path.startsWith(index!.workspaces[id] + '/')));
    if (!entry || state === 'pending') continue;
    const threadId = index?.threads[id];
    if (orchestrator) {
      const missing = state === 'completed' ? entry.outputs?.filter(path => !files.has(path)) : undefined;
      steps.push({ id, status: state === 'completed' ? 'completed' : 'running', session: !!threadId,
        ...(threadId && {threadId}), ...(missing?.length && {missing}) });
    }
    const path = 'character.kra';
    if (files.has(path) && (entry.outputs?.includes('deformers.json') || entry.delivery?.files.includes('deformers.json'))) {
      try { previews[id] = { path, savedAt: (await lstat(await safePath(directory, path))).mtime.toISOString() }; }
      catch (error) { errors.push(path + ': ' + String(error)); }
    }
    const workspace = index?.latest[id];
    if (workspace) {
      const validation = workspace + '/validation.json';
      if (files.has(validation)) {
        try {
          const doc = await jsonFile(directory, validation);
          const warnings = (Array.isArray(doc?.diagnostics) ? doc.diagnostics : [])
            .filter((item: { severity?: string }) => item.severity === 'warning')
            .map((item: { message?: string }) => item.message).filter(Boolean);
          if (warnings.length) messages[id] = warnings.join('\n');
        } catch (error) { errors.push(validation + ': ' + String(error)); }
      }
    }
  }
  const summary = aggregateStatus(ids.map(id => states[id]));
  const status: Status = ['done', 'failed', 'blocked', 'throttled'].includes(summary) ? summary
    : activity.failed ? 'failed' : activity.active ? 'running' : summary;
  function progress<T extends string>(id: string, order: readonly T[]) {
    const entry = index?.steps[id];
    if (!entry || entry.state === 'pending') return;
    // Exported archives keep the completed step but omit its session rounds.
    const done = new Set(entry.state === 'completed' && !entry.units.length ? order
      : entry.units.filter(unit => unit.state === 'completed').map(unit => unit.id));
    const next = order.find(round => !done.has(round)) ?? 'done';
    const rounds = Object.fromEntries(order.map(round => [round, done.has(round) ? 'done' :
      round === next && entry.units.some(unit => unit.id === round && unit.state !== 'pending') ? states[id] : 'pending'])) as Record<T, Status>;
    return { rounds, next, awaitingContinue: next !== 'done' && done.size > 0 && states[id] === 'interrupted' && rounds[next] === 'pending' };
  }
  return { progress, section: { id: section, status, states, messages, products, steps, groups: [], previews, orchestrator,
    threadId: index?.threadId ?? null,
    summary: undefined as string | undefined, skipped: undefined as boolean | undefined } };
}
