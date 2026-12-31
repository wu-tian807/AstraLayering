import { lstat, readFile } from 'node:fs/promises';
import { modelSteps, modelVersion } from '../../workflow/model-files.ts';
import { kraLayers } from '../kra-catalog.ts';
import { parseXml } from '../xml.ts';
import { safeTaskPath } from '../task-paths.ts';
import { STEP_FILES } from './snapshot.js';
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

export function parseRigCatalog(xml: string, raw?: ReturnType<typeof kraLayers>): { canvas: Vec2; layers: NativeLayer[] } {
  const dom = parseXml(xml);
  raw ??= kraLayers(xml, dom);
  const image = dom.getElementsByTagName('IMAGE')[0];
  const width = Number(image?.getAttribute('width'));
  const height = Number(image?.getAttribute('height'));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw Error('KRA 画布尺寸无效');
  }
  const childrenByParent = new Map<string, string[]>();
  // kraLayers iterates XML order (top-to-bottom); Krita composites bottom-to-top.
  const allBottomUp = [...raw.keys()].reverse();
  for (const id of allBottomUp) {
    const parent = raw.get(id)!.parent ?? '';
    const list = childrenByParent.get(parent) ?? [];
    list.push(id);
    childrenByParent.set(parent, list);
  }

  const paintByGroup = new Map<string, string[]>();
  const collectPaintDescendants = (id: string, out: string[]) => {
    const node = raw.get(id);
    if (!node) return;
    if (node.nodetype === 'paintlayer') out.push(id);
    else if (node.nodetype === 'grouplayer') {
      for (const child of childrenByParent.get(id) ?? []) collectPaintDescendants(child, out);
    }
  };
  for (const siblings of childrenByParent.values()) {
    const below: string[] = [];
    for (const id of siblings) {
      const node = raw.get(id)!;
      const alphaInherit = node.alphainherit === '1'
        || (node.colorspacename === 'RGBA' && node.channelflags === '1110');
      if (alphaInherit) {
        paintByGroup.set(id, [...below]);
      } else if (node.nodetype === 'paintlayer' || node.nodetype === 'grouplayer') {
        collectPaintDescendants(id, below);
      }
    }
  }

  const layers: NativeLayer[] = [];
  let drawOrder = 0;
  for (const id of allBottomUp) {
    const node = raw.get(id)!;
    const nodeType = node.nodetype || 'paintlayer';
    const parentUuid = node.parent || null;
    const visible = node.visible !== '0';
    const opacity = Math.max(0, Math.min(1, Number(node.opacity ?? 255) / 255));
    let effectiveVisible = visible;
    let effectiveOpacity = opacity;
    let cursor = parentUuid;
    while (cursor) {
      const p = raw.get(cursor);
      if (!p) break;
      if (p.visible === '0') effectiveVisible = false;
      effectiveOpacity *= Math.max(0, Math.min(1, Number(p.opacity ?? 255) / 255));
      cursor = p.parent || null;
    }
    const alphaInherit = node.alphainherit === '1'
      || (node.colorspacename === 'RGBA' && node.channelflags === '1110');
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
      effectiveVisible,
      opacity,
      effectiveOpacity,
      blendMode,
      nativeBlend: BLEND_MAP[compositeOp] ?? compositeOp,
      passThrough: node.passthrough === '1',
      alphaInherit,
      alphaInheritedFrom: alphaInherit ? (paintByGroup.get(id) ?? []) : [],
      bbox: [
        Number.isFinite(x) ? x : 0,
        Number.isFinite(y) ? y : 0,
        (Number.isFinite(x) ? x : 0) + width,
        (Number.isFinite(y) ? y : 0) + height,
      ],
    });
  }
  return { canvas: [width, height], layers };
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
