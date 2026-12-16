import { dirname, join } from 'node:path';
import { AgentDispatcher, type AgentOptions } from '../agents/dispatcher.ts';
import { GroupStore, groupCompleted, nodeKind, walkGroups } from './groups.ts';
import { groupStages, type GroupInput, type GroupNode, type LayeringResult, type SvgMerger } from './layering-types.ts';
import type { PreparationInput, PreparationReferences } from './preparation-types.ts';
import type { PartProfile } from './profile.ts';
import { sectionDirectory, resolveRunsDirectory, taskDirectory } from '../paths.ts';
import { requireCurrentLayout } from '../../workflow/layout.ts';
import { toolCatalog } from '../harness/tool-config.ts';
import { sectionAgentSteps, preflightAgentSteps } from '../agents/preflight.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { agentWorkflowStep } from '../agent-knowledge.ts';
import { partSteps, stepName, stepNumber } from '../step-paths.js';
import { includesStep, resolveStepRange, type StepRange, type StepSelection } from '../step-range.ts';
import { planSection, type SectionStep } from '../step-section.ts';
import { readStep } from '../step-chain.ts';
import { groupStep, invalidLayerDelivery } from './part-steps.ts';
import { runSvgLayering, validateLayeringDepth } from './layer-scheduler.ts';
export type PartSection = {
  profile: PartProfile;
  getPreparationDirectory(name: string, root?: string): string;
  loadPreparedReferences(name: string, root?: string, standard?: boolean): Promise<PreparationReferences>;
  preparationRoute(input: PreparationInput): readonly SectionStep[] | Promise<readonly SectionStep[]>;
  prepare(input: PreparationInput, agents: Pick<AgentDispatcher, 'run'>, progress?: (message: string) => void,
    normalization?: ImageProcessingOptions, range?: StepRange, signal?: AbortSignal): Promise<PreparationReferences>;
};
export type PartInput = { reference: PreparationInput; groups: GroupInput | GroupInput[] | null; maxDepth?: number; selection?: StepSelection };
// prepared() is called once the references are ready, before layering starts.
export type PartAdapters = { agents?: Pick<AgentDispatcher, 'createSession' | 'run'>; mergeSvg?: SvgMerger; prepared?(): void };

const firstLayering = stepNumber(partSteps.initial)!;

export async function pendingPartAgentSteps(section: PartSection, reference: PreparationInput,
  range?: StepRange, preparation?: readonly SectionStep[]) {
  const directory = dirname(section.getPreparationDirectory(reference.runName, reference.dir));
  const plan = await planSection({ directory, steps: preparation ?? await section.preparationRoute(reference), range });
  const pending = new Set(plan.selected.filter(step => plan.statuses.get(step.id) !== 'completed').map(step => step.number));
  const steps = sectionAgentSteps(section.profile.id).filter(step => {
    const number = stepNumber(agentWorkflowStep(step))!;
    return number < firstLayering ? pending.has(number) : includesStep(range, number);
  });
  // Publishing a new base resets all groups. Otherwise follow the scheduler's
  // per-group records, since outline and children have no section-wide marker.
  const resetsGroups = steps.includes('part_base_subject') || steps.includes('clothing_preparation');
  if (resetsGroups || (range?.to ?? Infinity) < firstLayering ||
      (await readStep(join(directory, partSteps.initial))).status !== 'completed') return steps;
  const completed = new Set<string>([partSteps.initial]);
  if (includesStep(range, partSteps.outline) || includesStep(range, partSteps.children)) {
    const { groups } = (await GroupStore.open(directory)).snapshot();
    const entries = walkGroups(groups);
    // A missing completed SVG requires a retry. It cannot be drawn on continue.
    if (includesStep(range, partSteps.outline)) for (const { group } of entries) {
      if (group.steps.outline.status !== 'completed' &&
          (await readStep(groupStep(directory, group.id, 'outline').directory)).status === 'completed') {
        throw invalidLayerDelivery(group.id);
      }
    }
    if (entries.length && entries.every(({ group }) => groupCompleted(group))) {
      completed.add(partSteps.outline);
      completed.add(partSteps.children);
    }
  }
  if (includesStep(range, partSteps.occlusion) && (await readStep(join(directory, partSteps.occlusion))).status === 'completed') {
    completed.add(partSteps.occlusion);
  }
  return steps.filter(step => !completed.has(agentWorkflowStep(step)));
}

export async function runPartSection(
  section: PartSection, input: PartInput, adapters: PartAdapters = {},
  agentOptions: AgentOptions = {},
): Promise<{ references: PreparationReferences; layering?: LayeringResult }> {
  validateLayeringDepth(input.maxDepth);
  if (section.profile.id === 'clothing-part-layering' && input.reference.image !== undefined) {
    throw new Error(`衣服 part 按 --name 读取上游，不接受 --image。请将简化穿衣角色图放到 ${join(sectionDirectory(input.reference.runName, 'part-layering', input.reference.dir), 'references/simplified-subject.png')}，或先执行同名 part-layering。`);
  }
  if (section.profile.id === 'clothing-part-layering' && input.reference.standard !== undefined) {
    throw new Error('--standard / --no-standard 只适用于人物 part 的 preparation；衣服按 --name 读取上游简化角色。');
  }
  const task = taskDirectory(input.reference.runName, resolveRunsDirectory(input.reference.dir));
  await requireCurrentLayout(task);
  const directory = section.getPreparationDirectory(input.reference.runName, input.reference.dir);
  const environment = agentOptions.environment ?? loadWorkflowEnvironment(agentOptions.env);
  const layerDirectory = dirname(directory);
  const preparation = input.selection ? await section.preparationRoute(input.reference) : undefined;
  const range = preparation && resolveStepRange([
    ...preparation.map(step => stepName(step.number, step.note)),
    ...Object.values(partSteps).filter(step => stepNumber(step)! >= firstLayering),
  ], input.selection);
  const savedReferences = input.groups !== null || (range?.from ?? 0) >= firstLayering
    ? await section.loadPreparedReferences(input.reference.runName, input.reference.dir, input.reference.standard) : undefined;
  toolCatalog(section.profile.toolsDirectory);
  const normalization = { ...agentOptions.imageNormalization, runsRoot: input.reference.dir ?? agentOptions.imageNormalization?.runsRoot, progress: agentOptions.progress, env: agentOptions.imageNormalization?.env ?? environment.env };
  if (!adapters.agents) {
    const steps = await pendingPartAgentSteps(section, input.reference, range, savedReferences ? [] : preparation);
    await preflightAgentSteps(environment, steps, normalization);
  }
  const agents = adapters.agents ?? new AgentDispatcher({
    ...agentOptions, environment, imageNormalization: normalization, cwd: dirname(directory), logDirectory: agentOptions.logDirectory ?? join(dirname(directory), 'agents'),
  });
  const references = savedReferences ?? await section.prepare(input.reference, agents, agentOptions.progress, normalization, range, agentOptions.signal);
  if ((range?.to ?? Infinity) < firstLayering) return { references };
  adapters.prepared?.();
  const layerInput = {
    profile: section.profile, directory: layerDirectory, references, groups: input.groups, mergeSvg: adapters.mergeSvg,
    agentConcurrency: agentOptions.runtime?.concurrency ?? agentOptions.agentConcurrency,
    maxDepth: input.maxDepth, range, maxRecursiveCounts: input.selection?.maxRecursiveCounts, progress: agentOptions.progress, signal: agentOptions.signal,
  };
  const layering = await runSvgLayering(layerInput, agents, environment, normalization);
  return { references, layering };
}

export function formatLayeringSummary(groups: GroupNode[]): string[] {
  const labels = { outline: '轮廓与补形', children: '子组分析' };
  return walkGroups(groups).map(({ group }) => {
    const stage = groupStages.find(stage => group.steps[stage].status !== 'completed');
    if (!stage) return `[${group.id}] 本组流程已完成（${nodeKind(group)}）`;
    return `[${group.id}] ${labels[stage]}等待执行`;
  });
}
