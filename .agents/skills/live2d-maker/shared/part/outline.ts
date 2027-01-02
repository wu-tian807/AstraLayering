import sharp from 'sharp';
import { parentGroupId } from '../step-paths.js';
import { alphaThreshold, regionAlpha, svgRegions, validateSvgDocument, type Canvas } from '../tools/svg-render.ts';
import { artifactPath, readOptional } from './artifact-facts.ts';
import type { GroupSeed } from './layering-types.ts';

// Only properties of the delivered SVG and optional PNG belong here. Proof of
// which extraction was traced and how it was registered stays with that operation.
export async function validateOutline(directory: string, group: GroupSeed, canvas: Canvas, file: string, png?: Buffer) {
  const parent = parentGroupId(group.id);
  const document = await validateSvgDocument(file, group.id, canvas,
    parent && !group.outOfParent ? artifactPath(directory, parent, 'completion') : undefined);
  const regions = svgRegions(document);
  if (group.hiddenInReference && regions.preserve.length) throw Error('完全遮挡部件应全部标为待补全。');
  if (png) {
    const { format, hasAlpha } = await sharp(png).metadata();
    if (format !== 'png' || !hasAlpha) throw Error('正式部件 PNG 须有透明通道。');
    if (group.hiddenInReference || regions.regenerate.length &&
        (await regionAlpha(document, regions, 'regenerate', canvas)).some(v => v >= alphaThreshold)) {
      throw Error('正式轮廓和原提取图的形体不同（含待补全区域），请提交修过的 SVG。');
    }
  }
  return document.bytes;
}

export async function readOutline(directory: string, group: GroupSeed, canvas: Canvas) {
  const path = artifactPath(directory, group.id, 'completion');
  const png = await readOptional(artifactPath(directory, group.id, 'image'));
  try {
    await validateOutline(directory, group, canvas, path, png);
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && (error as NodeJS.ErrnoException).path === path) return;
    throw error;
  }
}

export async function requireOutlines(directory: string, groups: readonly GroupSeed[], canvas: Canvas) {
  for (const group of groups) {
    if (!await readOutline(directory, group, canvas)) throw Error('缺少分层轮廓：' + group.id);
  }
}
