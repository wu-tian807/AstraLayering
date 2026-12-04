import type { PaintLayer } from '../../nine-axis/kra-materials.ts';

export function flatPaintStack(ids: readonly string[]): PaintLayer[] {
  return ids.map(id => ({
    id, name: id, parent: '', visible: true, opacity: 1,
    blend: 'normal', inheritAlpha: false, parts: [id],
  }));
}
