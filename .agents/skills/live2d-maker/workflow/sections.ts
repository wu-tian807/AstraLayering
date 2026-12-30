import { runWorkflow as shadow, help as shadowHelp, normalDepthHelp } from '../shadow/run.ts';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { shadowArtifacts } from '../shared/shadow.ts';
import { sectionSize, type SectionSize } from '../shared/section-size.ts';
import { basename, dirname, join } from 'node:path';
import { toTaskPath } from '../shared/task-paths.ts';
import { runPartSection, formatLayeringSummary, type PartSection } from '../shared/part/run.ts';
import { section as personPart } from '../part-layering/run.ts';
import { section as clothingPart } from '../clothing-part-layering/run.ts';
import { runWorkflow as characterRaster, help as characterRasterHelp } from '../raster-layering/run.ts';
import { runWorkflow as clothingRaster, help as clothingRasterHelp } from '../clothing-raster-layering/run.ts';
import { runWorkflow as assemble, help as assemblyHelp } from '../character-assembly/run.ts';
import { sectionDeliveryAvailable } from './readiness.ts';
import { modelSectionIds, modelSections, type ModelSectionId } from '../shared/model-sections.ts';
import { resolveInput, taskDirectory } from '../shared/paths.ts';
import type { SectionId } from '../shared/workflow-graph.ts';
import { taskOriginal, type TaskOptions, type TaskRun } from './state.ts';
import { readStep } from '../shared/step-chain.ts';
import type { SectionRun } from '../shared/step-section.ts';
import type { StepAction } from './step-actions.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { loadWorkflowEnvironment } from '../shared/harness/environment.ts';
import { defaultAgentConcurrency, shareAgentSlots, type AgentSlots } from '../shared/agents/runtime.ts';
import { defaultKnowledgeDirectory, selectKnowledge } from '../shared/knowledge.ts';

const sectionOptionKeys = ['dir', 'krita', 'knowledge', 'standard', 'jobs', 'size'] as const;
type SectionOptions = Pick<TaskOptions, typeof sectionOptionKeys[number]>;

export function sectionOptionsFrom(source: SectionOptions): SectionOptions {
  return Object.fromEntries(sectionOptionKeys.map(key => [key, source[key]])) as SectionOptions;
}

// Output is relative to the task root.
export type SectionResult = { summary: string; output?: string; completed?: boolean };
type SectionStartup = Pick<SectionRun, 'selection' | 'dryRun' | 'signal' | 'progress'>
  & Pick<TaskOptions, 'name' | 'image'> & SectionOptions
  & { step?: string; standalone?: boolean };
export type SectionInvocation = SectionStartup & { size: SectionSize };
type SectionEvents = { prepared?(): void };
export type SectionDefinition = {
  help?: string | (() => Promise<string>);
  dryRun?: boolean;
  targetedSteps?: boolean;
  checkRecovery?(options: SectionInvocation, action: StepAction): Promise<void>;
  run(options: SectionInvocation, events: SectionEvents): Promise<SectionResult>;
};

export function prepareSectionInvocation(options: SectionStartup, agentSlots?: AgentSlots) {
  const directory = taskDirectory(options.name, options.dir);
  const dir = dirname(directory);
  const knowledge = options.knowledge === undefined ? defaultKnowledgeDirectory : resolveInput(options.name, options.knowledge, dir);
  selectKnowledge(knowledge);
  if (agentSlots) shareAgentSlots(agentSlots);
  return { directory, options: { ...options, dir, knowledge, size: sectionSize(options.size) } };
}

function partSection(section: PartSection, help: string): SectionDefinition {
  const person = section.profile.id === 'part-layering';
  return { help: help + '\n单独传 --from-step step09 只运行当前层的轮廓与补形。已交付的轮廓会复用。' +
    '\n--redraw <部件ID> 在独立目录按现有分组重绘。可重复指定同层部件，结果不写回原任务。' +
    `\n--jobs / -j 设置 agent 并发上限，默认 ${defaultAgentConcurrency}。--agents / -a 是兼容别名。`, async run(options, events) {
    const { name, dir, standalone, progress } = options;
    const directory = taskDirectory(name, dir);
    const image = person && !standalone ? await taskOriginal(directory) : options.image;
    const standard = person || standalone ? options.standard : undefined;
    const result = await runPartSection(section, {
      reference: { runName: name, dir, image, standard, size: options.size }, groups: null, selection: options.selection,
    }, { prepared: events.prepared }, { agentConcurrency: options.jobs, progress, signal: options.signal });
    if (!result.layering) {
      return { summary: '本次参考准备范围已完成，交付目录：' + result.references.directory, completed: false };
    }
    const { layering } = result;
    const groups = formatLayeringSummary(layering.groups);
    if (!standalone && layering.status !== 'completed') {
      throw new Error('管线尚未完成：' + section.profile.id + '\n' + groups.join('\n') + '\n进度目录：' + layering.statePath);
    }
    const complete = layering.status === 'completed';
    const detail = layering.stoppedAt ? '本次执行停在 ' + layering.stoppedAt
      : complete ? 'Layering 已完成：' + layering.output : 'Layering 未完成，正式产物与检查记录已保存';
    const summary = !standalone ? section.profile.id + ' 已完成' : [
      '参考输出：' + result.references.directory, '分组：' + layering.groupsPath, '事实产物目录：' + layering.statePath,
      ...(layering.occlusionPath ? ['遮挡层级表：' + layering.occlusionPath] : []), ...groups, detail,
    ].join('\n');
    return { summary, completed: complete, output: complete && layering.output ? toTaskPath(directory, layering.output) : undefined };
  } };
}

function kritaSection(help: string, run: (options: SectionInvocation) => Promise<string>,
  output: string | ((options: SectionInvocation) => string)): SectionDefinition {
  return { help, dryRun: true, async run(options) {
    const summary = await run(options);
    return options.dryRun || options.selection ? { summary }
      : { summary, output: typeof output === 'string' ? output : output(options) };
  } };
}

function modelDefinition(id: ModelSectionId): SectionDefinition {
  const model = modelSections[id];
  return {
    help: async () => (await model.load()).help, dryRun: true, targetedSteps: true,
    async checkRecovery(options, action) {
      if (model.video && await model.video.selected(options)) {
        const retry = action === 'retry' ? options.step ? 'step' : 'task' : undefined;
        await model.video.check(taskDirectory(options.name, options.dir), loadWorkflowEnvironment(), retry);
      }
      if (options.krita && !model.noKritaSteps?.includes(options.step ?? '')) {
        await checkKrita(resolveInput(options.name, options.krita, options.dir), loadWorkflowEnvironment().env);
      }
    },
    async run(options) {
      const { runWorkflow } = await model.load();
      const summary = await runWorkflow(options);
      if (options.dryRun || options.selection || options.step) return { summary };
      const directory = taskDirectory(options.name, options.dir);
      if (await sectionDeliveryAvailable(directory, id, true)) {
        return { summary, completed: true, output: model.output };
      }
      for (const step of model.intermediateSteps ?? []) {
        if ((await readStep(join(directory, id, step))).status === 'completed') {
          return { summary, output: model.output, completed: false };
        }
      }
      return { summary: id + ' 未完成全部交付。' + summary, completed: false };
    },
  };
}

// Both standalone commands and worker processes use this registry. The
// pipeline order and cross-section prerequisites live in the coordinator.
export const sections = {
  'part-layering': partSection(personPart, '人物参考准备与分件。首次提供 --image，并明确选择 --standard 或 --no-standard。'),
  'clothing-part-layering': partSection(clothingPart, '衣服参考准备与分件。按任务名读取人物参考。'),
  'raster-layering': kritaSection(characterRasterHelp, characterRaster, kraTaskPaths.characterDressupBase),
  'clothing-raster-layering': kritaSection(clothingRasterHelp, clothingRaster, kraTaskPaths.clothingSoftEdges),
  'character-assembly': kritaSection(assemblyHelp, assemble, kraTaskPaths.characterAssembled),
  shadow: kritaSection(shadowHelp, shadow, shadowArtifacts.maskDocument),
  'normal-depth': kritaSection(normalDepthHelp, options => shadow({ ...options, shadowMode: 'normal-depth' }), shadowArtifacts.draftNormal),
  ...Object.fromEntries(modelSectionIds.map(id => [id, modelDefinition(id)])) as Record<ModelSectionId, SectionDefinition>,
} satisfies Record<SectionId, SectionDefinition> & Record<string, SectionDefinition>;

export async function executeSection(id: SectionId, directory: string, run: TaskRun,
  { progress, agentSlots, prepared }: SectionEvents & { progress: (message: string) => void; agentSlots?: AgentSlots }): Promise<SectionResult> {
  const definition: SectionDefinition = sections[id];
  const { options } = prepareSectionInvocation({ ...sectionOptionsFrom(run), name: basename(directory), dir: dirname(directory), progress }, agentSlots);
  return definition.run(options, { prepared });
}
