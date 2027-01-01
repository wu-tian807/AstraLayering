import { reserveWork } from '../agents/work.ts';
import { runLayout } from '../run-layout.ts';
import { type ReviewSource } from '../agents/system-tools.ts';
import { CheckFailure, type TurnValidator } from '../harness/checked-turn.ts';
import { stepKnowledge } from '../knowledge.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../harness/environment.ts';
import { retryDelays } from '../agents/runtime.ts';
import { sectionDirectory, resolveInput, resolveRunsDirectory } from '../paths.ts';
import type { SectionId } from '../workflow-graph.ts';
import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runAgent, type Agent, type AgentRequest } from './agent.ts';
import { checkKrita, type KritaInstallation } from './krita.ts';
import type { StepDefinition } from './steps.ts';
import { readStep, type ChainStep, type StepStatus } from '../step-chain.ts';
import { rangeSummary, runSection } from '../step-section.ts';
import { includesStep, resolveStepRange, type StepSelection } from '../step-range.ts';
import { canonicalPath, fileInfo, rasterSteps } from './run-store.ts';
import { taskRootOf } from '../task-paths.ts';
import { buildReviewPrompt, member, revisionOf, runReviews } from './review.ts';
import { type AgentStep } from '../agents/models.ts';
import { requireCurrentLayout } from '../../workflow/layout.ts';
import { preflightAgentSteps } from '../agents/preflight.ts';
import { SectionKrita, kritaRecordFile } from '../krita/section-krita.ts';
import { createKritaTool } from '../krita/tool.ts';
type ResolvedStep = StepDefinition & {model:string;effort:NonNullable<StepDefinition['effort']>;review?:NonNullable<StepDefinition['review']> & {model:string;effort:NonNullable<StepDefinition['effort']>}};

export type WorkflowOptions = {
  name: string;
  dir?: string;
  krita?: string;
  dryRun?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
  selection?: StepSelection;
};
export type Dependencies = {
  agent?: Agent;
  environment?: WorkflowEnvironment;
  preflight?: (path: string) => Promise<KritaInstallation>;
  steps?: readonly StepDefinition[];
  runsDirectory?: string; // Optional injected root; explicit --dir takes precedence.
};

async function checkFiles(directory: string, files: readonly string[]): Promise<void> {
  for (const file of files) {
    const info = await lstat(join(directory, file)).catch(() => undefined);
    if (!info) throw new CheckFailure('missing-file', `步骤尚不能完成，缺少有效交付：${file}`, { detail: `交付 ${file} 未生成` });
    if (!info.isFile() || info.size === 0) throw new CheckFailure('invalid-output', `步骤尚不能完成，交付为空或不是普通文件：${file}`, { detail: `交付 ${file} 为空或不是普通文件` });
  }
}

export type Passthrough = { reason: string; deliver(): Promise<void> };
export type KritaSection<Input> = {
  id: Extract<SectionId, 'raster-layering' | 'clothing-raster-layering' | 'character-assembly' | 'shadow' | 'normal-depth'>;
  // `krita`: the section's Krita, reserved when the step uses Krita.
  tools?(output: string, input: Input, step: StepDefinition, phase: string, krita?: SectionKrita): NonNullable<AgentRequest['tools']>;
  // The upstream section's final step, which must be completed before this section runs.
  upstreamStep?(input: Input): ChainStep;
  prepareStep?(output: string, input: Input, step: StepDefinition, krita: KritaInstallation): Promise<void>;
  prepareStepWorkspace?(output: string, input: Input, step: StepDefinition, status: StepStatus): Promise<void>;
  prepareDelivery?(output: string, input: Input, step: StepDefinition): Promise<void>;
  validateDelivery?(output: string, input: Input, step: StepDefinition, krita: KritaInstallation, dryRun?: boolean): Promise<void>;
  // Idempotent publication after validation. A failed publication can be resumed
  // without invoking the producer again.
  publishDelivery?(output: string, input: Input, step: StepDefinition): Promise<void>;
  deliveryWarnings?(input: Input, step: StepDefinition): Promise<readonly string[]>;
  // A step this input needs no agent for: deliver() writes its required files
  // itself, e.g. copies the upstream result when there is no dress-up to strip.
  passthrough?(output: string, input: Input, step: StepDefinition): Promise<Passthrough | undefined>;
  steps: readonly StepDefinition[];
  resolveInput(name: string, root: string): Promise<Input>;
  validateInput(value: unknown): value is Input;
  inputDirectories(input: Input): readonly string[];
  additionalOutputs?(input: Input, step: StepDefinition): Promise<string[]>;
  inputs?(input: Input, step: StepDefinition): readonly string[];
  buildPrompt(step: StepDefinition, input: Input, output: string, previous: readonly string[]): Promise<string>;
};

// Upstream runs from before the step was recorded have no step directory; they
// are read as they are. An unfinished upstream step must finish first.
async function requireUpstreamStep(step: ChainStep | undefined): Promise<void> {
  if (!step) return;
  const { status } = await readStep(step.directory);
  if (status !== 'absent' && status !== 'completed') throw new Error(`上游步骤 ${step.id} 尚未完成（${step.directory}），请先完成上游再运行本管线。`);
}

export async function runWorkflow<Input>(section: KritaSection<Input>, options: WorkflowOptions, dependencies: Dependencies = {}): Promise<string> {
  const root = resolveRunsDirectory(options.dir ?? dependencies.runsDirectory);
  const requested = sectionDirectory(options.name, section.id, root);
  await requireCurrentLayout(dirname(requested));
  const info = await fileInfo(requested);
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error(`管线目录必须是普通目录：${requested}`);
  const directory = await canonicalPath(requested);
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const declared = dependencies.steps ?? section.steps;
  const range = resolveStepRange(declared.map(step => step.id), options.selection);
  const definitions = declared.map(step => ({ ...step,
    ...(step.modelStep ? environment.stepModels[step.modelStep] : {}),
    ...(step.review ? { review: { ...step.review, ...(step.review.modelStep ? environment.stepModels[step.review.modelStep] : {}) } } : {}),
  })).map(step => {
    if (includesStep(range, step.id) && (!step.model || !step.effort || step.review && (!step.review.model || !step.review.effort))) {
      throw new Error(`${step.id} 缺少模型配置`);
    }
    return step as ResolvedStep;
  });
  const taskRoot = taskRootOf(directory);
  const previous: string[] = [];
  const previews: string[] = [];
  const passthroughs = new Map<string, Passthrough>();
  const byId = new Map(definitions.map(step => [step.id, step]));
  // The section's own Krita. A step whose definition does not opt out with
  // `krita: false` reserves a machine-wide Krita slot before it starts (queueing
  // while all are taken) and its drawing, review and repair agents get the krita tool;
  // other steps get neither. The slot and Krita are released when the section ends.
  let sectionKrita: SectionKrita | undefined;
  let krita: KritaInstallation;
  let reference: Input;
  try {
    const plan = await runSection({ directory, steps: rasterSteps(directory, definitions, step => section.inputs?.(reference, step) ?? [],
      section.additionalOutputs && (step => section.additionalOutputs!(reference, step))), range, dryRun: options.dryRun, signal: options.signal,
      progress: options.progress,
      async check(plan) {
        if (plan.selected.some(step => plan.statuses.get(step.id) !== 'completed')) {
          reference = await section.resolveInput(options.name, root);
          await requireUpstreamStep(section.upstreamStep?.(reference));
          const agents = new Set<AgentStep>();
          for (const selected of plan.selected) {
            if (plan.statuses.get(selected.id) === 'completed') continue;
            const step = byId.get(selected.id)!;
            const passthrough = await section.passthrough?.(taskRoot, reference, step);
            if (passthrough) { passthroughs.set(step.id, passthrough); continue; }
            for (const key of [step.modelStep, step.review?.modelStep, step.review?.repairModelStep]) if (key) agents.add(key);
          }
          if (!dependencies.agent && !options.dryRun && agents.size) {
            await preflightAgentSteps(environment, [...agents], { runsRoot: root, progress: options.progress });
          }
        }
        if (!options.krita?.trim()) throw new Error('必须提供 --krita <已安装的 Krita 可执行文件路径>。');
        const kritaPath = resolveInput(options.name, options.krita, root);
        krita = await (dependencies.preflight ? dependencies.preflight(kritaPath) : checkKrita(kritaPath, environment.env));
        options.progress?.(`前置检查通过：Krita ${krita.executable}`);
      },
      async validateSaved({ id }) {
        await section.validateDelivery?.(taskRoot, reference, byId.get(id)!, krita);
      },
      step: (chainStep, status) => stepWork(byId.get(chainStep.id)!, status),
    });
    if (options.dryRun) return previews.join('\n\n') || '当前已定义步骤均已完成；无需调用模型。';
    if (range) return rangeSummary(plan);
    return `已完成当前已定义步骤。交付目录：${taskRoot}`;
  } finally { await sectionKrita?.release(); }

  async function logDeliveryWarnings(step: StepDefinition) {
    for (const warning of await section.deliveryWarnings?.(reference, step) ?? []) {
      options.progress?.(`${step.id} 结构检查提示：${warning}`);
    }
  }

  async function stepWork(step: ResolvedStep, status: StepStatus) {
    if (status === 'completed') return;
    const passthrough = passthroughs.get(step.id);
    const prompt = () => section.buildPrompt(step, reference, taskRoot, previous);
    if (options.dryRun) {
      if (passthrough) previews.push(passthrough.reason);
      else {
        previews.push(await prompt());
        if (step.review) previews.push(buildReviewPrompt(step, { kind: 'review', round: 1 }, undefined, taskRoot));
      }
      return async () => {};
    }
    const validators: TurnValidator[] = [];
    if (section.prepareDelivery) validators.push(() => section.prepareDelivery!(taskRoot, reference, step));
    if (section.validateDelivery) validators.push(() => section.validateDelivery!(taskRoot, reference, step, krita));
    const check = () => checkFiles(taskRoot, step.requiredFiles);
    if (passthrough) return async () => {
      options.progress?.(passthrough.reason);
      await passthrough.deliver();
      for (const validate of validators) await validate();
      await check();
    };
    return async () => {
      const instance = sectionKrita ??= new SectionKrita({ section: directory, krita: krita.executable, env: environment.env,
        record: join(taskRoot, 'agents', section.id + '-' + kritaRecordFile) });
      if (step.krita !== false) await instance.reserve(options.signal, waiting => options.progress?.(step.id + ' ' + waiting));
      const knowledge = stepKnowledge(step.knowledge.section, step.knowledge.step);
      const invoke = async (text: string, unit: string, verify: (directory?: string) => Promise<void>,
        revision?: string, feedback?: ReviewSource) => {
        const reviewer = unit.startsWith('review-');
        const role = reviewer ? 'review' : unit === 'draw' ? 'main' : 'repair';
        const owner = reviewer ? 'reviewer' : 'painter';
        const work = await reserveWork(owner);
        const key = reviewer ? step.review!.modelStep : feedback ? step.review!.repairModelStep : step.modelStep;
        const selected = key ? environment.stepModels[key] : reviewer ? step.review! : step;
        const resumeContext = feedback ? await prompt() : undefined;
        if (unit === 'draw') {
          const session = work ? await runLayout(taskRoot).session(work.assignment.sessionId) : taskRoot;
          await section.prepareStep?.(session, reference, step, krita);
          await section.prepareStepWorkspace?.(work?.workspace ?? join(taskRoot, 'workspace'), reference, step, status);
        }
        options.progress?.(step.id + ' ' + unit + ' (' + selected.model + ' / ' + selected.effort + ')');
        return runAgent({
          role: reviewer ? 'review' : step.review ? 'reviewed' : undefined, feedback,
          assignment: work?.assignment, work: { owner, unit, revision },
          prompt: text, resumeContext,
          directory, outputDirectory: taskRoot, model: selected.model, effort: selected.effort, environment, step: key,
          tools: knowledge.tools(role, [
            ...section.tools?.(taskRoot, reference, step, unit, instance) ?? [],
            ...(step.krita === false ? [] : [createKritaTool(instance, taskRoot)])]),
          imageNormalization: { env: environment.env, runsRoot: root, progress: options.progress },
          threadId: work?.session?.threadId, signal: options.signal,
          validators: reviewer ? [] : validators, verify,
          onRetry: retry => options.progress?.(step.id + ' ' + unit + ' 等待重试 ' + retry.attempt + '/' + retryDelays.retries),
          onEvent: async event => {
            if (event.type === 'item.completed' && event.item.type === 'agent_message') options.progress?.(event.item.text);
            if (event.type === 'error') options.progress?.('SDK ' + event.message);
          },
        }, undefined, dependencies.agent);
      };
      const document = step.requiredFiles.find(file => file.endsWith('.kra'));
      const draw = member('draw');
      if (draw?.state !== 'completed') {
        // An in-place edit must not pass by finding its pre-existing input.
        const path = document && join(taskRoot, document);
        const before = draw?.revision ?? (path && step.inputFiles?.includes(document!) ? await revisionOf(path) : undefined);
        await invoke(await prompt(), 'draw', async () => {
          await check();
          if (before && path && await revisionOf(path) === before)
            throw new CheckFailure('invalid-output', '尚未保存本次修改', { detail: '工程仍是输入版本，请保存本次修改 ' + document });
        }, before);
      }
      if (step.review) {
        if (!document) throw new Error('待审阅的步骤缺少工程声明');
        await runReviews({ step, root: taskRoot, document: join(taskRoot, document), invoke, check,
          progress: options.progress, signal: options.signal });
      }
      await checkFiles(taskRoot, step.requiredFiles);
      await logDeliveryWarnings(step);
      options.signal?.throwIfAborted();
      await section.publishDelivery?.(taskRoot, reference, step);
    };
  }
}
