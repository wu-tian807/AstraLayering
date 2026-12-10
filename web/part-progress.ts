import { groupStepId } from '../.agents/skills/live2d-maker/shared/step-paths.js';
import { readStep, type StepStatus } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { safePath } from './files.ts';
import { currentAgentCalls, throttled, type AgentCall } from './agent-progress.ts';
import { partStages } from './part-stages.ts';
import { executionStatus } from './execution-state.js';
import { statusLabel } from './progress.js';

export const phases = ['outline', 'children'] as const;
type Phase = typeof phases[number];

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

  // A request is written after obtaining a slot. Use the latest call for each phase and depth.
  const calls = await currentAgentCalls(directory, section, files, errors, activeSince ?? failedSince, !!failedSince);
  const latest: Record<Phase, Map<number, AgentCall>> = { outline: new Map(), children: new Map() };
  for (const call of calls) {
    const match = /^(分层SVG制作|逐层结构拆分)-depth(\d{2})$/.exec(call.name);
    if (!match) continue;
    const phase = match[1] === '分层SVG制作' ? 'outline' : 'children';
    latest[phase].set(Number(match[2]) - 1, call);
  }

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
      // Completed markers also cover archived exports that omit intermediate records.
      let status = marker === 'running' && activeSince
        ? hasProduct ? 'available' : 'pending'
        : executionStatus(marker, { failed });
      const call = latest[phase].get(depth);
      // A depth-wide call can outlive a single node retry. Its status only applies to running markers.
      if (marker === 'running' && call) {
        if (call.failed) {
          status = 'failed';
          detail = '调用失败，请查看运行记录：' + call.name;
        } else if (activeSince && !call.finished) {
          status = throttled(call) ? 'throttled' : 'running';
          detail = status === 'throttled' ? call.retryError!
            : phase === 'outline' ? '正在提取 / 修刻 SVG' : '正在分析直属结构';
        }
      }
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
  return partStages(section, calls, !!activeSince, step, failed, files, groups);
}
