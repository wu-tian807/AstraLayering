import type { Observation } from './execution-index.ts';
import { groupDepth, layerItem, partFiles, partSteps } from '../.agents/skills/live2d-maker/shared/step-paths.js';
import { groupSteps } from '../.agents/skills/live2d-maker/shared/part/part-steps.ts';
import type { StepStatus } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { currentAgentCalls } from './agent-progress.ts';
import { partStages, partStepStatus } from './part-stages.ts';
import { aggregateStatus } from './execution-state.js';
import { statusLabel } from './progress.js';

export { groupSteps as phases };
type Phase = typeof groupSteps[number];

export async function partProgress(directory: string, section: string, groups: any[], files: Set<string>,
  errors: string[], activeSince?: string, failedSince?: string, failed = !!failedSince, indexed?: Observation, completed?: ReadonlySet<string>) {
  const step = async (id: string): Promise<StepStatus> => {
    const state = indexed?.steps[id]?.state;
    return !state || state === 'pending' ? 'absent' : state === 'completed' ? 'completed' : 'running';
  };
  const entries: any[] = [];
  const visit = (nodes: any[]) => nodes.forEach(node => { entries.push(node); visit(node.groups ?? []); });
  visit(groups);
  const calls = await currentAgentCalls(directory, section, files, errors, activeSince ?? failedSince, true, indexed?.requests);
  const latest = calls.at(-1);
  const batches = new Map(calls.map(call => [call.request, call]));
  const unassignedFailure = failed && ![...batches.values()].some(call => call.failed);

  for (const node of entries) {
    node.webPhases = {};
    node.webMessages = {};
    node.webDetails = {};
    node.webHasProducts = {};
    const work = indexed?.parts[node.id];
    const folder = work?.outline ? work.outline.workspace + '/parts/' + node.id : undefined;
    delete node.webWorkspace;
    if (folder) node.webWorkspace = folder;
    const finalSvg = files.has(`${partFiles(section).parts}/${node.id}.svg`);
    const publishedImage = files.has(`${partFiles(section).parts}/${node.id}.png`);
    const workspace = folder;
    const outlineDraft = files.has(workspace + '/outline.draft.svg');
    const extraction = files.has(workspace + '/extracted.png') || files.has(workspace + '/extracted.incoming.png');
    const childCount = node.groups?.length ?? 0;
    const split = childCount > 0 || !!node.splitReason || node.kind === 'part' && finalSvg;
    const [outline, children]: StepStatus[] = [
      finalSvg ? 'completed' : work?.outline?.running ? 'running' : 'absent',
      split ? 'completed' : work?.children?.running ? 'running' : 'absent',
    ];

    const mark = (phase: Phase, marker: StepStatus, hasProduct: boolean, detail: string) => {
      if (completed) {
        const key = section + '/' + partSteps[phase] + '/' + layerItem(groupDepth(node.id));
        const status = completed.has(key) ? 'done' : 'unrecorded';
        node.webPhases[phase] = status;
        node.webMessages[phase] = statusLabel(status);
        return;
      }
      const request = work?.[phase]?.request;
      const call = request ? batches.get(request) : undefined;
      const status = partStepStatus(marker, !!activeSince, unassignedFailure, call, hasProduct);
      if (status === 'failed' && call?.failed) detail = '调用失败，请查看运行记录：' + call.name;
      if (status === 'throttled') detail = call!.retryError!;
      if (status === 'running') detail = phase === 'outline' ? '正在提取 / 修刻 SVG' : '正在分析直属结构';
      node.webPhases[phase] = status;
      node.webMessages[phase] = statusLabel(status);
      node.webHasProducts[phase] = marker === 'running' && hasProduct;
      if (detail) node.webDetails[phase] = detail;
    };
    mark('outline', outline, finalSvg || publishedImage || outlineDraft || extraction,
      publishedImage ? '已发布部件 PNG' : outline === 'completed' || finalSvg ? '已保存三态 SVG'
        : outlineDraft ? '提取与修刻草稿' : extraction ? '提取草稿 PNG' : '');
    mark('children', children, split,
      node.kind === 'part' ? '终止 part，不再拆分' : children === 'completed' || split ? `直属节点 ${childCount} 个` : '');
  }
  const phaseStates = Object.fromEntries(groupSteps.map(phase => [phase, aggregateStatus(entries.map(node => node.webPhases[phase]))]));
  const layers = aggregateStatus(Object.values(phaseStates));
  const progress = await partStages(section, latest, !!activeSince, step, unassignedFailure, files, layers);
  Object.assign(progress.states, phaseStates, { layers });
  return progress;
}
