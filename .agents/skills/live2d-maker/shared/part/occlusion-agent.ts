import { reserveWork } from '../agents/work.ts';
import { writeAtomic } from '../write-atomic.ts';
import { partSteps } from '../step-paths.js';
import { partStep } from '../agents/models.ts';
import { checkedTurn, missingSubmit } from '../harness/checked-turn.ts';
import { toolDefinition } from '../harness/tool-config.ts';
import { partKnowledge } from './group-prompts.ts';
import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import { artifactPath } from './artifact-facts.ts';
import { textResult, type FunctionTool } from '../harness/function-tools.ts';
import { nodeSeed } from './groups.ts';
import type { OcclusionContext } from './layering-types.ts';
import { mergePartSvgs } from './merge-svg.ts';
import { occlusionPath, readOcclusionPlan, depthRegions, occlusionSourceHash, terminalParts, validateOcclusionPlan, type OcclusionPlan } from './occlusion-plan.ts';
import { createSvgPreviewTool } from '../tools/preview_svg/index.ts';
import { taskRootOf, toAgentPath } from '../task-paths.ts';

export async function planPartOcclusion(context: OcclusionContext, agents: Pick<AgentDispatcher, 'run'>): Promise<{ status: 'completed'; output: OcclusionPlan }> {
  const profile = context.profile;
  const knowledge = partKnowledge(profile, 'occlusion');
  const sourceHash = await occlusionSourceHash(context);
  const reference = resolve(context.directory, context.references.baseSubject);
  const meta = await sharp(reference).metadata();
  const agent = await reserveWork('occlusion');
  const directory = agent?.workspace ?? join(context.directory, partSteps.occlusion, 'workspace');
  const candidatePath = join(directory, 'candidate.svg');
  const parts = await Promise.all(terminalParts(context).map(async ({ group, parent }) => ({
    ...nodeSeed(group), parent: parent?.id,
    full: await realpath(artifactPath(context.directory, group.id, 'completion')),
  })));
  const root = taskRootOf(context.directory), task = (path: string) => toAgentPath(root, path);
  let candidate: OcclusionPlan | undefined;
  let submitted = false;
  async function verify() {
    if (await occlusionSourceHash(context) !== sourceHash) throw new Error('层级规划期间输入发生变化，请重新规划');
  }
  function active() { if (submitted) throw new Error('层级规划已结束'); }
  const propose: FunctionTool = {
    ...toolDefinition('propose_occlusion'),
    async execute(value, signal) {
      signal.throwIfAborted(); active(); await verify();
      if (!value || typeof value !== 'object' || !Array.isArray((value as { layers?: unknown }).layers)) throw new Error('需要 layers 数组');
      const rows = (value as { layers: OcclusionPlan['layers'] }).layers;
      const proposal = validateOcclusionPlan({ version: 3, direction: 'back-to-front', sourceHash, layers: rows }, context, sourceHash);
      const leaves = terminalParts(context);
      await mergePartSvgs({ directory: context.directory, outputPath: candidatePath,
        // Text regions cannot be cut into SVG geometry here. Show each whole part once,
        // at its rearmost depth, and explicitly label this preview as approximate.
        groups: [...proposal.layers].sort((a, b) => Math.min(...depthRegions(a).map(r => r.level)) - Math.min(...depthRegions(b).map(r => r.level)))
          .map(row => leaves.find(entry => entry.group.id === row.id)!.group),
        parts: parts.map(part => ({ groupId: part.id, svg: { path: part.full } })) });
      candidate = proposal;
      return textResult({ candidate: await task(candidatePath), ids: proposal.layers.map(row => row.id),
        multiDepthParts: proposal.layers.filter(row => row.levels).map(row => row.id),
        previewNote: '整件 SVG 仅按各件最靠后的深度叠放；多深度部件未按文本切片，此预览不能证明其实际穿插效果。逐区域对照原图核对，实际拆层在 raster step01 完成。' });
    },
  };
  const submit: FunctionTool = {
    ...toolDefinition('submit_occlusion'),
    async execute(_value, signal) {
      signal.throwIfAborted(); active(); await verify();
      if (!candidate) throw new Error('请先调用 propose_occlusion 生成候选层级表');
      const output = validateOcclusionPlan(candidate, context, sourceHash);
      await writeAtomic(occlusionPath(context.directory), JSON.stringify(output, null, 2) + '\n');
      submitted = true;
      return textResult({ completed: true, parts: output.layers.length });
    },
  };
  return checkedTurn({ agents, records: join(directory, 'checks'),
    task: { assignment: agent?.assignment, step: partStep(context.profile.id, 'occlusion'), name: '最终遮挡层级规划', cwd: context.directory,
      outputDirectory: join(context.directory, partSteps.occlusion),
      tools: knowledge.tools('main', [createSvgPreviewTool({ directory: context.directory, reference,
        canvas: { width: meta.autoOrient.width, height: meta.autoOrient.height }, observationDirectory: directory }), propose, submit]),
      // Paths are spelled in the prompt with {uri:}; the agent reads groups.json itself.
      prompt: knowledge.render('main', { width: String(meta.autoOrient.width), height: String(meta.autoOrient.height) }, { taskRoot: root }) },
    validators: [async () => {
      submitted = false;
      const plan = await readOcclusionPlan(context, sourceHash);
      submitted = !!plan;
      return plan;
    }],
    check: (_, [output]) => {
      if (!output) throw missingSubmit('submit_occlusion', '层级规划未提交完整表');
      return { status: 'completed' as const, output };
    } });
}
