import { lstat, readdir, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { bodyModels } from '../../body-nine-axis/physics-stage.ts';
import { headModelArtwork } from '../../nine-axis/angle-artwork.ts';
import { kraLayers } from '../../shadow/delivery.ts';
import { parseXml } from '../xml.ts';
import { studioArtifacts } from '../studio-artifacts.ts';
import { shadowArtifacts } from '../shadow.ts';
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

type NativeLayer = KraLayerSnapshot & { passThrough: boolean; nativeBlend: string };

export function parseRigCatalog(xml: string, raw = kraLayers(xml)): { canvas: Vec2; layers: NativeLayer[] } {
  const dom = parseXml(xml);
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
  for (const [parent, siblings] of childrenByParent) {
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

/** Find a step's associated KRA artwork without relying on legacy source.json indexes. */
export async function resolveStepKraPath(root: string, stepDir: string): Promise<string> {
  const normalizedStep = posix.normalize(stepDir.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '') || '.';
  const absStep = await safeTaskPath(root, normalizedStep);
  const head = await headModelArtwork(root, normalizedStep);
  if (head) return head;
  try {
    const entries = await readdir(absStep, { withFileTypes: true });
    const kras = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.kra')).map(e => e.name).sort();
    if (kras.includes('character.kra')) return posix.join(normalizedStep, 'character.kra');
    if (kras.length === 1) return posix.join(normalizedStep, kras[0]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // 五官步骤统一沿用最新 KRA（step03_preparation -> step02_clean-overlays -> step01_artwork，兼容旧版 step01_preparation）。
  const normalizedDir = stepDir.replace(/\\/g, '/');
  if (normalizedDir.startsWith('facial-rig/')) {
    for (const sourcePath of [
      'facial-rig/step91_legacy-preparation/source.json',
      'facial-rig/step03_preparation/source.json',
      'facial-rig/step02_clean-overlays/source.json',
      'facial-rig/step01_artwork/source.json',
      'facial-rig/step01_preparation/source.json',
    ]) {
      try {
        const source = JSON.parse(await readFile(await safeTaskPath(root, sourcePath), 'utf8'));
        if (typeof source?.document === 'string') {
          const info = await lstat(await safeTaskPath(root, source.document));
          if (info.isFile() && info.size > 0) return source.document;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  // 表情步骤沿用 step02 画稿；旧任务由 step01_preparation 记录继承的上游 KRA。
  if (normalizedDir.startsWith('expressions/')) {
    const copied = 'expressions/step02_artwork/character.kra';
    try {
      const info = await lstat(await safeTaskPath(root, copied));
      if (info.isFile() && info.size > 0) return copied;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      const source = JSON.parse(await readFile(await safeTaskPath(root,
        'expressions/step01_preparation/source.json'), 'utf8'));
      if (typeof source?.document === 'string') {
        const info = await lstat(await safeTaskPath(root, source.document));
        if (info.isFile() && info.size > 0) return source.document;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  for (const fallback of [shadowArtifacts.maskDocument, studioArtifacts.document]) {
    try {
      const info = await lstat(await safeTaskPath(root, fallback));
      if (info.isFile() && info.size > 0) return fallback;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw Error('未找到与当前模型步骤匹配的 KRA 原画工程');
}

export async function isCubismStep(root: string, stepDir: string): Promise<boolean> {
  try {
    const deformersPath = await safeTaskPath(root, posix.join(stepDir, STEP_FILES.deformers));
    const paramsPath = await safeTaskPath(root, posix.join(stepDir, STEP_FILES.parameters));
    const [dStat, pStat] = await Promise.all([lstat(deformersPath), lstat(paramsPath)]);
    if (!dStat.isFile() || !pStat.isFile() || dStat.size === 0 || pStat.size === 0) return false;
    const [dJson, pJson] = await Promise.all([
      readFile(deformersPath, 'utf8').then(JSON.parse),
      readFile(paramsPath, 'utf8').then(JSON.parse),
    ]);
    return dJson?.version === 3 && dJson?.kind === 'deformer-tree'
      && pJson?.version === 1 && pJson?.kind === 'parameters';
  } catch {
    return false;
  }
}

export async function isOfficialNineAxisStep(root: string, step: string,
  sections: Record<string, { status?: string } | undefined> = {}): Promise<boolean> {
  const [section, parent] = step.split('/');
  if (section !== 'nine-axis' && section !== 'body-nine-axis') return false;
  const marked = async (directory: string, name: string) => {
    const marker = await safeTaskPath(root, posix.join(directory, name)).then(path => lstat(path)).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
    return marker?.isFile() === true;
  };
  for (const directory of new Set([step, posix.join(section, parent)])) {
    if (await marked(directory, '.completed')) return true;
    if (await marked(directory, '.running')) return false;
  }
  return sections[section]?.status === 'completed';
}

/** Discover all valid Cubism v3 step directories in a task folder, newest/deepest first. */
export async function discoverRigSteps(root: string): Promise<string[]> {
  const found: string[] = [];
  const scanSection = async (section: string, branches = false) => {
    let entries;
    try { entries = await readdir(await safeTaskPath(root, section), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const names = entries.filter(e => e.isDirectory()).map(e => e.name);
    const route = section === 'body-nine-axis' ? bodyModels.ids : [];
    const dirs = route.length ? route.filter(id => names.includes(id)).reverse() : names.sort().reverse();
    for (const name of dirs) {
      const candidate = posix.join(section, name);
      if (branches) await scanSection(candidate);
      if (await isCubismStep(root, candidate)) found.push(candidate);
    }
  };
  // 表情差分位于五官之后，优先作为最终模型来源。
  await scanSection('expressions');
  await scanSection('facial-rig');
  await scanSection('body-nine-axis', true);
  await scanSection('nine-axis', true);
  if (await isCubismStep(root, '.')) found.push('.');
  return found;
}
