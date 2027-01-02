import { lstat, readFile } from 'node:fs/promises';
import { modelSteps, modelVersion } from '../../workflow/model-files.ts';
import { inheritsAlpha, kraLayers } from '../kra-catalog.ts';
import { parseXml } from '../xml.ts';
import { safeTaskPath } from '../task-paths.ts';
import { STEP_FILES } from './snapshot.js';
import { resolvePaintLayers } from './paint.js';
import type { KraLayerSnapshot, Vec2 } from './types.js';

const BLEND_MAP: Record<string, KraLayerSnapshot['blendMode']> = {
  normal: 'normal',
  multiply: 'multiply',
  add: 'add',
  addition: 'add',
  linear_dodge: 'add',
};

const normalizeUuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();

export type NativeLayer = KraLayerSnapshot & { passThrough: boolean; nativeBlend: string };

export function parseRigCatalog(xml: string, raw?: ReturnType<typeof kraLayers>): { canvas: Vec2; layers: NativeLayer[]; raw: ReturnType<typeof kraLayers> } {
  const dom = parseXml(xml);
  raw ??= kraLayers(xml, dom);
  const image = dom.getElementsByTagName('IMAGE')[0];
  const width = Number(image?.getAttribute('width'));
  const height = Number(image?.getAttribute('height'));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw Error('KRA 画布尺寸无效');
  }
  // kraLayers iterates XML order (top-to-bottom); Krita composites bottom-to-top.
  const allBottomUp = [...raw.keys()].reverse();
  const layers: Omit<NativeLayer, 'effectiveVisible' | 'effectiveOpacity' | 'alphaInheritedFrom'>[] = [];
  let drawOrder = 0;
  for (const id of allBottomUp) {
    const node = raw.get(id)!;
    const nodeType = node.nodetype || 'paintlayer';
    const parentUuid = node.parent || null;
    const visible = node.visible !== '0';
    const opacity = Math.max(0, Math.min(1, Number(node.opacity ?? 255) / 255));
    const alphaInherit = inheritsAlpha(node);
    const compositeOp = (node.compositeop ?? 'normal').toLowerCase();
    const blendMode = BLEND_MAP[compositeOp] ?? 'normal';
    const x = Number(node.x ?? 0);
    const y = Number(node.y ?? 0);
    layers.push({
      uuid: normalizeUuid(id),
      name: node.name ?? id,
      nodeType,
      parentUuid: parentUuid ? normalizeUuid(parentUuid) : null,
      order: drawOrder++,
      visible,
      opacity,
      blendMode,
      nativeBlend: BLEND_MAP[compositeOp] ?? compositeOp,
      passThrough: node.passthrough === '1',
      alphaInherit,
      bbox: [
        Number.isFinite(x) ? x : 0,
        Number.isFinite(y) ? y : 0,
        (Number.isFinite(x) ? x : 0) + width,
        (Number.isFinite(y) ? y : 0) + height,
      ],
    });
  }
  return { canvas: [width, height], layers: resolvePaintLayers(layers), raw };
}

export async function resolveStepKraPath(root: string, _stepDir: string): Promise<string> {
  await safeTaskPath(root, 'character.kra');
  return 'character.kra';
}

export async function isCubismStep(root: string, stepDir: string): Promise<boolean> {
  try {
    const version = await modelVersion(root, stepDir);
    const deformersPath = await safeTaskPath(version, STEP_FILES.deformers);
    const paramsPath = await safeTaskPath(version, STEP_FILES.parameters);
    const [dStat, pStat] = await Promise.all([lstat(deformersPath), lstat(paramsPath)]);
    if (!dStat.isFile() || !pStat.isFile() || dStat.size === 0 || pStat.size === 0) return false;
    const [dJson, pJson] = await Promise.all([
      readFile(deformersPath, 'utf8').then(JSON.parse),
      readFile(paramsPath, 'utf8').then(JSON.parse),
    ]);
    return dJson?.version === 3 && dJson?.kind === 'deformer-tree'
      && pJson?.kind === 'parameters' && (pJson.version === 1 || pJson.version === 2);
  } catch {
    return false;
  }
}

export async function isOfficialNineAxisStep(root: string, step: string,
  sections: Record<string, { status?: string } | undefined> = {}): Promise<boolean> {
  return (await modelSteps(root, true)).some(entry => entry.step === step && /^(body-)?nine-axis\//.test(step));
}

export async function discoverRigSteps(root: string): Promise<string[]> {
  const models = await modelSteps(root);
  if (models.length) return models.map(entry => entry.step);
  return await isCubismStep(root, '.') ? ['.'] : [];
}
