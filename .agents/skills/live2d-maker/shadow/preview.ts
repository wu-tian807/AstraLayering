import { access } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { normalDepthDirectory, legacyNormalDepthDirectory, type ShadowDraftPreview } from '../shared/shadow.ts';
import { taskDirectory } from '../shared/paths.ts';
import { resolveShadowInput } from './input.ts';
import { cacheFileRevisions, previewFileHash } from './preview-cache.ts';

// Read-only discovery for the unified studio. Never complete or publish a workflow.
export async function inspectDraftPreview(name: string, root: string,
  directory: typeof normalDepthDirectory | typeof legacyNormalDepthDirectory = normalDepthDirectory): Promise<ShadowDraftPreview | undefined> {
  const task = taskDirectory(name, root), output = join(task, directory);
  const input = await resolveShadowInput(name, root);
  const normal = join(output, 'normal.png'), depth = join(output, 'depth.png');
  const measured = await inspectMaps(input.characterColor, normal, depth);
  if (!measured) return;
  let mapsComplete = false;
  try { await access(join(output, '.completed')); mapsComplete = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return {
    version: 1, mode: 'normal-depth', status: mapsComplete ? 'awaiting-publication' : 'draft-awaiting-visual-review',
    reason: mapsComplete ? '贴图已完成验收，正式交付记录待恢复' : '贴图尚未完成视觉复核',
    sourceKraHash: await previewFileHash(input.characterKra),
    ...measured,
    updatedAt: new Date().toISOString(),
  };
}

const inspectMaps = cacheFileRevisions(async (color, normal, depth) => {
  const { info: source, data: alpha } = await sharp(color).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let maxError = 0, visible = 0;
  for (const path of [normal, depth]) {
    const map = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (map.info.width !== source.width || map.info.height !== source.height) return;
    for (let i = 0; i < map.data.length; i += 4) {
      if (!alpha[i + 3]) continue;
      if (path === depth) {
        if (map.data[i] !== map.data[i + 1] || map.data[i + 1] !== map.data[i + 2]) return;
      } else {
        const length = Math.hypot(map.data[i] / 127.5 - 1, map.data[i + 1] / 127.5 - 1, map.data[i + 2] / 127.5 - 1);
        maxError = Math.max(maxError, Math.abs(length - 1)); visible++;
      }
    }
  }
  if (!visible || maxError > 0.02) return;
  return {
    width: source.width, height: source.height, normalLengthMaxError: maxError,
    sourceColorHash: await previewFileHash(color), normalHash: await previewFileHash(normal), depthHash: await previewFileHash(depth),
  };
});
