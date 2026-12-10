import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from '../shared/write-atomic.ts';
import { angleKey } from './angles.ts';
import { partWarpId, withinPart } from './ownership.ts';
import { keyformAt, kraReferences, nodes, parentPoint, warpPoint as sampleWarp, type HeadNineAxis, type WarpGrid } from '../shared/nine-axis-model.js';

type Point = [number, number];
// The other side's layer: left and right swapped as whole words of the id.
export const pairId = (id: string) => id.replace(/(^|[/_.:-])(left|right)(?=$|[/_.:-])/g, (_, lead, side) => lead + (side === 'left' ? 'right' : 'left'));

// Mirror the composed left shape, then express it in the destination parent's
// right space. Artists may use different hierarchies on the two sides.
export function mirrorDocument<T extends HeadNineAxis>(document: T, axis: number, field: 'keyforms' | 'keyformsXY',
  shouldMirror?: (node: WarpGrid, pair: WarpGrid) => boolean): T {
  const source = document, target = structuredClone(document), byId = new Map(nodes(source).map(p => [p.id, p]));
  const done = new Set<string>(), ordered: WarpGrid[] = [];
  const visit = (p: WarpGrid) => {
    if (done.has(p.id)) return;
    if (p.parent) visit(target.deformers.find(q => q.id === p.parent)!);
    done.add(p.id); ordered.push(p);
  };
  for (const p of nodes(target)) visit(p);
  for (const p of ordered) {
    const pair = byId.get(p.mirror ?? pairId(p.id)) ?? byId.get(p.id)!;
    if (shouldMirror && !shouldMirror(p, pair)) continue;
    for (const key of Object.keys(p[field] ?? {})) {
      const [x, y = 0] = key.split(',').map(Number); if (!(x < 0)) continue;
      const left = keyformAt(pair, x, y), right = field === 'keyforms' ? angleKey(-x) : `${angleKey(-x)},${angleKey(y)}`;
      p[field]![right] = p.keyforms['0'].map(([px, py]) => {
        if (withinPart(p.id, 'neck')) return [px, py];
        let [mx, my] = sampleWarp(pair, left, 2 * axis - px, py);
        // A split fragment without a counterpart mirrors only its local edit.
        // Its shared Warp supplies the mirrored motion for the whole part.
        const partId = 'partId' in p ? p.partId : undefined;
        const local = typeof partId === 'string' && p.parent === partWarpId(partId) && pair.id === p.id;
        if (!local) [mx, my] = parentPoint(source, pair, x, y, mx, my);
        const q = local ? [2 * axis - mx, my] : parentPoint(target, p, -x, y, 2 * axis - mx, my, true);
        return q.map(v => Math.round(v * 10000) / 10000) as Point;
      });
    }
  }
  return target;
}
// A step's workbench document built from the delivery, and the file each texture
// comes from and lets the delivery code write the model into the step.
export type Built = { doc: HeadNineAxis; textures: Map<string, string> };
export async function writeBuilt(directory: string, { doc, textures }: Built) {
  const references = kraReferences(doc);
  const referencedTextures = new Set(references.parts.flatMap(p => p.texture ? [p.texture] : []));
  if (referencedTextures.size) await mkdir(join(directory, 'layers'), { recursive: true });
  for (const [texture, source] of textures) if (referencedTextures.has(texture) && source !== join(directory, texture)) await copyFile(source, join(directory, texture));
  await writeAtomic(join(directory, 'deformers.json'), JSON.stringify(references) + '\n', { cleanupTemporary: false });
}
