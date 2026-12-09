import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { buildCubismIR } from './ir-builder.ts';
import { clipPolygonToRect } from './mesh-trim.ts';

type IR = Awaited<ReturnType<typeof buildCubismIR>>;
type Asset = IR['model']['assets'][number];
const padding = 4;
const limit = 4096;
const powerOfTwo = (value: number) => 2 ** Math.ceil(Math.log2(Math.max(1, value)));

type Point = [number, number];
type BaryVertex = { uv: Point; w: [number, number, number] };

function clipMeshToUnitUv(mesh: IR['model']['meshes'][number]) {
  if (!mesh.uvs.some(([u, v]) => u < -1e-6 || u > 1 + 1e-6 || v < -1e-6 || v > 1 + 1e-6)) return;
  const interp = (pts: Point[], [i0, i1, i2]: [number, number, number], [w0, w1, w2]: [number, number, number]): Point => [
    pts[i0][0] * w0 + pts[i1][0] * w1 + pts[i2][0] * w2,
    pts[i0][1] * w0 + pts[i1][1] * w1 + pts[i2][1] * w2,
  ];
  const lerpBary = (a: BaryVertex, b: BaryVertex, t: number, axis: 0 | 1, bound: number): BaryVertex => {
    const other = axis === 0 ? 1 : 0;
    const uv: Point = [0, 0];
    uv[axis] = bound;
    uv[other] = a.uv[other] + t * (b.uv[other] - a.uv[other]);
    return {
      uv,
      w: [a.w[0] + t * (b.w[0] - a.w[0]), a.w[1] + t * (b.w[1] - a.w[1]), a.w[2] + t * (b.w[2] - a.w[2])],
    };
  };
  const remap = new Map<string, number>();
  const vertices: Point[] = [], uvs: Point[] = [], triangles: [number, number, number][] = [];
  const formPositions = mesh.forms.map(() => [] as Point[]);
  const morphs = mesh.morphs.map(() => ({ negative: [] as Point[], positive: [] as Point[] }));

  const addVertex = (tri: [number, number, number], item: BaryVertex) => {
    const pos = interp(mesh.vertices, tri, item.w);
    const key = `${Math.round(pos[0] * 1e4)},${Math.round(pos[1] * 1e4)},${Math.round(item.uv[0] * 1e6)},${Math.round(item.uv[1] * 1e6)}`;
    const existing = remap.get(key);
    if (existing !== undefined) return existing;
    const next = vertices.length;
    vertices.push(pos);
    uvs.push([Math.max(0, Math.min(1, item.uv[0])), Math.max(0, Math.min(1, item.uv[1]))]);
    mesh.forms.forEach((form, fi) => formPositions[fi].push(interp(form.positions, tri, item.w)));
    mesh.morphs.forEach((morph, mi) => {
      morphs[mi].negative.push(interp(morph.negative, tri, item.w));
      morphs[mi].positive.push(interp(morph.positive, tri, item.w));
    });
    remap.set(key, next);
    return next;
  };

  for (const tri of mesh.triangles) {
    const clean = clipPolygonToRect<BaryVertex>(
      [
        { uv: mesh.uvs[tri[0]], w: [1, 0, 0] },
        { uv: mesh.uvs[tri[1]], w: [0, 1, 0] },
        { uv: mesh.uvs[tri[2]], w: [0, 0, 1] },
      ],
      [0, 0, 1, 1],
      item => item.uv,
      lerpBary,
      1e-7,
    );
    for (let k = 1; k + 1 < clean.length; k++) {
      const [a, b, c] = [clean[0], clean[k], clean[k + 1]];
      if (Math.abs((b.uv[0] - a.uv[0]) * (c.uv[1] - a.uv[1]) - (b.uv[1] - a.uv[1]) * (c.uv[0] - a.uv[0])) <= 1e-10) continue;
      triangles.push([addVertex(tri, a), addVertex(tri, b), addVertex(tri, c)]);
    }
  }
  mesh.vertices = vertices;
  mesh.uvs = uvs;
  mesh.triangles = triangles;
  mesh.forms.forEach((form, fi) => { form.positions = formPositions[fi]; });
  mesh.morphs.forEach((morph, mi) => {
    morph.negative = morphs[mi].negative;
    morph.positive = morphs[mi].positive;
  });
}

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
        clipMeshToUnitUv(mesh);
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
