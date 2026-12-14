import { groupStepId, groupSteps, layerTaskName, parentGroupId } from '../.agents/skills/live2d-maker/shared/part/part-steps.ts';
import { readStep, type StepStatus } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { safePath } from './files.ts';
import { currentAgentCalls } from './agent-progress.ts';
import { partStages, partStepStatus } from './part-stages.ts';
import { aggregateStatus } from './execution-state.js';
import { statusLabel } from './progress.js';

export { groupSteps as phases };
type Phase = typeof groupSteps[number];

// Step markers are dotfiles, which the file inventory skips; read them directly.
export async function stepStatus(directory: string, section: string, id: string): Promise<StepStatus> {
  try { return (await readStep(await safePath(directory, `${section}/${id}`))).status; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'; throw error; }
}

export async function partProgress(directory: string, section: string, groups: any[], files: Set<string>,
  errors: string[], activeSince?: string, failedSince?: string, failed = !!failedSince) {
  const entries: { node: any; depth: number }[] = [];
  const visit = (nodes: any[], depth: number) => nodes.forEach(node => { entries.push({ node, depth }); visit(node.groups ?? [], depth + 1); });
  visit(groups, 0);
  const step = (id: string) => stepStatus(directory, section, id).catch(error => {
    errors.push(`${section}/${id}: ${String(error)}`);
    return 'absent' as const;
  });

  // Independent roots can run, finish or retry in any order. Only a newer
  // attempt of the same batch supersedes its previous request.
  const calls = await currentAgentCalls(directory, section, files, errors, activeSince ?? failedSince, true);
  const latest = calls.at(-1);
  const batches = new Map(calls.map(call => [call.name, call]));
  const unassignedFailure = failed && ![...batches.values()].some(call => call.failed);

  const inspectNode = async ({ node, depth }: typeof entries[number]) => {
    node.webPhases = {};
    node.webMessages = {};
    node.webDetails = {};
    node.webHasProducts = {};
    const outlineStep = groupStepId(node.id, 'outline'), childrenStep = groupStepId(node.id, 'children');
    const [outline, children] = await Promise.all([step(outlineStep), step(childrenStep)]);
    const present = (path: string) => files.has(`${section}/${path}`);
    const finalSvg = present(`parts/${node.id}.svg`);
    const publishedImage = present(`parts/${node.id}.png`);
    const outlineDraft = present(`${outlineStep}/workspace/outline.draft.svg`);
    const extraction = present(`${outlineStep}/workspace/extracted.png`)
      || present(`${outlineStep}/workspace/extracted.incoming.png`);
    const childCount = node.groups?.length ?? 0;
    const split = present(`${childrenStep}/children.json`) || childCount > 0;

    const mark = (phase: Phase, marker: StepStatus, hasProduct: boolean, detail: string) => {
      // A batch can outlive a delivery or a retry. Only its own open markers
      // belong to the call, even when other parents have drafts at this depth.
      const parent = phase === 'outline' && parentGroupId(node.id);
      const call = (parent ? batches.get(layerTaskName(phase, depth, parent)) : undefined)
        ?? batches.get(layerTaskName(phase, depth));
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
  };

  // Bound independent filesystem reads for large trees.
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(entries.slice(offset, offset + 8).map(inspectNode));
  }
  const phaseStates = Object.fromEntries(groupSteps.map(phase => [phase, aggregateStatus(entries.map(({ node }) => node.webPhases[phase]))]));
  const layers = aggregateStatus(Object.values(phaseStates));
  const progress = await partStages(section, latest, !!activeSince, step, unassignedFailure, files, layers);
  Object.assign(progress.states, phaseStates, { layers });
  return progress;
}
