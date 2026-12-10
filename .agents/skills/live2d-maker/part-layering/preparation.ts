import { normalizeGeneratedReference, type ReferenceProcessingOptions } from '../shared/part/reference-normalization.ts';
import { sectionDirectory, resolveInput, taskDirectory } from '../shared/paths.ts';
import { mkdir, rename, rm } from 'node:fs/promises';
import { copyAsPng, pngBytes } from '../shared/png.ts';
import sharp from 'sharp';
import { dirname, join, resolve } from 'node:path';
import { clearPreparedParts, readPreparationOptions, standardChoiceRequired } from '../shared/part/preparation-cache.ts';
import { requireStepInputs, runSection, stepName } from '../shared/step-section.ts';
import { readStep } from '../shared/step-chain.ts';
import type { PreparationInput, PreparationReferences } from '../shared/part/preparation-types.ts';
import { exists, findImage, preparationSteps, produce, publishStandardCanvas, reuseReference,
  sectionOf, stageNumber, stageStep, stepStage, writeJson, type PreparationStage, type PreparationStep } from './preparation-state.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { taskRootOf } from '../shared/task-paths.ts';
import type { StepRange } from '../shared/step-range.ts';
import type { DressupDecision } from '../shared/part/dressup.ts';
import { prepareSubject, subjectReference } from './subject.ts';

export type { PreparationInput, PreparationReferences };
export type ProcessGenerated = (image: string) => Promise<void>;
// A reference step either generated its image or copied its input.
export type ReferenceChoice = { generated: boolean; reason: string };
export type PreparationSteps = {
  selectSubject?(original: string, directory: string, options?: ReferenceProcessingOptions): Promise<void>;
  generateStandardReference(mode: 'standard' | 'cutout', inputImage: string, outputImage: string, prompt: string, outputDirectory: string): Promise<void>;
  simplify(inputImage: string, outputImage: string, prompt: string, processGenerated?: ProcessGenerated): Promise<void>;
  // Returns whether a dress-up base body was drawn (false: the reference was copied).
  baseSubject(inputImage: string, outputImage: string, prompt: string, processGenerated?: ProcessGenerated): Promise<ReferenceChoice | void>;
};

// {input} names the original upload. Preparation artifacts use task URIs.
const readPrompt = (step: string, refs: PreparationReferences): string => stepKnowledge('part-layering', step)
  .render('main', { ...(refs.originalImage ? { input: resolve(refs.originalImage) } : {}) },
    { taskRoot: taskRootOf(dirname(refs.directory)) });
export function getPreparationDirectory(runName: string, root?: string): string {
  return join(sectionDirectory(runName, 'part-layering', root), 'references');
}
const inputDirectory = (runName: string, root?: string) => join(taskDirectory(runName, root), 'input');
async function references(runName: string, root?: string): Promise<PreparationReferences> {
  const directory = getPreparationDirectory(runName, root);
  const standard = join(directory, 'standard.png');
  return { directory, originalImage: await findImage(inputDirectory(runName, root), 'original'),
    ...(await exists(standard) ? { standardImage: standard } : {}),
    simplifiedSubject: join(directory, 'simplified-subject.png'),
    baseSubject: join(directory, 'base-subject.png') };
}
const outputs = (steps: readonly PreparationStep[]) =>
  new Map(steps.flatMap(step => step.output ? [[stepName(step.number, step.note), step.output] as const] : []));

function modeError(directory: string, saved: boolean): Error {
  return new Error(`preparation 已按 --${saved ? '' : 'no-'}standard 制作（${join(sectionOf(directory), stageStep('options'))}），不能直接切换；请使用新的 --name。已有文件已保留。`);
}

// Explicit groups only read prepared inputs; no conversion, model call, copying or cache reset.
export async function loadPreparedReferences(runName: string, root?: string, standard?: boolean): Promise<PreparationReferences> {
  const refs = await references(runName, root), directory = refs.directory;
  const saved = await readPreparationOptions(directory);
  if (standard !== undefined && saved !== undefined && standard !== saved) throw modeError(directory, saved);
  const ready = join(sectionOf(directory), stageStep('ready'));
  if ((await readStep(ready)).status !== 'completed') {
    throw new Error(`人物参考尚未完成，请先运行 ${stageStep('ready')}（${ready}）。`);
  }
  await requireStepInputs('part-layering 分组制作', directory, ['standard.png', refs.simplifiedSubject, refs.baseSubject]);
  return refs;
}

export async function preparationRoute(input: PreparationInput): Promise<PreparationStep[]> {
  const refs = await references(input.runName, input.dir);
  const source = input.image === undefined ? undefined : resolveInput(input.runName, input.image, input.dir);
  return preparationSteps(refs, inputDirectory(input.runName, input.dir), source);
}

// Each preparation step runs by its own marker (shared/step-chain.ts).
export async function prepareReferences(input: PreparationInput, steps: PreparationSteps,
  progress?: (message: string) => void, options: ReferenceProcessingOptions = {}, range?: StepRange, signal?: AbortSignal): Promise<PreparationReferences> {
  const normalization = { ...options, size: input.size ?? options.size, signal: signal ?? options.signal,
    runsRoot: input.dir ?? options.runsRoot, progress: progress ?? options.progress };
  const directory = getPreparationDirectory(input.runName, input.dir), inputs = inputDirectory(input.runName, input.dir);
  const source = input.image === undefined ? undefined : resolveInput(input.runName, input.image, input.dir);
  if (source) {
    if (!await exists(source)) throw new Error(`Input image is missing: ${source}`);
    const original = await findImage(inputs, 'original');
    if (original && !(await pngBytes(source)).equals(await pngBytes(original))) {
      throw new Error(`任务已有不同的原图：${original}。制作另一张图请使用新的 --name。`);
    }
  }
  const standard = input.standard ?? await readPreparationOptions(directory);
  if (standard === undefined) throw new Error(standardChoiceRequired);
  const initial = await references(input.runName, input.dir);
  const defined = await preparationSteps(initial, inputs, source), paths = outputs(defined);
  const branchNumber = stageNumber('standard');
  const needsOriginal = () => new Error('首次启动或原图缺失时，需要 --image <角色图片路径>');
  await runSection({ directory: sectionOf(directory), steps: defined, progress, range, signal,
    async prepare() { await mkdir(directory, { recursive: true }); },
    async check() {
      const saved = await readPreparationOptions(directory);
      if (saved !== undefined && saved !== standard) throw modeError(directory, saved);
    },
    async step(step, status) {
      const stage = stepStage(step.id);
      if (status === 'completed') { reuse(stage); return; }
      const refs = await references(input.runName, input.dir);
      return () => run(stage, paths.get(step.id)!, refs);
    },
  });
  return references(input.runName, input.dir);

  function reuse(id: PreparationStage) {
    if (stageNumber(id) === branchNumber) progress?.('标准参考：沿用已有 standard.png');
    if (id === 'simplified') progress?.('简化图片：沿用已有参考');
    if (id === 'base') progress?.('素体换装：沿用已有参考');
  }
  async function prepared(stage: 'simplified' | 'base', target: string,
    generate: (output: string, processGenerated: ProcessGenerated) => Promise<ReferenceChoice | void>) {
    const standard = join(directory, 'standard.png');
    await requireStepInputs(stageStep(stage), directory, ['standard.png']);
    const records = join(sectionOf(directory), stageStep(stage));
    const pending = join(records, `${stage}-input.png`);
    if (await exists(target)) {
      const canvas = (await sharp(standard).metadata()).autoOrient;
      const published = await sharp(target).metadata().catch(() => undefined);
      if (published?.format === 'png' && published.width === canvas.width && published.height === canvas.height) {
        await rm(pending, { force: true });
        return;
      }
    }
    await produce(target, async temporary => {
      if (!await exists(pending)) {
        let generated: string | undefined;
        const choice = await generate(temporary, async image => { generated = image; });
        if (stage === 'base' && choice) await writeJson(join(records, 'decision.json'),
          { version: 1, dressed: choice.generated, reason: choice.reason, ...(choice.generated ? {} : { source: 'agent' }) } satisfies DressupDecision);
        if (!generated) return;
        if (generated === temporary) await rename(temporary, pending);
        else await produce(pending, path => copyAsPng(generated!, path));
      }
      await normalizeGeneratedReference(pending, standard, temporary, records, stage, normalization);
      normalization.signal?.throwIfAborted();
      if (stage === 'base') await clearPreparedParts(sectionOf(directory));
    });
    await rm(pending, { force: true });
  }
  async function run(id: PreparationStage, output: string, refs: PreparationReferences) {
    switch (id) {
      case 'original':
        await mkdir(inputs, { recursive: true });
        if (!await exists(output)) {
          if (!source) throw needsOriginal();
          await produce(output, temporary => copyAsPng(source, temporary));
        }
        return;
      case 'options':
        if (!await exists(output)) await writeJson(output, { standard });
        return;
      case 'subject': {
        if (!refs.originalImage) throw needsOriginal();
        await (steps.selectSubject ?? prepareSubject)(refs.originalImage, sectionOf(directory), normalization);
        return;
      }
      case 'standard':
      case 'cutout':
      case 'passthrough': {
        const pending = join(sectionOf(directory), stageStep(id), 'standard-input.png');
        if (await publishStandardCanvas(output, output, normalization) || await publishStandardCanvas(pending, output, normalization)) {
          await rm(pending, { force: true });
          reuse(id);
          return;
        }
        if (!refs.originalImage) throw needsOriginal();
        const reference = await subjectReference(sectionOf(directory), refs.originalImage, normalization);
        const mode = standard && id === 'standard' ? 'standard' : 'cutout';
        const reused = mode === 'cutout' && await reuseReference(reference, pending, true);
        if (!reused) {
          await steps.generateStandardReference(mode, reference, pending, readPrompt(stageStep(mode), refs), stageStep(id));
        }
        if (!await publishStandardCanvas(pending, output, normalization)) throw new Error('标准参考须交付 PNG。');
        await rm(pending, { force: true });
        return;
      }
      case 'simplified':
        return prepared('simplified', output, async (temporary, processGenerated) =>
          steps.simplify(refs.standardImage!, temporary, readPrompt('step05_simplified', refs), processGenerated));
      case 'base': {
        await requireStepInputs(stageStep(id), directory, [refs.simplifiedSubject]);
        return prepared('base', output, (temporary, processGenerated) =>
          steps.baseSubject(refs.simplifiedSubject, temporary, readPrompt('step06_base', refs), processGenerated));
      }
      case 'ready':
    }
  }
}
