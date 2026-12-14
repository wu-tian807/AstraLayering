import { appendFile, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import type { StepSession } from '../agents/step-session.ts';
import { layerItem, partSteps } from '../step-paths.js';
import { readJson } from './artifact-facts.ts';
import { writeAtomic } from './groups.ts';

const roles = ['initial', 'draw', 'groups', 'occlusion'] as const;
export type PartSessionRole = typeof roles[number];

export const drawSessionScope = (depth: number, rootId?: string) =>
  rootId ? `${layerItem(depth)}-${rootId}` : layerItem(depth);

// Step paths alternate node names and "children". A layer with only one
// root keeps its depth-only session, including on a targeted continuation.
function drawScopes(step: string) {
  const [, rootId, ...children] = step.split('/');
  const depth = children.length / 2;
  return depth ? [drawSessionScope(depth, rootId), drawSessionScope(depth)] : [];
}

export const roleSessionPath = (root: string, role: PartSessionRole, scope?: string) =>
  scope ? join(root, 'agents', 'sessions', role, scope + '.json') : join(root, 'agents', 'sessions', role + '.json');

export async function readRoleSession(root: string, role: PartSessionRole, scope?: string): Promise<StepSession | undefined> {
  return readJson(roleSessionPath(root, role, scope));
}

export async function writeRoleSession(root: string, role: PartSessionRole, next: StepSession, reason?: string, scope?: string): Promise<void> {
  const path = roleSessionPath(root, role, scope);
  const previous = await readRoleSession(root, role, scope);
  if (previous?.threadId && previous.threadId !== next.threadId) {
    const history = join(dirname(path), (scope ?? role) + '.history.jsonl');
    await appendFile(history, JSON.stringify({ ...previous, replacedAt: new Date().toISOString(), ...(reason && { reason }) }) + '\n');
  }
  if (next.threadId) await writeAtomic(path, JSON.stringify(next, null, 2) + '\n');
  else await rm(path, { force: true });
}

async function listScopedRoleSessions(root: string, role: PartSessionRole): Promise<{ scope: string; session: StepSession; mtimeMs: number }[]> {
  const dir = join(root, 'agents', 'sessions', role);
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const found: { scope: string; session: StepSession; mtimeMs: number }[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const scope = entry.name.slice(0, -'.json'.length);
    const path = join(dir, entry.name);
    const session = await readJson(path);
    if (!session?.threadId) continue;
    const info = await stat(path).catch(() => undefined);
    found.push({ scope, session, mtimeMs: info?.mtimeMs ?? 0 });
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export async function latestRoleSession(root: string, role: PartSessionRole): Promise<StepSession | undefined> {
  const scoped = await listScopedRoleSessions(root, role);
  const top = await readRoleSession(root, role);
  if (!scoped.length) return top?.threadId ? top : undefined;
  if (!top?.threadId) return scoped[0].session;
  const topInfo = await stat(roleSessionPath(root, role)).catch(() => undefined);
  return (topInfo?.mtimeMs ?? 0) > scoped[0].mtimeMs ? top : scoped[0].session;
}

// Inspect the draw registry once for a tree. A session from a different
// root must not make a queued or interrupted branch look resumable.
export async function drawSessionLookup(root: string) {
  const sessions = await listScopedRoleSessions(root, 'draw');
  const top = await readRoleSession(root, 'draw');
  return (steps: readonly string[]) => {
    const scopes = new Set(steps.flatMap(drawScopes));
    if (!scopes.size || !sessions.length) return top;
    return sessions.find(item => scopes.has(item.scope))?.session;
  };
}

export async function clearRoleSession(root: string, role: PartSessionRole, reason: string): Promise<StepSession | undefined> {
  const scoped = await listScopedRoleSessions(root, role);
  const previous = await readRoleSession(root, role);
  const topInfo = previous?.threadId ? await stat(roleSessionPath(root, role)).catch(() => undefined) : undefined;
  let dropped: StepSession | undefined;
  if (scoped.length && (!topInfo || scoped[0].mtimeMs >= topInfo.mtimeMs)) dropped = scoped[0].session;
  else if (previous?.threadId) dropped = previous;
  if (previous?.threadId) await writeRoleSession(root, role, {}, reason);
  for (const { scope } of scoped) await writeRoleSession(root, role, {}, reason, scope);
  return dropped;
}

export async function clearAllRoleSessions(root: string, reason: string): Promise<void> {
  for (const role of roles) await clearRoleSession(root, role, reason);
}

export function roleForPartStep(step: string): PartSessionRole | undefined {
  if (step === partSteps.initial) return 'initial';
  if (step === partSteps.outline || step.startsWith(partSteps.outline + '/')) return 'draw';
  if (step === partSteps.children || step.startsWith(partSteps.children + '/')) return 'groups';
  if (step === partSteps.occlusion) return 'occlusion';
}

export function rolesInvalidatedByPartRetry(step: string): readonly PartSessionRole[] {
  const role = roleForPartStep(step);
  if (role === 'initial') return roles;
  if (role === 'draw' || role === 'groups') return ['draw', 'groups', 'occlusion'];
  if (role === 'occlusion' || step === partSteps.merge) return ['occlusion'];
  return [];
}

export async function currentPartRoleSession(root: string, steps: readonly { id: string; status: string }[]): Promise<StepSession | undefined> {
  const running = steps.filter(step => step.status === 'running' && roleForPartStep(step.id));
  if (running.length) {
    const role = roleForPartStep(running[0].id)!;
    if (role !== 'draw') return latestRoleSession(root, role);
    const lookup = await drawSessionLookup(root);
    return lookup(running.filter(step => roleForPartStep(step.id) === 'draw').map(step => step.id));
  }
  for (const role of new Set([...steps].reverse().map(step => roleForPartStep(step.id)))) {
    if (!role) continue;
    const session = await latestRoleSession(root, role);
    if (session?.threadId) return session;
  }
}

export async function openRoleSession(root: string, agents: Pick<AgentDispatcher, 'createSession'>, role: PartSessionRole, scope?: string) {
  const saved = await readRoleSession(root, role, scope);
  let continued = !!saved?.threadId;
  const session = agents.createSession(saved?.threadId, {
    resumeHarness: saved?.harness,
    async onSessionStarted(threadId, harness) {
      await writeRoleSession(root, role, { threadId, harness }, undefined, scope);
      continued = true;
    },
    async onThreadReplacement(_threadId, reason) {
      continued = false;
      await writeRoleSession(root, role, {}, reason, scope);
    },
  });
  return {
    session,
    isContinued: () => continued,
    markTurnComplete: () => { continued = true; },
    close: () => session.close(),
  };
}
export type PartRoleSession = Awaited<ReturnType<typeof openRoleSession>>;
