import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { requireFile } from '../workflow/export.ts';
import type { TaskRun } from '../workflow/state.ts';
import { delivery } from '../workflow/delivery.ts';
import { headOutlines } from '../shared/portrait.ts';
import type { validateHeadNineAxis } from '../shared/nine-axis-model.js';
import type { validatePhysics } from '../shared/physics.js';
import { kraLayers } from '../shadow/delivery.ts';
import { savedLayerVisible } from '../nine-axis/materials.ts';
import { parseXml } from '../shared/xml.ts';
import { parseRigCatalog } from '../shared/deformer/kra-catalog.ts';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
export type Diagnostic = { severity: 'info' | 'warning' | 'loss' | 'blocker'; code: string; message: string; objectId?: string };
export type Shadow = { id?: string; shadowLayerUuid: string; clipBaseLayerUuid?: string;
  casterLayerUuids: string[]; receiverLayerUuids: string[]; follow?: string; blendMode?: string };
export const uuidKey = (value?: string) => value?.replace(/[{}]/g, '').toLowerCase() ?? '';
export const inheritsAlpha = (layer: Record<string, string>) =>
  layer.alphainherit === '1' || layer.colorspacename === 'RGBA' && layer.channelflags === '1110';
export const supportedPaint = new Set(['paintlayer', 'shapelayer', 'filelayer', 'clonelayer', 'generatorlayer']);
export const supportedBlend = (blend?: string) => !blend || ['normal', 'over', 'multiply', 'add', 'linear_dodge'].includes(blend);

export async function readCubismSources(root: string, run: TaskRun) {
  const { modelRoot, files, read } = await delivery(root, run);
  // The cached model version only holds the rig and KRA. Outlines come from
  // the same commit (or the archive manifest), even with local SVG drafts.
  async function outline(path: string) {
    if (files.has(path)) return await read(path) ?? readFile(await requireFile(root, path));
  }
  async function readOutlines() {
    return { face: await outline(headOutlines.face), hair: await outline(headOutlines.hair), accessories: await outline(headOutlines.accessories) };
  }
  const shadows: Shadow[] = files.has('shadows.json')
    ? JSON.parse(await readFile(await requireFile(modelRoot, 'shadows.json'), 'utf8')).shadows ?? [] : [];
  const document = await requireFile(modelRoot, 'character.kra');
  // Read the ZIP directory and XML only. PNG and Krita decoding are deferred.
  const entry = unzipSync(await readFile(document), { filter: file => {
    if (file.name !== 'maindoc.xml') return false;
    if (file.originalSize > 4_000_000) throw Error('KRA 元数据过大');
    return true;
  } })['maindoc.xml'];
  if (!entry) throw Error('KRA 缺少 maindoc.xml');
  const xml = strFromU8(entry), image = parseXml(xml).getElementsByTagName('IMAGE')[0];
  const width = Number(image?.getAttribute('width')), height = Number(image?.getAttribute('height'));
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw Error('KRA 画布尺寸无效');
  const layers = kraLayers(xml);
  const rig = files.has('deformers.json') ? await loadStepSnapshot(modelRoot, '.', parseRigCatalog(xml, layers).layers,
    { canvas: [width, height], allowedFiles: files }) : undefined;
  const diagnostics: Diagnostic[] = [];
  const add = (code: string, message: string, objectId?: string, severity: Diagnostic['severity'] = 'loss') =>
    diagnostics.push({ code, message, objectId, severity });
  if (files.has('lighting/normal.png') || files.has('lighting/depth.png')) {
    add('UNSUPPORTED_NORMAL_DEPTH', '2.5D 动态光照贴图不会写入 Cubism');
  }
  const childrenByParent = Map.groupBy([...layers.keys()], id => layers.get(id)!.parent);
  const visiblePaintCache = new Map<string, boolean>();
  function hasVisiblePaint(groupId: string): boolean {
    const cached = visiblePaintCache.get(groupId);
    if (cached !== undefined) return cached;
    visiblePaintCache.set(groupId, false);
    const result = (childrenByParent.get(groupId) ?? []).some(childId => {
      const child = layers.get(childId);
      if (!child || child.visible === '0') return false;
      return child.nodetype === 'grouplayer' ? hasVisiblePaint(childId) : supportedPaint.has(child.nodetype);
    });
    visiblePaintCache.set(groupId, result);
    return result;
  }
  for (const [id, layer] of layers) {
    if (!savedLayerVisible(layers, id)) continue;
    if (!rig?.deformers.layerOverrides?.[id]?.blendMode && !supportedBlend(layer.compositeop)) {
      add('KRA_BLEND_UNSUPPORTED', `图层 ${layer.name} 的混合模式 ${layer.compositeop} 会改用普通混合`, id);
    }
    const parentLayer = layers.get(layer.parent);
    const parentGroup = parentLayer?.nodetype === 'grouplayer' && parentLayer.passthrough !== '1' && hasVisiblePaint(layer.parent);
    if (parentGroup && layer.nodetype.endsWith('mask') && !['transparencymask', 'selectionmask'].includes(layer.nodetype)) {
      add('KRA_GROUP_MASK_UNSUPPORTED', `组蒙版 ${layer.name} 的类型 ${layer.nodetype} 会省略`, id);
    }
    if (!supportedPaint.has(layer.nodetype) && !layer.nodetype.endsWith('mask') && layer.nodetype !== 'grouplayer') {
      add('KRA_LAYER_UNSUPPORTED', `图层 ${layer.name} 的类型 ${layer.nodetype} 会省略`, id);
    }
    if (!rig && parentGroup && layer.nodetype === 'transparencymask') {
      add('KRA_GROUP_MASK_SAMPLED', `组蒙版 ${layer.name} 的运动使用组内绑定部件近似`, id, 'info');
    }
  }
  return { document, width, height, layers, shadows, diagnostics, rig, readOutlines };
}

type TaskSources = Awaited<ReturnType<typeof readCubismSources>>;
export type Sources = Omit<TaskSources, 'rig' | 'readOutlines'> & {
  rig?: TaskSources['rig']; head?: ReturnType<typeof validateHeadNineAxis>; physics?: ReturnType<typeof validatePhysics>;
};
