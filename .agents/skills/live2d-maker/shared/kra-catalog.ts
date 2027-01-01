import { unzipSync, strFromU8 } from 'fflate';
import { parseXml, xmlAttributes } from './xml.ts';

export const normalizeKraUuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();
// Krita 5.x can serialize alpha inheritance as disabled alpha writes.
export const inheritsAlpha = (layer: Record<string, string>) =>
  layer.alphainherit === '1' || layer.colorspacename === 'RGBA' && layer.channelflags === '1110';

// Skip paint tiles. Reading layer identities never requires a saved composite.
function readArchive(bytes: Uint8Array, composite: boolean) {
  const files = unzipSync(bytes, { filter(file) {
    if (file.name !== 'maindoc.xml' && !(composite && file.name === 'mergedimage.png')) return false;
    if (file.originalSize > (file.name.endsWith('.xml') ? 4_000_000 : 280_000_000)) throw Error('KRA 元数据或合成图过大');
    return true;
  } });
  if (!files['maindoc.xml']) throw Error('KRA 缺少 maindoc.xml');
  return { xml: strFromU8(files['maindoc.xml']), merged: files['mergedimage.png'] };
}

export const kraXml = (bytes: Uint8Array) => readArchive(bytes, false).xml;

export function kraContents(bytes: Uint8Array) {
  const result = readArchive(bytes, true);
  if (!result.merged) throw Error('KRA 缺少 mergedimage.png');
  return result;
}

export function kraLayers(xml: string, document = parseXml(xml)) {
  const layers = new Map<string, Record<string, string>>(), ids = new Map<object, string>();
  // Krita stores mask children as <mask>, rather than <layer>.
  for (const node of Array.from(document.getElementsByTagName('*'))) {
    if (!['layer', 'mask'].includes(node.tagName)) continue;
    const attrs = xmlAttributes(node);
    const id = normalizeKraUuid(attrs.uuid ?? '');
    if (!id || layers.has(id)) throw new Error('KRA 图层 UUID 缺失或重复');
    let parent = node.parentNode;
    while (parent && !ids.has(parent)) parent = parent.parentNode;
    layers.set(id, { ...attrs, parent: parent ? ids.get(parent)! : '', order: String(layers.size) });
    ids.set(node, id);
  }
  return layers;
}

export function savedLayerVisible(layers: Map<string, Record<string, string>>, layerId: string): boolean {
  for (let at = layerId; at; at = layers.get(at)?.parent ?? '') if (layers.get(at)?.visible === '0') return false;
  return true;
}
