import { access } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { toolDefinition } from '../../harness/tool-config.ts';
import { artifactPath, matchesHash, readJson, readOptional } from '../../part/artifact-facts.ts';
import { normalizeGroups, walkGroups, writeAtomic } from '../../part/groups.ts';
import { groupStep } from '../../part/part-steps.ts';
import { usesSvgLayers } from '../../part/svg-layer-route.ts';
import { renderSvgAlpha, renderSvgCropAlpha, type Canvas } from '../../part/svg-tools.ts';
import type { PartLayeringInput } from '../../raster/input.ts';
import { imagePath } from '../../task-paths.ts';
import { readStep } from '../../step-chain.ts';

const referenceEdge = 1024;
const targetOccupancy = 0.85;
const maskThreshold = 128;
const seamInteriorMargin = 2;
const maxSeamExpand = 3;
const visibleColor = [255, 0, 0];
const completionColor = [255, 255, 0];
const outsideColor = Buffer.from([0, 255, 0]);
const neutralGray = 128;

function partCrop(mask: Buffer, { width, height }: Canvas, id: string, threshold = 1) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < threshold) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  if (right < left && threshold > 1) return partCrop(mask, { width, height }, id, 1);
  if (right < left) throw new Error(`${id} 的补全轮廓为空`);
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function boxMorph(mask: Uint8Array, width: number, height: number, radius: number, dilate: boolean): Uint8Array {
  if (radius <= 0) return mask;
  const target = dilate ? 1 : 0;
  const horizontal = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let count = 0;
    for (let x = 0; x <= Math.min(radius, width - 1); x++) if (mask[row + x] === target) count++;
    for (let x = 0; x < width; x++) {
      horizontal[row + x] = dilate
        ? (count > 0 ? 1 : 0)
        : (x >= radius && x < width - radius && count === 0 ? 1 : 0);
      const add = x + radius + 1, drop = x - radius;
      if (add < width && mask[row + add] === target) count++;
      if (drop >= 0 && mask[row + drop] === target) count--;
    }
  }
  const output = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let y = 0; y <= Math.min(radius, height - 1); y++) if (horizontal[y * width + x] === target) count++;
    for (let y = 0; y < height; y++) {
      output[y * width + x] = dilate
        ? (count > 0 ? 1 : 0)
        : (y >= radius && y < height - radius && count === 0 ? 1 : 0);
      const add = y + radius + 1, drop = y - radius;
      if (add < height && horizontal[add * width + x] === target) count++;
      if (drop >= 0 && horizontal[drop * width + x] === target) count--;
    }
  }
  return output;
}

function scaleToLongEdge({ width, height }: Canvas, longEdge: number): Canvas {
  const scale = longEdge / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function visibleOutline(directory: string, id: string) {
  const reduced = artifactPath(directory, id, 'reduction');
  try { await access(reduced); return reduced; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return artifactPath(directory, id, 'outline');
}

export function createPartReferenceTool(input: PartLayeringInput, sourceImage: string): FunctionTool {
  return {
    ...toolDefinition('prepare_part_reference'),
    async execute(value, signal) {
      signal.throwIfAborted();
      const args = value as { part_id?: unknown; output_dir?: unknown };
      if (!args || typeof args !== 'object' || Array.isArray(args) || typeof args.part_id !== 'string'
          || Object.keys(args).some(key => !['part_id', 'output_dir'].includes(key))
          || typeof args.output_dir !== 'string') {
        throw new Error('请提供完整部件 ID part_id 和绝对目录 output_dir');
      }
      const id = args.part_id;
      const output = imagePath(args.output_dir, 'output_dir');
      const groups = normalizeGroups((await readJson(join(input.directory, 'groups.json')))?.groups);
      const part = walkGroups(groups).find(({ group }) => group.id === id)?.group;
      if (!part || part.groups.length) throw new Error(`未知的终止部件：${id}`);

      const source = sharp(sourceImage);
      const { autoOrient: canvas } = await source.metadata();
      const completed = join(input.parts, `${id}.svg`);
      const svgLayers = usesSvgLayers(input.directory);
      if (svgLayers) {
        const { directory } = groupStep(input.directory, id, 'outline');
        if ((await readStep(directory)).status === 'completed') {
          const record = await readJson(join(directory, 'geometry.json'));
          const reuse = record?.reuseImage;
          if (record?.groupId === id && reuse && [reuse.x, reuse.y, reuse.width, reuse.height, reuse.scale].every(Number.isFinite) &&
              reuse.width > 0 && reuse.height > 0 && reuse.scale > 0) {
            const reuseImagePath = join(directory, 'workspace', 'extracted.png');
            const [svg, png] = await Promise.all([readOptional(completed), readOptional(reuseImagePath)]);
            if (svg && png && matchesHash(svg, record.sha256) && matchesHash(png, reuse.sha256)) {
              return textResult({ part_id: id, reuseImagePath, canvas: [canvas.width, canvas.height],
                reusePlacement: [reuse.x, reuse.y, reuse.width * reuse.scale, reuse.height * reuse.scale] });
            }
          }
        }
      }
      const crop = partCrop(await renderSvgAlpha(completed, canvas), canvas, id);
      const sample = scaleToLongEdge(crop, referenceEdge * targetOccupancy);
      const { width, height } = sample;
      const outline = part.hiddenInReference ? undefined
        : svgLayers ? artifactPath(input.directory, id, 'outline') : await visibleOutline(input.directory, id);
      const [full, visible, pixels] = await Promise.all([
        renderSvgCropAlpha(completed, canvas, crop, sample),
        outline && renderSvgCropAlpha(outline, canvas, crop, sample),
        outline && source.autoOrient().extract(crop).toColourspace('srgb').ensureAlpha()
          .resize(width, height, { fit: 'fill', kernel: 'lanczos2' }).raw().toBuffer(),
      ]);
      signal.throwIfAborted();

      // Use the enlarged SVG bounds with the same alpha threshold used for masking,
      // avoiding 1px antialiased outer halos turning into fake completion fringes.
      const hasCore = full.some(value => value >= maskThreshold);
      const fullThreshold = hasCore ? maskThreshold : 1;
      const bounds = partCrop(full, sample, id, fullThreshold);
      const scaleX = crop.width / width, scaleY = crop.height / height;
      const onSource = { left: crop.left + bounds.left * scaleX, top: crop.top + bounds.top * scaleY,
        width: bounds.width * scaleX, height: bounds.height * scaleY };
      const referenceCanvas = scaleToLongEdge(onSource, referenceEdge);
      const placement = scaleToLongEdge(onSource, referenceEdge * targetOccupancy);
      const left = Math.floor((referenceCanvas.width - placement.width) / 2);
      const top = Math.floor((referenceCanvas.height - placement.height) / 2);

      const isFull = new Uint8Array(full.length);
      const isCompletion = new Uint8Array(full.length);
      for (let pos = 0; pos < full.length; pos++) {
        if (full[pos] < fullThreshold) continue;
        isFull[pos] = 1;
        const alpha = pixels && visible && visible[pos] >= maskThreshold ? pixels[pos * 4 + 3] : 0;
        if (alpha === 0) isCompletion[pos] = 1;
      }
      // Trim the occluder's dark outline/fringe along interior red-yellow seams without touching the part's own outer edge.
      const seamExpand = Math.min(maxSeamExpand, Math.floor(Math.min(bounds.width, bounds.height) / 16));
      if (seamExpand > 0 && pixels) {
        const interiorFull = boxMorph(isFull, width, height, seamInteriorMargin, false);
        const seeds = new Uint8Array(full.length);
        let hasSeeds = false;
        for (let pos = 0; pos < full.length; pos++) {
          if (isCompletion[pos] && interiorFull[pos]) { seeds[pos] = 1; hasSeeds = true; }
        }
        if (hasSeeds) {
          const expanded = boxMorph(seeds, width, height, seamExpand, true);
          for (let pos = 0; pos < full.length; pos++) {
            if (interiorFull[pos] && expanded[pos]) isCompletion[pos] = 1;
          }
        }
      }

      const shape = Buffer.alloc(width * height * 3, outsideColor);
      const reference = Buffer.alloc(width * height * 4);
      for (let pos = 0; pos < full.length; pos++) {
        if (!isFull[pos]) continue;
        const target = pos * 3;
        const pixel = pos * 4;
        if (isCompletion[pos] || !pixels) {
          shape.set(completionColor, target);
          reference[pixel] = neutralGray;
          reference[pixel + 1] = neutralGray;
          reference[pixel + 2] = neutralGray;
          reference[pixel + 3] = 255;
        } else {
          shape.set(visibleColor, target);
          reference[pixel] = pixels[pixel];
          reference[pixel + 1] = pixels[pixel + 1];
          reference[pixel + 2] = pixels[pixel + 2];
          reference[pixel + 3] = pixels[pixel + 3];
        }
      }

      const border = { left, top, right: referenceCanvas.width - left - placement.width,
        bottom: referenceCanvas.height - top - placement.height };
      const frame = (pixels: Buffer, channels: 3 | 4, background: string) => {
        let pipeline = sharp(pixels, { raw: { width, height, channels } }).extract(bounds);
        if (bounds.width !== placement.width || bounds.height !== placement.height) {
          pipeline = pipeline.resize(placement.width, placement.height, { fit: 'fill', kernel: 'nearest' });
        }
        return pipeline.extend({ ...border, background }).png().toBuffer();
      };
      const [referencePng, controlPng] = await Promise.all([
        frame(reference, 4, '#00000000'), frame(shape, 3, '#00ff00'),
      ]);
      signal.throwIfAborted();
      const referencePath = join(output, 'reference.png'), controlPath = join(output, 'control.png');
      await Promise.all([writeAtomic(referencePath, referencePng), writeAtomic(controlPath, controlPng)]);
      return textResult({ part_id: id, referencePath, controlPath,
        canvas: [referenceCanvas.width, referenceCanvas.height],
        crop: [onSource.left, onSource.top, onSource.width, onSource.height],
        placement: [left, top, placement.width, placement.height] });
    },
  };
}
