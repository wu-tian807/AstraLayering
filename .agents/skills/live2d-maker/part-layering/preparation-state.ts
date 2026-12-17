import { lstat, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readStep } from '../shared/step-chain.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import { join } from 'node:path';
import sharp, { type Metadata } from 'sharp';
import { type SectionStep } from '../shared/step-section.ts';
import { copyAsPng } from '../shared/png.ts';
import type { ReferenceProcessingOptions } from '../shared/part/reference-normalization.ts';
import { sectionSizePixels } from '../shared/section-size.ts';
import { upscaleReferenceImage } from '../shared/upscale-image.ts';
import type { PreparationReferences } from '../shared/part/preparation-types.ts';
import { recordedReferenceBranch, stageNote, stageNumber, stageStep, stepStage, type PreparationStage } from '../shared/part/preparation-steps.ts';
export { preparationStages, stageNumber, stageStep, stepStage, type PreparationStage } from '../shared/part/preparation-steps.ts';

export async function present(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
export async function exists(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
export async function findImage(directory: string, name: string): Promise<string | undefined> {
  let names: string[];
  try { names = await readdir(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const matches: string[] = [];
  for (const file of names) {
    if (file.startsWith(`${name}.`) && !file.endsWith('.tmp') && await exists(join(directory, file))) matches.push(join(directory, file));
  }
  if (matches.length > 1) throw new Error(`Multiple ${name} images found in ${directory}`);
  return matches[0];
}

// Writes go to a temporary file first, so an interrupted step never leaves a partial output.
export async function produce(output: string, generate: (temporary: string) => Promise<void>): Promise<void> {
  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    await generate(temporary);
    if (!await exists(temporary)) throw new Error(`Preparation output was not produced: ${output}`);
    await rename(temporary, output);
  } finally { await rm(temporary, { force: true }); }
}
export const writeJson = (output: string, value: unknown) => produce(output, temporary =>
  writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8'));

export const sectionOf = (root: string) => join(root, 'part-layering');

export async function hasTransparentBackground(path: string): Promise<boolean> {
  const metadata = await sharp(path).metadata();
  if (metadata.format !== 'png' || !metadata.hasAlpha) return false;
  const { data, info: { width, height } } = await sharp(path).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  const bottom = (height - 1) * width;
  for (let x = 0; x < width; x++) {
    if (data[x] > 8 || data[bottom + x] > 8) return false;
  }
  for (let y = 1; y < height - 1; y++) {
    if (data[y * width] > 8 || data[(y + 1) * width - 1] > 8) return false;
  }
  return data.some(alpha => alpha > 8);
}

export async function reuseReference(input: string, output: string, requireTransparent: boolean, signal?: AbortSignal): Promise<boolean> {
  if (requireTransparent && !await hasTransparentBackground(input)) return false;
  signal?.throwIfAborted();
  await produce(output, temporary => copyAsPng(input, temporary));
  signal?.throwIfAborted();
  return true;
}

const canvasGrid = 16;

export async function fitReferenceSize(source: Buffer, metadata: Metadata, options: ReferenceProcessingOptions,
  allowUpscale = true): Promise<{ bytes: Buffer; metadata: Metadata }> {
  if (!options.size) return { bytes: source, metadata };
  const nominal = sectionSizePixels(options.size);
  const upscale = allowUpscale && options.size !== '1K' && Math.max(metadata.width, metadata.height) < nominal;
  const bytes = upscale ? await (options.upscale ?? upscaleReferenceImage)(source, options) : source;
  const info = upscale ? await sharp(bytes).metadata() : metadata;
  const bound = upscale ? nominal : nominal + 1024 - canvasGrid;
  const longestEdge = Math.max(info.width, info.height);
  if (upscale ? longestEdge === bound : longestEdge <= bound) return { bytes, metadata: info };

  // A very small input may still fall below the tier after one Upscayl pass.
  // Finish fitting it here so the next step can reuse it without another pass.
  const resized = sharp(bytes).resize(bound, bound, { fit: 'inside' });
  if (info.depth === 'ushort') resized.toColourspace('rgb16');
  const fitted = await resized.keepIccProfile().png().toBuffer();
  return { bytes: fitted, metadata: await sharp(fitted).metadata() };
}

export async function publishStandardCanvas(input: string, output: string, options: ReferenceProcessingOptions = {}): Promise<boolean> {
  if (!await exists(input)) return false;
  const source = await readFile(input);
  const info = await sharp(source).metadata().catch(() => undefined);
  if (info?.format !== 'png') return false;

  const { bytes, metadata } = await fitReferenceSize(source, info, options, input !== output);

  const right = (canvasGrid - metadata.width % canvasGrid) % canvasGrid;
  const bottom = (canvasGrid - metadata.height % canvasGrid) % canvasGrid;
  if (!right && !bottom && input === output && bytes === source) return true;

  // Extend away from the origin to leave the existing pixel coordinates intact.
  const image = sharp(bytes);
  if (metadata.depth === 'ushort') image.toColourspace('rgb16');
  const delivered = right || bottom
    ? await image.extend({ right, bottom, background: '#00000000' }).keepIccProfile().png().toBuffer()
    : bytes;
  options.signal?.throwIfAborted();
  await produce(output, temporary => writeFile(temporary, delivered));
  return true;
}

export type PreparationStep = SectionStep & { output?: string };
export async function preparationSteps(refs: PreparationReferences, inputDirectory: string, source?: string): Promise<PreparationStep[]> {
  const root = sectionOf(refs.directory);
  const original = refs.originalImage ?? (source || (await readStep(join(root, stageStep('original')))).status !== 'absent'
    ? join(inputDirectory, 'original.png') : undefined);
  const recorded = await recordedReferenceBranch(root);
  const selected = recorded && stepStage(recorded.id);
  const steps: [PreparationStage, string?][] = [];
  if (original) steps.push(['original', original]);
  steps.push(['options', join(refs.directory, 'run.json')]);
  const standard = join(refs.directory, 'standard.png');
  const needsSubject = !!original;
  if (needsSubject) steps.push(['subject', join(refs.directory, 'selection.json')]);
  if (selected || original || refs.standardImage) steps.push([selected ?? 'standard', standard]);
  steps.push(['simplified', refs.simplifiedSubject], ['base', refs.baseSubject], ['ready']);
  const hasStandardStep = steps.some(([stage]) => stageNumber(stage) === 4);
  const dependencies: Partial<Record<PreparationStage, readonly number[]>> = {
    subject: [1, 2], standard: needsSubject ? [3] : original ? [1, 2] : [],
    simplified: hasStandardStep ? [4] : [], base: hasStandardStep ? [4, 5] : [5], ready: hasStandardStep ? [4, 5, 6] : [5, 6],
  };
  const subject = join(refs.directory, 'subject.png');
  const inputs = (stage: PreparationStage) => {
    const from = (path: string, source: PreparationStage) => ({ path, source: 'part-layering/' + stageStep(source) });
    if (stage === 'subject') return [from(original!, 'original')];
    if (stageNumber(stage) === 4 && needsSubject) return [from(subject, 'subject'), from('selection.json', 'subject')];
    if (stage === 'simplified') return [from(standard, 'standard')];
    if (stage === 'base') return [from(standard, 'standard'), from(refs.simplifiedSubject, 'simplified')];
    if (stage === 'ready') return [from(standard, 'standard'), from(refs.simplifiedSubject, 'simplified'), from(refs.baseSubject, 'base')];
    return [];
  };
  return steps.map(([stage, output]) => ({
    inputs: inputs(stage),
    outputs: !output || stage === 'original' || stage === 'options' ? [] :
      [toTaskPath(refs.directory, output), ...(stage === 'subject' ? ['subject.png'] : stage === 'base' ? ['dressup.json'] : [])],
    number: stageNumber(stage), note: stageNote(stage),
    needs: stageNumber(stage) === 4 ? dependencies.standard : dependencies[stage] ?? [],
    ...(output ? { output, requiredFiles: stage === 'subject' ? [output, join(refs.directory, 'subject.png')] : [output] } : {}),
    ...(stage === 'ready' ? { requiredFiles: [standard, refs.simplifiedSubject, refs.baseSubject] } : {}),
  }));
}
