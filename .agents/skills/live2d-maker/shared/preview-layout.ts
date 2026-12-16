import sharp from 'sharp';

export const escapeXml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!);

export function contactSheetLayout(cellWidth: number, cellHeight: number, count: number, columns: number, headerHeight: number) {
  const rowHeight = cellHeight + headerHeight;
  return {
    width: cellWidth * columns,
    height: rowHeight * Math.ceil(count / columns),
    headerHeight,
    position: (i: number) => ({ left: (i % columns) * cellWidth, top: Math.floor(i / columns) * rowHeight }),
  };
}

export function contactSheet(images: (Buffer | string)[], layout: ReturnType<typeof contactSheetLayout>,
  titleSvg: (layout: ReturnType<typeof contactSheetLayout>) => string, background = '#20242b') {
  const { width, height, headerHeight, position } = layout;
  return sharp({ create: { width, height, channels: 4, background } }).composite([
    ...images.map((input, i) => {
      const { left, top } = position(i);
      return { input, left, top: top + headerHeight };
    }),
    { input: Buffer.from(titleSvg(layout)), left: 0, top: 0 },
  ]).png().toBuffer();
}

export function svgOverlay(size: [number, number], body: string) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size[0]}" height="${size[1]}">${body}</svg>`);
}

export function labeledSheet(images: Buffer[], labels: string[], size: [number, number]) {
  const columns = Math.ceil(Math.sqrt(images.length));
  const layout = contactSheetLayout(...size, images.length, columns, 24);
  return contactSheet(images, layout, () => svgOverlay([layout.width, layout.height],
    labels.map((label, i) => {
      const { left, top } = layout.position(i);
      return `<svg x="${left}" y="${top}" width="${size[0]}" height="24"><text x="8" y="16" fill="#e6eaf0" font-size="12" font-family="sans-serif">${escapeXml(label)}</text></svg>`;
    }).join('')).toString());
}
