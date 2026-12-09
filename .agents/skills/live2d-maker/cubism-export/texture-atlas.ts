import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { buildCubismIR } from './ir-builder.ts';

type IR = Awaited<ReturnType<typeof buildCubismIR>>;
type Asset = IR['model']['assets'][number];
const padding = 4;
const limit = 4096;
const powerOfTwo = (value: number) => 2 ** Math.ceil(Math.log2(Math.max(1, value)));

export async function packCubismTextures(ir: IR) {
  type Placement = { asset: Asset; x: number; y: number };
  type Page = { rows: { y: number; height: number; nextX: number }[]; placed: Placement[]; width: number; height: number };
  const pages: Page[] = [];
  const standalone: Asset[] = [];
  for (const asset of [...ir.model.assets].sort((a, b) => b.height - a.height || b.width - a.width)) {
    const w = asset.width + padding * 2, h = asset.height + padding * 2;
    if (w > limit || h > limit) {
      standalone.push(asset);
      continue;
    }
    let page = pages.find(item => item.rows.some(row => row.height >= h && row.nextX + w <= limit) || item.height + h <= limit);
    if (!page) { page = { rows: [], placed: [], width: 0, height: 0 }; pages.push(page); }
    let row = page.rows.find(candidate => candidate.height >= h && candidate.nextX + w <= limit);
    if (!row) { row = { y: page.height, height: h, nextX: 0 }; page.rows.push(row); page.height += h; }
    page.placed.push({ asset, x: row.nextX, y: row.y });
    row.nextX += w;
    page.width = Math.max(page.width, row.nextX);
  }
  const meshes = Map.groupBy(ir.model.meshes, mesh => mesh.assetId);
  for (const [index, page] of pages.entries()) {
    const id = randomUUID(), width = powerOfTwo(page.width), height = powerOfTwo(page.height);
    const composite: { input: Buffer; left: number; top: number }[] = [];
    for (const { asset, x, y } of page.placed) {
      const input = await sharp(ir.pngs.get(asset.id)!)
        .extend({ top: padding, bottom: padding, left: padding, right: padding, extendWith: 'copy' }).png().toBuffer();
      composite.push({ input, left: x, top: y });
      const clamp = (value: number) => Math.max(0, Math.min(1, value));
      for (const mesh of meshes.get(asset.id) ?? []) {
        mesh.assetId = id;
        mesh.uvs = mesh.uvs.map(([u, v]) => [
          (x + padding + clamp(u) * asset.width) / width,
          1 - (y + padding + (1 - clamp(v)) * asset.height) / height,
        ]);
      }
      ir.pngs.delete(asset.id);
    }
    const png = await sharp({ create: { width, height, channels: 4, background: '#00000000' } }).composite(composite).png().toBuffer();
    ir.pngs.set(id, png);
    standalone.push({ id, name: 'TextureAtlas' + (index + 1), width, height, bytes: png.length });
  }
  ir.model.assets = standalone;
}
