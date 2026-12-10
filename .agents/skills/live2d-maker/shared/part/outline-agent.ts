import { groupStepId } from './part-steps.ts';
import { publishObservations, publishReportText } from '../report-assets.ts';
import { runtimePrompt } from '../knowledge.ts';
import { partStep } from '../agents/models.ts';
import { asCheck, checkedTurn, missingSubmit } from '../harness/checked-turn.ts';
import { toolCatalog, toolDefinition } from '../harness/tool-config.ts';
import { outlineReviewLimit, partProfile } from './profile.ts';
import { mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import sharp from 'sharp';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import { createBitmapTool } from './bitmap-tool.ts';
import { textResult, type FunctionTool } from '../harness/function-tools.ts';
import { groupValues, partKnowledge } from './group-prompts.ts';
import { findGroup, writeAtomic } from './groups.ts';
import type { DrawingContext, GroupContext, ReviewContext, ReviewedSvgArtifact, StepResult, SvgArtifact } from './layering-types.ts';
import { createSvgPreviewTool, createSvgReadTool, taskObservation, validateGroupSvg, type Canvas, type SvgObservation } from './svg-tools.ts';
import { taskRootOf, toAgentPath } from '../task-paths.ts';
import { createParentRegionTool, withoutCopyAttributes } from './parent-region.ts';
import { clearCopyDecision } from './parent-copy-decision.ts';
import { completedReviewCount, draftPath, outlineReviewProgress, publishSvg, readReviewReport, svgHash as hash, type Review } from './artifact-facts.ts';
import { runReviewSchedule } from '../review-schedule.ts';
import { runRepairContinuation } from '../step-continuation.ts';
import type { PromptRound } from '../prompt-rounds.ts';

const repairProgressPath = (reportPath: string, round: number) => join(dirname(reportPath), `repair-${round}.continuation.json`);

async function recordRepair(output: string, round: number, prompt: string) {
  const directory = output.replace(/\.svg$/, '.repairs');
  await mkdir(directory, { recursive: true });
  const entries = await readdir(directory, { withFileTypes: true });
  let sequence = entries.reduce((max, entry) =>
    entry.isDirectory() && /^[1-9]\d*$/.test(entry.name) ? Math.max(max, Number(entry.name)) : max, 0) + 1;
  let attempt: string;
  while (true) {
    attempt = join(directory, String(sequence));
    try { await mkdir(attempt); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      sequence++;
    }
  }
  await writeAtomic(join(attempt, 'round.txt'), `${round}\n`);
  await writeAtomic(join(attempt, 'prompt.txt'), prompt);
}

async function inputs(context: GroupContext) {
  const reference = resolve(context.directory, context.references.baseSubject);
  const metadata = await sharp(reference).metadata();
  const canvas: Canvas = { width: metadata.autoOrient.width, height: metadata.autoOrient.height };
  const completion = context.parent?.steps.completion;
  if (context.parent && (completion?.status !== 'completed' || !completion.output)) {
    throw new Error(`父组 ${context.parent.id} 尚未产出完成 SVG`);
  }
  const parent = completion?.output ? await realpath(resolve(context.directory, completion.output.path)) : undefined;
  return { reference, canvas, parent };
}

// Paths, including groups.json for the group's node, are spelled in the prompt with {uri:}.
function runtime(context: GroupContext, input: Awaited<ReturnType<typeof inputs>>, round?: number) {
  return { ...groupValues(context.group.id, input.canvas), ...(round ? { review_round: String(round) } : {}) };
}

export function groupNoteTool(context: Pick<GroupContext, 'group' | 'store'>): FunctionTool {
  const store = context.store;
  if (!store) throw new Error('轮廓绘制需要 GroupStore 才能修正本组 note');
  return {
    ...toolDefinition('update_group_note'),
    async execute(value, signal) {
      signal.throwIfAborted();
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('仅提交 oldText 和 newText');
      const args = value as Record<string, unknown>;
      if (Object.keys(args).some(key => !['oldText', 'newText'].includes(key)) ||
          typeof args.oldText !== 'string' || !args.oldText.trim() || typeof args.newText !== 'string' || !args.newText.trim()) {
        throw new Error('仅提交非空 oldText 和 newText');
      }
      const before = context.group.note ?? '', index = before.indexOf(args.oldText);
      if (index < 0 || before.indexOf(args.oldText, index + 1) >= 0) throw new Error('oldText 必须唯一匹配当前组 note');
      const note = before.slice(0, index) + args.newText + before.slice(index + args.oldText.length);
      await store.update(document => {
        signal.throwIfAborted();
        const group = findGroup(document, context.group.id);
        if ((group.note ?? '') !== before) throw new Error('当前组 note 已变化，未覆盖其他修改');
        group.note = note;
      });
      // 同一轮返修后的 reviewer 也须读取新说明，而不是旧的上下文快照。
      context.group.note = note;
      return textResult({ groupId: context.group.id, note });
    },
  };
}

export async function drawGroupOutline(
  context: DrawingContext, agents: Pick<AgentDispatcher, 'run'>,
  repair?: { candidate: string; round: number; promptRound?: PromptRound },
): Promise<SvgArtifact> {
  const profile = partProfile(context);
  const knowledge = partKnowledge(profile, 'outline');
  const input = await inputs(context);
  const output = resolve(context.outputPath);
  if (!output.endsWith('.svg')) throw new Error('轮廓输出路径须以 .svg 结尾');
  const draft = output.endsWith('.draft.svg') ? output : draftPath(output);
  await mkdir(dirname(draft), { recursive: true });
  // A continued step keeps the draft drawn so far; a repair starts from its candidate.
  const resumed = !repair && !!context.resumeDraft;
  if (!resumed) {
    await clearCopyDecision(context.directory, context.group.id);
    await rm(draft, { force: true });
  }
  if (repair) await writeAtomic(draft, await readFile(repair.candidate));
  const observations: SvgObservation[] = [];
  // 首次绘制和返修使用同一组工具，均允许修正本组 note。
  const noteRepair = groupNoteTool(context);
  const preview = createSvgPreviewTool({ ...input, parent: input.parent, directory: context.directory,
    observationDirectory: join(context.directory, 'observations', 'outline', context.group.id),
    observed: entry => observations.push(entry) });
  const write: FunctionTool = {
    ...toolDefinition('write_outline_svg'),
    async execute(value, signal) {
      signal.throwIfAborted();
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'svg') ||
          typeof (value as { svg?: unknown }).svg !== 'string' || !(value as { svg: string }).svg.trim()) throw new Error('仅提交非空 svg 文本，草稿路径由程序绑定');
      // A drawn outline is no longer a copy of the parent, even when it starts from one.
      await clearCopyDecision(context.directory, context.group.id);
      await writeAtomic(draft, withoutCopyAttributes((value as { svg: string }).svg));
      const bytes = await validateGroupSvg(draft, context.group.id, input.canvas, input.parent, true);
      return textResult({ path: await toAgentPath(taskRootOf(context.directory), draft), bytes: bytes.length, note: '草稿结构检查通过，仍须预览和视觉自检' });
    },
  };
  // Offered where the section's catalog defines it, only to a first drawing with a parent completion to copy from.
  const copy = toolCatalog(profile.toolsDirectory).names().includes('copy_parent_region')
    ? [createParentRegionTool({ directory: context.directory, parentPath: input.parent ?? '', reference: input.reference, canvas: input.canvas, groupId: context.group.id,
      draft, overrides: profile.toolsDirectory })] : [];
  const drawingPrompt = knowledge.render('main', runtime(context, input), { taskRoot: taskRootOf(context.directory), group: context.group.id });
  // 返修是绘制 thread 的下一轮，只给出 review 报告与返修要求；本次输入已在绘制轮给出。
  // 原 thread 不可用时 recoveryPrompt 在新会话中补上原绘制任务。
  const repairPrompt = repair && knowledge.render('repair', runtime(context, input, repair.round), {
    taskRoot: taskRootOf(context.directory), group: context.group.id, round: repair.promptRound,
  });
  if (repairPrompt) await recordRepair(output, repair.round, repairPrompt);
  const continuation = repair?.promptRound && repair.promptRound.id !== 'initial' ? `-${repair.promptRound.id}` : '';
  await checkedTurn({ agents, records: join(context.directory, groupStepId(context.group.id, 'outline'), repair ? `repair-${repair.round}${continuation}-checks` : 'checks'),
    task: {
      step: partStep(profile.id, repair ? 'outline_repair' : 'outline'),
      name: `${repair ? '组轮廓返修' : '组轮廓绘制'}-${context.group.id}`, cwd: context.directory, outputDirectory: join(context.directory, groupStepId(context.group.id, 'outline')),
      tools: knowledge.tools(repair ? 'repair' : 'main', [preview, write, createSvgReadTool(context.directory),
        createBitmapTool(context.directory, join(context.directory, 'observations', 'outline', context.group.id)),
        noteRepair, ...copy]).filter(tool => (input.parent && !repair) || tool.name !== 'copy_parent_region'),
      prompt: repairPrompt || drawingPrompt,
      ...(repairPrompt ? { recoveryPrompt: `${drawingPrompt}\n\n${runtimePrompt('outline-repair-resume')}${repairPrompt}` } : {}),
    },
    check: async () => {
      await asCheck('missing-file', () => realpath(draft).catch(error => {
        throw new Error(`模型回合已结束，但没有生成轮廓文件：${draft}`, { cause: error });
      }));
      await asCheck('invalid-output', () => validateGroupSvg(draft, context.group.id, input.canvas, input.parent, true));
    } });
  if (draft !== output) await publishSvg(draft, output);
  return { path: output };
}

async function reviewOnce(
  context: GroupContext, candidate: string, reportPath: string, round: number, agents: Pick<AgentDispatcher, 'run'>,
): Promise<Review> {
  const profile = partProfile(context);
  const input = await inputs(context);
  const knowledge = partKnowledge(profile, 'outline');
  const bytes = await validateGroupSvg(candidate, context.group.id, input.canvas, undefined, true);
  const candidateHash = hash(bytes);
  await rm(repairProgressPath(reportPath, round), { force: true });
  const observations: SvgObservation[] = [];
  const preview = createSvgPreviewTool({ ...input, parent: input.parent, directory: context.directory,
    observationDirectory: join(context.directory, 'observations', 'review', context.group.id),
    observed: entry => observations.push(entry) });
  let submitted: Review | undefined;
  const submit: FunctionTool = {
    ...toolDefinition('submit_review'),
    async execute(value, signal) {
      signal.throwIfAborted();
      if (submitted) throw new Error('本轮审查已提交');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('审查结论须为对象');
      const raw = value as Record<string, unknown>;
      if (typeof raw.verdict !== 'string' || !['pass', 'revise', 'blocked'].includes(raw.verdict) || typeof raw.feedback !== 'string' || !raw.feedback.trim() ||
          Object.keys(raw).some(key => !['verdict', 'feedback'].includes(key))) throw new Error('无效审查结论或意见');
      if (raw.verdict !== 'blocked' && !observations.some(entry => entry.source === candidate && entry.mode !== 'svg')) {
        throw new Error('必须先用 preview_svg 实际对照候选与参考图');
      }
      if (hash(await readFile(candidate)) !== candidateHash) throw new Error('审查期间候选 SVG 被修改，不能提交');
      const root = taskRootOf(context.directory);
      const evidence = await Promise.all((await publishObservations(observations,
        join(context.directory, groupStepId(context.group.id, 'outline'), 'workspace'), dirname(reportPath), root)).map(entry => taskObservation(root, entry)));
      const feedback = await publishReportText(raw.feedback, join(context.directory, groupStepId(context.group.id, 'outline'), 'workspace'), dirname(reportPath));
      const review: Review = { verdict: raw.verdict as Review['verdict'], feedback,
        candidateHash, observations: evidence, updatedAt: new Date().toISOString() };
      const report = await readReviewReport(reportPath, context.group.id);
      report.reviews.push(review);
      signal.throwIfAborted();
      await writeAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
      submitted = review;
      return textResult({ path: await toAgentPath(taskRootOf(context.directory), reportPath), verdict: review.verdict });
    },
  };
  await checkedTurn({ agents, records: join(context.directory, groupStepId(context.group.id, 'outline'), `review-${round}-checks`),
    task: {
      step: partStep(profile.id, 'outline_review'), name: `组轮廓review-${context.group.id}`, cwd: context.directory, outputDirectory: join(context.directory, groupStepId(context.group.id, 'outline')),
      tools: knowledge.tools('review', [preview, submit, createSvgReadTool(context.directory),
        createBitmapTool(context.directory, join(context.directory, 'observations', 'review', context.group.id))]),
      prompt: knowledge.render('review', runtime(context, input, round), { taskRoot: taskRootOf(context.directory), group: context.group.id }),
    },
    // submit_review already refuses a candidate that changed during the review.
    check: () => { if (!submitted) throw missingSubmit('submit_review', '独立 review 未通过 submit_review 保存结论'); } });
  return submitted!;
}

export async function reviewGroupOutline(
  context: ReviewContext, agents: Pick<AgentDispatcher, 'run'>,
  drawing: Pick<AgentDispatcher, 'run'> = agents,
): Promise<StepResult<ReviewedSvgArtifact>> {
  const profile = partProfile(context);
  const maxRounds = outlineReviewLimit(profile.id);
  const candidate = await realpath(resolve(context.directory, context.outline.path));
  const reportPath = context.reportPath;
  const report = await readReviewReport(reportPath, context.group.id);
  const previous = report.reviews.at(-1);
  // Recover the latest valid decision even if the outer step never saved its
  // marker. A blocked attempt from an earlier run leaves its round available.
  const bytes = previous && previous.verdict !== 'blocked' ? await readFile(candidate) : undefined;
  let progress = outlineReviewProgress(report, bytes);
  const result = await runReviewSchedule({
    maxRounds,
    progress: () => progress,
    async review(round) {
      const review = await reviewOnce(context, candidate, reportPath, round, agents);
      report.reviews.push(review);
      progress = review.verdict === 'revise'
        ? { completedReviews: round, verdict: 'revise', repaired: false }
        : { completedReviews: completedReviewCount(report), verdict: review.verdict };
    },
    async repair(round) {
      // The latest committed revise decision supplied this repair.
      const decision = report.reviews.at(-1)!;
      const checkpoint = repairProgressPath(reportPath, round);
      if (decision.repairedCandidateHash) await rm(checkpoint, { force: true });
      const prompts = partKnowledge(profile, 'outline').rounds('repair');
      await runRepairContinuation(checkpoint, prompts, async (promptRound, { last }) => {
        await drawGroupOutline({ ...context, outputPath: candidate }, drawing, { candidate, round, promptRound });
        if (last) {
          decision.repairedCandidateHash = hash(await readFile(candidate));
          await writeAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
        }
      });
      progress = { completedReviews: round, verdict: 'revise', repaired: true };
    },
  });
  if (result.kind === 'done') {
    if (result.outcome === 'pass') return { status: 'completed', output: { ...context.outline, reviewOutcome: 'pass' } };
    return { status: 'completed', output: { ...context.outline, reviewOutcome: 'repaired',
      note: `已按第 ${progress.completedReviews} 轮意见返修并自检，不再复审` } };
  }
  if (result.reason === 'review-blocked') {
    return { status: 'pending', message: `轮廓 review blocked：${report.reviews.at(-1)!.feedback}；报告：${reportPath}` };
  }
  return { status: 'pending', message: `轮廓 review blocked：${previous?.verdict === 'blocked'
    ? previous.feedback : '当前 SVG 与已通过的审查候选不一致'}；已用完 ${maxRounds} 轮审查；报告：${reportPath}` };
}
