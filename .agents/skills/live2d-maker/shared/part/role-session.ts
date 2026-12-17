import { reserveWork } from '../agents/work.ts';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import { layerItem } from '../step-paths.js';

type PartSessionRole = 'initial' | 'draw' | 'groups' | 'occlusion';

export const drawSessionScope = (depth: number, rootId?: string) =>
  rootId ? `${layerItem(depth)}-${rootId}` : layerItem(depth);

export async function openRoleSession(agents: Pick<AgentDispatcher, 'createSession'>, role: PartSessionRole, scope?: string) {
  const reserved = await reserveWork([role, scope].filter(Boolean).join('/'));
  if (!reserved) throw Error('需要先登记分件步骤');
  let continued = !!reserved.session;
  const session = agents.createSession(reserved.session?.threadId, { resumeHarness: reserved.session?.harness });
  return {
    ...reserved, session, isContinued: () => continued,
    markTurnComplete() { continued = true; }, close: () => session.close(),
  };
}
export type PartRoleSession = Awaited<ReturnType<typeof openRoleSession>>;
