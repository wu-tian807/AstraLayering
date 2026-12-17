import { join } from 'node:path';
import { stepPattern } from './step-paths.js';
import { safeTaskPath } from './task-paths.ts';

// Only the scheduler provides identities. A component must never be able to
// select another task, request or agent via a path in a persisted record.
function component(value: string): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value)) {
    throw new Error(`无效的工作流标识：${value}`);
  }
  return value;
}

export type WorkspaceOwner = { dir: string; agentNo: number };

export function workspaceKey({ dir, agentNo }: WorkspaceOwner): string {
  const [section, step, ...rest] = dir.split('/');
  if (rest.length || !stepPattern.test(step) || !Number.isSafeInteger(agentNo) || agentNo < 1) {
    throw new Error(`无效的工作区：${dir}/${agentNo}`);
  }
  return `workspace/${component(section)}/${step}/${String(agentNo).padStart(3, '0')}`;
}

// Keys stay relative and portable in the index. Resolve at the point of use,
// including paths which will only be created after dispatch.
export function runLayout(root: string) {
  const path = (key: string) => safeTaskPath(root, key, { allowMissing: true });
  const session = (id: string) => {
    if (id.toLowerCase() === 'progress') throw new Error('会话标识与进度目录冲突');
    return `agents/${component(id)}`;
  };
  return {
    assignments: () => path('agents/agent.jsonl'),
    progress: (executionId: string) => path(`agents/progress/${component(executionId)}.json`),
    workspace: (owner: WorkspaceOwner) => path(workspaceKey(owner)),
    session: (id: string) => path(session(id)),
    request: (id: string, requestId: string) => path(join(session(id), 'requests', component(requestId))),
  };
}

// Neither web inventories nor direct download URLs may expose scheduler state.
// A component named "agents" inside a workspace is just an agent's own file.
export function visibleTaskFile(key: string): boolean {
  const parts = key.toLowerCase().split(/[\\/]/);
  if (parts.some(part => !part || part.startsWith('.') || /[.: ]$/.test(part) || part.includes(':'))) return false;
  if (parts[0] === 'run.json' || parts[0] === 'workflow.log') return false;
  const agents = parts.indexOf('agents'), workspace = parts.indexOf('workspace');
  return agents < 0 || (workspace >= 0 && workspace < agents);
}
