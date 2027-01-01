export function flatPaintStack(ids: readonly string[]) {
  return ids.map(id => ({
    id, name: id, parent: '', visible: true, opacity: 1,
    blend: 'normal', inheritAlpha: false, parts: [id],
  }));
}
