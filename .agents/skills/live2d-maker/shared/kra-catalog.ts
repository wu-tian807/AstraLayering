import { parseXml, xmlAttributes } from './xml.ts';

export const normalizeKraUuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();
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
