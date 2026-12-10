import sharp from 'sharp';
import type { projectTraces } from '../../deformer/fit.js';
import type { rigGeometry } from '../../deformer/mutate.js';
import type { Vec2 } from '../../deformer/types.js';
import { escapeXml } from '../../preview-layout.ts';
import { svgOverlay, type Rig } from '../rig-preview.ts';
import type { TraceCompletion, TraceFeature } from './trace.ts';

type Place = (point: Vec2) => Vec2;
type Geometry = ReturnType<typeof rigGeometry>;
type Sample = Pick<ReturnType<typeof projectTraces>[number], 'from' | 'to'>;
const colors = ['#ffffff', '#ffb000', '#00e5ff', '#b48aff', '#70ff70'];

function path(points: Vec2[], color: string, width: number, closed = false, dash = '', opacity = 1) {
  return `<path d="M${points.join('L')}${closed ? 'Z' : ''}" fill="none" stroke="${color}" stroke-width="${width}" opacity="${opacity}"${dash}/>`;
}

export function traceOverlays(selected: TraceFeature[], traces: ReturnType<typeof projectTraces>,
  completion: TraceCompletion | undefined, geometry: Geometry, place: Place, size: Vec2, alpha: string) {
  let index = 0;
  const correspondence: { id: string; source: Vec2[]; target: Vec2[] }[] = [];
  const entries = selected.map(({ feature, markers, closed }) => {
    const points = traces.slice(index, index + feature.samples.length);
    index += feature.samples.length;
    const markerPoints = markers?.map(({ from, to }) => ({ from: geometry.point(feature.part, from), to }));
    if (markerPoints) correspondence.push({
      id: feature.id, source: markerPoints.map(p => p.from), target: markerPoints.map(p => p.to),
    });
    return { feature, points, markerPoints, closed };
  });
  const outline = completion?.samples.map(({ from, to }) => ({ from: geometry.point(completion.part, from), to }));
  const circle = ([x, y]: Vec2, fill: string, radius = 3.5) =>
    `<circle cx="${x}" cy="${y}" r="${radius}" fill="${fill}" stroke="#20242b" stroke-width="1"/>`;
  const overlays = (['from', 'to'] as const).map(side => {
    const panelPoints = (samples: Sample[]) => samples.map(sample => place(sample[side]));
    const contour = outline ? path(panelPoints(outline), '#cf9d91', 2, true, ' stroke-dasharray="7 4"') : '';
    const lines: string[] = [], symbols: string[] = [];
    for (const { feature, points, markerPoints, closed } of entries) {
      const projected = panelPoints(points), [x, y] = projected[0];
      const occluded = feature.visibility === 'occluded';
      if (projected.length > 1) {
        lines.push(path(projected, occluded ? '#54c9ff' : '#ff315d', 2, closed,
          occluded ? ' stroke-dasharray="4 3"' : ''));
      }
      if (side === 'from') {
        for (const { from, to } of markerPoints ?? points) {
          lines.push(path([place(from), place(to)], '#fff', 1, false, '', 0.3));
        }
      }
      symbols.push(`<text x="${x + 6}" y="${y - 6}" font-family="sans-serif" font-size="11" fill="#fff" stroke="#181c24" paint-order="stroke" stroke-width="2">${escapeXml(feature.id)}</text>`);
      if (markerPoints) {
        const markers = panelPoints(markerPoints);
        for (const [i, point] of markers.entries()) {
          // Closed curves and short raw traces can put several markers at the same point.
          const overlap = markers.slice(i + 1).filter(([x, y]) => x === point[0] && y === point[1]).length;
          symbols.push(circle(point, colors[i], 3.5 + overlap * 3));
        }
      } else symbols.push(circle(projected[0], '#ffeb55'));
    }
    return svgOverlay(size, (side === 'from' ? alpha : '') + contour + lines.join('') + symbols.join(''));
  });
  return { overlays, correspondence };
}

export async function alphaOutlines(rig: Rig, roots: Set<string>, geometry: Geometry, place: Place, signal: AbortSignal) {
  const { deformers, parents } = rig.snapshot.deformers;
  const parentById = new Map([...Object.entries(parents ?? {}), ...deformers.map(def => [def.id, def.parent] as const)]);
  function included(id: string) {
    for (let current: string | null | undefined = id; current; current = parentById.get(current)) {
      if (roots.has(current)) return true;
    }
    return false;
  }
  const alphaParts: string[] = [], paths: string[] = [];
  for (const layer of rig.snapshot.layers) {
    const texture = rig.textures.get(layer.uuid);
    if (layer.nodeType !== 'paintlayer' || !layer.bbox || !texture || !included(layer.uuid)) continue;
    signal.throwIfAborted();
    const { data, info: { width, height } } = await sharp(texture)
      .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
      .ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
    const [left, top, right, bottom] = layer.bbox;
    const opaque = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && data[y * width + x] >= 128;
    const coordinate = (x: number, y: number) => place(geometry.point(layer.uuid, [
      left + x * (right - left) / width, top + y * (bottom - top) / height,
    ])).map(value => Math.round(value * 100) / 100).join(' ');
    const segments: string[] = [];
    // Join straight runs before emitting SVG, with intermediate vertices for the posed warp.
    function edges(across: number, along: number, boundary: (line: number, pixel: number) => boolean,
      at: (line: number, pixel: number) => string) {
      for (let line = 0; line <= across; line++) {
        let start = -1;
        for (let pixel = 0; pixel <= along; pixel++) {
          if (pixel < along && boundary(line, pixel)) {
            if (start < 0) start = pixel;
          } else if (start >= 0) {
            const run = ['M' + at(line, start)];
            for (let next = start + 8; next < pixel; next += 8) run.push('L' + at(line, next));
            run.push('L' + at(line, pixel));
            segments.push(run.join(''));
            start = -1;
          }
        }
      }
    }
    edges(height, width, (y, x) => opaque(x, y - 1) !== opaque(x, y), (y, x) => coordinate(x, y));
    edges(width, height, (x, y) => opaque(x - 1, y) !== opaque(x, y), coordinate);
    if (segments.length) {
      paths.push(`<path d="${segments.join('')}" fill="none" stroke="#00ffc8" stroke-width="2"/>`);
      alphaParts.push(layer.uuid);
    }
  }
  return { alphaParts, alpha: paths.join('') };
}
