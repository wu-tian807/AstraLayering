import type { Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

// Single source of truth for canonical step KRA filenames and task-relative paths.
export const kraFileNames = {
  characterDepth: 'base-character.kra',
  characterSoftEdges: 'base-character.kra',
  characterDressupBase: 'base-character.kra',
  clothingDepth: 'clothing.kra',
  clothingSoftEdges: 'clothing.kra',
  characterAssembled: 'character.kra',
  characterShadowed: 'character.kra',
  characterNineAxis: 'character.kra',
} as const;

export const kraTaskPaths = kraFileNames;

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
    const { toTaskPath } = await import('./task-paths.ts');
    const [realRoot, realFile] = await Promise.all([realpath(taskRoot), realpath(filePath)]);
    if (isAbsolute(toTaskPath(realRoot, realFile))) {
      throw new Error(`KRA 路径必须位于任务目录内：${filePath}`);
    }
  }
  return info;
}
