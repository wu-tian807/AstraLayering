import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import type { ShadowMode } from '../shared/shadow.ts';
import type { ShadowInput } from './input.ts';
import { validateMaskStructure } from '../shared/projection-validation.ts';
import { parseXml } from '../shared/xml.ts';
import { kraContents, kraLayers } from '../shared/kra-catalog.ts';

async function rgba(input: string | Uint8Array) {
  return sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
async function matchedPng(path: string, width: number, height: number) {
  const meta = await sharp(path).metadata();
  if (meta.format !== 'png' || meta.width !== width || meta.height !== height) throw new Error('贴图必须为原尺寸 PNG：' + path);
  return rgba(path);
}
export async function prepareMaps(output: string, input: ShadowInput): Promise<void> {
  const source = await rgba(input.characterColor);
  for (const name of ['normal.png', 'depth.png']) {
    const path = join(output, name), map = await matchedPng(path, source.info.width, source.info.height);
    // The source owns coverage. Keep generated RGB at its original resolution.
    for (let i = 3; i < map.data.length; i += 4) map.data[i] = source.data[i];
    await sharp(map.data, { raw: map.info }).png().toFile(path + '.tmp');
    const { rename } = await import('node:fs/promises');
    await rename(path + '.tmp', path);
  }
}
export async function validateDelivery(output: string, input: ShadowInput, mode: ShadowMode): Promise<void> {
  const source = await rgba(input.characterColor), { width, height } = source.info;
  if (mode === 'normal-depth') {
    for (const name of ['normal.png', 'depth.png']) {
      const map = await matchedPng(join(output, name), width, height);
      for (let i = 3; i < map.data.length; i += 4) {
        if (map.data[i] !== source.data[i]) throw new Error('贴图 alpha 与组装原画不匹配：' + name);
        if (name === 'depth.png' && map.data[i] && (map.data[i - 3] !== map.data[i - 2] || map.data[i - 2] !== map.data[i - 1])) {
          throw new Error('深度图必须为灰度数据：' + name);
        }
      }
    }
    return;
  }
  const kra = kraContents(await readFile(join(output, kraFileNames.characterShadowed)));
  const merged = await rgba(kra.merged), exported = await matchedPng(join(output, companionPngPath(kraFileNames.characterShadowed)), width, height);
  if (merged.info.width !== width || merged.info.height !== height || !merged.data.equals(exported.data)) {
    throw new Error('阴影 KRA 保存合成图与原尺寸 PNG 不一致，请重开工程并重新导出');
  }
  const image = parseXml(kra.xml).getElementsByTagName('IMAGE')[0];
  if (Number(image?.getAttribute('width')) !== width || Number(image?.getAttribute('height')) !== height) throw new Error('阴影 KRA 画布尺寸改变');
  const layers = kraLayers(kra.xml), parts = new Set<string>();
  const original = kraLayers(kraContents(await readFile(input.characterKra)).xml);
  for (const path of input.structureFiles.filter(path => path.endsWith('groups.json'))) {
    const namespace = path.endsWith('clothing-groups.json') ? 'clothing:' : 'character:';
    const visit = (nodes: any[]) => { for (const node of nodes) { parts.add(namespace + node.id); visit(node.groups ?? []); } };
    visit(JSON.parse(await readFile(path, 'utf8')).groups ?? []);
  }
  const bindings = JSON.parse(await readFile(join(output, 'shadows.json'), 'utf8'));
  validateMaskStructure(layers, original, parts, bindings);
}
