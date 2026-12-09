import sharp from 'sharp';
import type { PhysicsPose } from './view-tool.ts';

export const escapeXml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!);
export const poseParams = ({ x, y, z }: PhysicsPose) => ({ ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z });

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
