import { join } from 'node:path';
import { preparePreviewBrowser } from '../shared/chromium.ts';
import { ensureFFmpeg } from '../shared/ffmpeg.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { knowledgeSteps } from '../shared/knowledge-steps.ts';
import { isModelSection, modelSections } from '../shared/model-sections.ts';
import { recordedReferenceBranch } from '../shared/part/preparation-steps.ts';
import type { PreparationProgress, ReportPreparation } from '../shared/preparation-progress.ts';
import { ensurePython } from '../shared/python.ts';
import type { SectionSize } from '../shared/section-size.ts';
import { readStep } from '../shared/step-chain.ts';
import { clothingPreparationStep, partSteps, standardReferenceSteps, stepNumber } from '../shared/step-paths.js';
import { includesStep, resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { ensureModel, modelDirectory } from '../shared/upscale-model.ts';
import { ensureUpscayl } from '../shared/upscayl.ts';
import type { SectionId } from '../shared/workflow-graph.ts';
import { prepareHistory } from './task-history.ts';

type Scope = { id: SectionId; step?: string; selection?: StepSelection; retry?: boolean };
type Options = { signal: AbortSignal; report: ReportPreparation; preparing?: () => void };
export type RuntimeServices = {
  prepareHistory?: typeof prepareHistory;
  preparePython?: typeof ensurePython;
  prepareUpscale?: typeof ensureUpscayl;
  prepareFFmpeg?: typeof ensureFFmpeg;
  prepareChromium?: typeof preparePreviewBrowser;
};

const standardBranches = new Set<string>(standardReferenceSteps);
const referenceSteps = new Set<string>([partSteps.subject, ...standardBranches, partSteps.simplified, partSteps.base]);

export async function runtimeRequirements(directory: string, scopes: Scope[], size: SectionSize) {
  const needs = { chromium: false, ffmpeg: false, upscale: false };
  for (const { id, step, selection, retry } of scopes) {
    const selected = step?.split('/')[0];
    const range = isModelSection(id) ? resolveStepRange(modelSections[id].steps, selection) : {
      from: stepNumber(selection?.fromStep ?? '') ?? 1,
      to: stepNumber(selection?.toStep ?? selection?.fromStep ?? '') ?? Infinity,
    };
    for (const { section, step: name } of knowledgeSteps) {
      if (section !== id || !(selected ? selected === name : includesStep(range, name))) continue;
      const knowledge = stepKnowledge(id, name);
      const tools = new Set([...knowledge.toolNames('main'), ...knowledge.toolNames('review')]);
      // Reference normalization runs outside the agent, including when reusing its input.
      const reference = id === 'part-layering'
        ? referenceSteps.has(name)
        : id === 'clothing-part-layering' && name === clothingPreparationStep;
      const browser = !needs.chromium && (tools.has('view_rig') || tools.has('fit_form'));
      const video = !needs.ffmpeg && (tools.has('view_rig') || tools.has('video_view') || tools.has('extract_video_frame'));
      const enlarge = !needs.upscale && size !== '1K' && (reference || tools.has('upscale_image'));
      if (!browser && !video && !enlarge) continue;

      // The three standard reference branches share one step number and one delivery.
      const status = id === 'part-layering' && standardBranches.has(name)
        ? (await recordedReferenceBranch(join(directory, id)))?.status
        : (await readStep(join(directory, id, name))).status;
      if (status === 'completed' && !retry) continue;
      needs.chromium ||= browser;
      needs.ffmpeg ||= video;
      needs.upscale ||= enlarge;
    }
  }
  return needs;
}

const defaults: RuntimeServices = {
  prepareHistory, preparePython: ensurePython, prepareFFmpeg: ensureFFmpeg, prepareChromium: preparePreviewBrowser,
  async prepareUpscale(options) {
    const executable = await ensureUpscayl(options);
    await ensureModel(modelDirectory(executable), {
      signal: options?.signal,
      progress(message) {
        options?.preparing?.();
        options?.report?.({ tool: 'upscayl', state: 'running', message });
      },
    });
    return executable;
  },
};

// Both entry points finish this phase before dispatching the first step.
export async function prepareRuntime(directory: string, scopes: Scope[], size: SectionSize, options: Options,
  services: RuntimeServices = defaults) {
  if (!scopes.length) return;
  const needs = await runtimeRequirements(directory, scopes, size);
  async function prepare<T>(tool: PreparationProgress['tool'], label: string, operation: (input: Options) => Promise<T>) {
    options.signal.throwIfAborted();
    options.report({ tool, state: 'running', message: '检查 ' + label });
    try {
      const result = await operation({ ...options, report(event) {
        if (event.state === 'running') options.report(event);
      } });
      options.report({ tool, state: 'completed', message: label + ' 已准备' });
      return result;
    } catch (error) {
      options.report({ tool, state: 'failed', message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }
  const historyService = services.prepareHistory;
  const history = historyService && await prepare('git', 'Git', input => historyService(directory, input));
  if (services.preparePython) await prepare('python', 'Python 3.12', services.preparePython);
  if (needs.upscale && services.prepareUpscale) await prepare('upscayl', 'Upscayl', services.prepareUpscale);
  if (needs.ffmpeg && services.prepareFFmpeg) await prepare('ffmpeg', 'FFmpeg', services.prepareFFmpeg);
  if (needs.chromium && services.prepareChromium) await prepare('chromium', 'Chromium', services.prepareChromium);
  return history;
}
