import { isDeepStrictEqual } from 'node:util';
import { requestMetadata } from './agent-progress.ts';
import { AgentIndex } from '../.agents/skills/live2d-maker/shared/agents/assignments.ts';
import { readNativeSession } from '../.agents/skills/live2d-maker/shared/agents/session-data.ts';
import { readDecision } from '../.agents/skills/live2d-maker/shared/agents/system-tools.ts';
import { runLayout, visibleTaskFile, workspaceKey } from '../.agents/skills/live2d-maker/shared/run-layout.ts';
import { partSteps, clothingPreparationStep, standardReferenceSteps } from '../.agents/skills/live2d-maker/shared/step-paths.js';
import { readExecution, type Member } from '../.agents/skills/live2d-maker/workflow/executions.ts';
import { jsonFile } from './files.ts';

type Reply = { title: string; text: string; evidence: string[] };
// A reply index belongs to this card, not to the session. One session can
// execute several units and one step can occur at several group depths.
type UnitView = Pick<Member, 'id' | 'state' | 'role' | 'repairsUsed' | 'targets'> & {
  executionId: string; name?: string; occurrence?: string; agentNo?: number; reply?: number;
  verdict?: 'pass' | 'revise' | 'blocked'; error?: string;
};
export type PartWork = Record<string, Partial<Record<'outline' | 'children', { workspace: string; running: boolean; request?: string }>>>;
export type Observation = {
  steps: Record<string, Pick<Awaited<ReturnType<typeof readExecution>>, 'state' | 'units' | 'outputs' | 'optional'>>;
  parts: PartWork;
  threads: Record<string, string>;
  latest: Record<string, string>;
  workspaces: Record<string, string>;
  versions: Record<string, Record<string, string>>;
  replies: Record<string, Reply[]>;
  units: Record<string, UnitView[]>;
  requests: string[];
  threadId?: string;
  saving?: string;
};

function card(section: string, step: string) {
  if (section === 'clothing-part-layering' && step === clothingPreparationStep) return 'clothing';
  if (section === 'part-layering' && standardReferenceSteps.some(id => id === step)) return 'standard';
  if (section === 'part-layering' || section === 'clothing-part-layering') {
    return Object.entries(partSteps).find(([, id]) => id === step)?.[0] ?? step;
  }
  return section === 'shadow' || section === 'normal-depth' ? 'step01' : step;
}

// Join the current executions to individual requests. Ignore orphaned sessions,
// failed repairs and unrelated files, even when their timestamps are newer.
export async function executionIndex(root: string, ids: Record<string, string>, files: Set<string>, errors: string[], delivered?: Record<string, string[]>) {
  const result = new Map<string, Observation>();
  const forSection = (section: string) => {
    const entry: Observation = result.get(section) ?? { steps: {}, threads: {}, latest: {}, workspaces: {}, versions: {}, replies: Object.create(null), requests: [], units: Object.create(null), parts: Object.create(null) };
    result.set(section, entry);
    return entry;
  };
  if (delivered) {
    for (const [key, outputs] of Object.entries(delivered)) {
      const [section, step] = key.split('/');
      if (!/^step\d\d(?:_[a-z0-9-]+)?$/.test(step) || !Array.isArray(outputs)) continue;
      const entry = forSection(section);
      entry.steps[step] = { state: 'completed', outputs, units: [] };
      entry.units[card(section, step)] ??= [];
    }
    return result;
  }
  if (!Object.keys(ids).length) return result;
  const index = await AgentIndex.open(root);
  const stages = [];
  for (const [key, id] of Object.entries(ids)) {
    try {
      const execution = await readExecution(root, id);
      if (execution.step !== key) throw new Error('步骤与执行记录不符');
      const [section, step] = key.split('/');
      const entry = forSection(section);
      entry.steps[step] = execution;
      if (execution.state === 'pending') continue;
      const phase = card(section, step);
      if (execution.state === 'saving') entry.saving = phase;
      stages.push({ entry, phase, execution });
      entry.workspaces[phase] = 'workspace/' + execution.dir;
      const rows = entry.units[phase] ??= [];
      const occurrence = key.split('/').slice(2).join('/') || undefined;
      for (const unit of execution.units) {
        const row: UnitView = { executionId: id, occurrence, id: unit.id, state: unit.state,
          role: unit.role, repairsUsed: unit.repairsUsed, targets: unit.targets };
        rows.push(row);
        try {
          if (!unit.assignment || unit.replace === 'retry') continue;
          const owner = index.assignment(unit.assignment);
          if (!owner || owner.executionId !== id || owner.step !== key || owner.dir !== execution.dir)
            throw new Error('无法定位当前工作使用的会话');
          const request = !unit.replace && unit.requestId ? 'agents/' + owner.sessionId + '/requests/' + unit.requestId + '/request.json' : undefined;
          if (phase === 'outline' || phase === 'children') for (const target of unit.targets ?? []) {
            (entry.parts[target] ??= {})[phase] = { workspace: workspaceKey(owner), request, running: !['completed','skipped'].includes(unit.state) };
          }
          entry.latest[step] = workspaceKey(owner);
          if (unit.replace) continue;
          row.agentNo = owner.agentNo;
          const session = await readNativeSession(await runLayout(root).session(owner.sessionId));
          if (session?.threadId) entry.threads[step] = entry.threadId = session.threadId;
          if (!unit.requestId) continue;
          const directory = await runLayout(root).request(owner.sessionId, unit.requestId);
          const path = 'agents/' + owner.sessionId + '/requests/' + unit.requestId + '/';
          const scope = {
            executionId: id, assignment: owner.id, unit: unit.id, ...(unit.revision ? { revision: unit.revision } : {}),
          };
          const metadata = await requestMetadata(root, path + 'request.json').catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          const record = metadata?.cached;
          if (record && (record.requestId && record.requestId !== unit.requestId ||
            record.executionId && record.executionId !== id || record.scope && !isDeepStrictEqual(record.scope, scope)))
            throw new Error('请求与本轮执行记录不符');
          if (typeof record?.name === 'string' && record.name.trim()) row.name = record.name.trim();
          if (unit.state !== 'completed') entry.requests.push(path + 'request.json');
          const response = await jsonFile(root, path + 'result.json');
          if (typeof response?.threadId === 'string') entry.threads[step] = entry.threadId = response.threadId;
          const review = unit.role === 'review';
          const decision = await readDecision(directory, review, scope);
          if (decision) row.verdict = decision.verdict;
          if (!decision && unit.state === 'failed') {
            const failure = !review && response?.finalResponse || response?.error;
            if (typeof failure === 'string') row.error = failure.slice(0, 2000);
          }
          const text = decision ? [decision.summary, ...(decision.issues ?? []).map(issue => issue.id + ' · ' + issue.description)].join('\n')
            : !review && unit.state === 'completed' && response?.status === 'completed' ? response.finalResponse : undefined;
          if (typeof text !== 'string' || !text.trim()) continue;
          const evidence = (decision?.evidence ?? []).filter(item => visibleTaskFile(item) && files.has(item));
          const reply = { title: unit.id, text: text.trim(), evidence };
          row.reply = (entry.replies[phase] ??= []).push(reply) - 1;
          if (section.endsWith('raster-layering') && step === 'step01') {
            (entry.replies[unit.id] ??= []).push(reply);
          }
        } catch (error) {
          // A broken receipt must not hide the other members of a parallel batch.
          row.error = '无法读取本轮记录';
          errors.push(key + ' ' + unit.id + ' ' + String(error));
        }
      }
    } catch (error) { errors.push(key + ' ' + String(error)); }
  }
  // Resolve only paths that a later execution can overwrite. A live draft
  // keeps its ordinary URL, even while its agent is saving new revisions.
  const changed = new Set<string>(), cards = new Set<string>();
  for (const { entry, phase, execution } of stages.reverse()) {
    const paths = execution.outputs ?? [];
    const key = execution.dir.split('/')[0] + '/' + phase;
    if (!cards.has(key) && execution.state === 'completed') {
      for (const path of paths) if (changed.has(path)) {
        (entry.versions[phase] ??= Object.create(null))[path] = execution.executionId;
      }
    }
    cards.add(key);
    for (const path of paths) changed.add(path);
  }
  return result;
}
