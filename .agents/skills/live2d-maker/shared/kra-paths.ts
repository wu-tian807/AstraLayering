import type { Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { toTaskPath } from './task-paths.ts';

// Single source of truth for canonical step KRA filenames and task-relative paths.
export const kraFileNames = {
  characterDepth: 'character-depth.kra',
  characterSoftEdges: 'character-soft-edges.kra',
  characterDressupBase: 'character-dressup-base.kra',
  clothingDepth: 'clothing-depth.kra',
  clothingSoftEdges: 'clothing-soft-edges.kra',
  characterAssembled: 'character-assembled.kra',
  characterShadowed: 'character-shadowed.kra',
  characterNineAxis: 'character-nine-axis.kra',
} as const;

export const kraTaskPaths = {
  characterDepth: `raster-layering/step01/${kraFileNames.characterDepth}`,
  characterSoftEdges: `raster-layering/step02/${kraFileNames.characterSoftEdges}`,
  characterDressupBase: `raster-layering/step03/${kraFileNames.characterDressupBase}`,
  clothingDepth: `clothing-raster-layering/step01/${kraFileNames.clothingDepth}`,
  clothingSoftEdges: `clothing-raster-layering/step02/${kraFileNames.clothingSoftEdges}`,
  characterAssembled: `character-assembly/step01/${kraFileNames.characterAssembled}`,
  characterShadowed: `shadow/step01_mask/${kraFileNames.characterShadowed}`,
  nineAxisPreparation: `nine-axis/step01_preparation/${kraFileNames.characterNineAxis}`,
  nineAxisJawLine: `nine-axis/step07_jaw-line/${kraFileNames.characterNineAxis}`,
  nineAxisHair: `nine-axis/step08_hair/${kraFileNames.characterNineAxis}`,
  nineAxisAccessories: `nine-axis/step09_head-accessories/${kraFileNames.characterNineAxis}`,
} as const;

export function companionPngPath(kraPath: string): string {
  return kraPath.replace(/\.kra$/i, '.png');
}

/**
 * Rejects symlinked or non-regular KRA files (preserving ENOENT for missing files),
 * and optionally verifies the resolved file stays inside taskRoot.
 */
export async function assertRegularKraFile(filePath: string, taskRoot?: string): Promise<Stats> {
  const info = await lstat(filePath);
  if (info.isSymbolicLink()) {
    throw new Error(`KRA 路径不能为符号链接：${filePath}`);
  }
  if (!info.isFile()) {
    throw new Error(`KRA 路径必须为普通文件：${filePath}`);
  }
  if (taskRoot !== undefined) {
    const [realRoot, realFile] = await Promise.all([realpath(taskRoot), realpath(filePath)]);
    if (isAbsolute(toTaskPath(realRoot, realFile))) {
      throw new Error(`KRA 路径必须位于任务目录内：${filePath}`);
    }
  }
  return info;
}
