import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

export type HeadFrame = {
  path: string; video: string; reason: string; frameIndex?: number; timeSeconds?: number;
  offsetX?: number; offsetY?: number; overlay?: string;
};
type Selection = Record<string, HeadFrame & { references?: HeadFrame[] }>;

// The directory can also contain rejected candidates. Only indexed files are delivered.
export async function selectedHeadFrames(directory: string, names: readonly string[]) {
  const selected = JSON.parse(await readFile(join(directory, 'selected-frames.json'), 'utf8'));
  if (selected?.version !== 1 || !selected.frames || typeof selected.frames !== 'object' || Array.isArray(selected.frames)) {
    throw Error('selected-frames.json 需要 version:1 和 frames 对象');
  }
  const frames: Selection = selected.frames;
  for (const name of names) {
    const main = frames[name];
    if (!main || typeof main !== 'object' || (main.references !== undefined && !Array.isArray(main.references))) {
      throw Error(name + '：缺少主参考或 references 格式错误');
    }
    for (const item of [main, ...main.references ?? []]) {
      if (typeof item?.path !== 'string') throw Error(name + '：缺少图片路径');
      if (isAbsolute(item.path)) item.path = relative(directory, item.path).split(sep).join('/');
    }
    if (main.path !== name + '.png') throw Error(name + '：主参考路径应为 ' + name + '.png');
    const paths = new Set<string>();
    for (const item of main.references ?? []) {
      const path = item?.path;
      if (typeof path !== 'string' || !path.startsWith('references/' + name + '/') ||
          !/^[^/\\:]+\.png$/i.test(path.split('/').slice(2).join('/')) || paths.has(path.toLowerCase())) {
        throw Error(name + '：补充帧请使用不同的 references/方向/文件名.png');
      }
      paths.add(path.toLowerCase());
    }
  }
  return frames;
}
