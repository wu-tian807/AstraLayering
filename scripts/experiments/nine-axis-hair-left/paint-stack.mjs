export function flatPreviewStack(parts) {
  return parts.map(({ id, shadow }) => ({
    id, name: id, parent: '', visible: true,
    opacity: shadow?.opacity ?? 1, blend: shadow?.blendMode ?? 'normal',
    inheritAlpha: false, parts: [id],
  }));
}
