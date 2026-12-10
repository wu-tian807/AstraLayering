import { appendFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import type { StepSession } from '../agents/step-session.ts';
import { partSteps } from '../step-paths.js';
import { readJson } from './artifact-facts.ts';
import { writeAtomic } from './groups.ts';

const roles = ['initial', 'draw', 'groups', 'occlusion'] as const;
export type PartSessionRole = typeof roles[number];

export const roleSessionPath = (root: string, role: PartSessionRole) => join(root, 'agents', 'sessions', role + '.json');

export async function readRoleSession(root: string, role: PartSessionRole): Promise<StepSession | undefined> {
  return readJson(roleSessionPath(root, role));
}

export async function writeRoleSession(root: string, role: PartSessionRole, next: StepSession, reason?: string): Promise<void> {
  const path = roleSessionPath(root, role);
  const previous = await readRoleSession(root, role);
  if (previous?.threadId && previous.threadId !== next.threadId) {
    const history = join(dirname(path), role + '.history.jsonl');
    await appendFile(history, JSON.stringify({ ...previous, replacedAt: new Date().toISOString(), ...(reason && { reason }) }) + '\n');
  }
  if (next.threadId) await writeAtomic(path, JSON.stringify(next, null, 2) + '\n');
  else await rm(path, { force: true });
}

export async function clearRoleSession(root: string, role: PartSessionRole, reason: string): Promise<StepSession | undefined> {
  const previous = await readRoleSession(root, role);
  if (!previous?.threadId) return;
  await writeRoleSession(root, role, {}, reason);
  return previous;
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
  const running = steps.find(step => step.status === 'running' && roleForPartStep(step.id));
  if (running) return readRoleSession(root, roleForPartStep(running.id)!);
  for (const role of new Set([...steps].reverse().map(step => roleForPartStep(step.id)))) {
    if (!role) continue;
    const session = await readRoleSession(root, role);
    if (session?.threadId) return session;
  }
}

export async function openRoleSession(root: string, agents: Pick<AgentDispatcher, 'createSession'>, role: PartSessionRole) {
  const saved = await readRoleSession(root, role);
  let continued = !!saved?.threadId;
  const session = agents.createSession(saved?.threadId, {
    resumeHarness: saved?.harness,
    async onSessionStarted(threadId, harness) {
      await writeRoleSession(root, role, { threadId, harness });
      continued = true;
    },
    async onThreadReplacement(_threadId, reason) {
      continued = false;
      await writeRoleSession(root, role, {}, reason);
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
