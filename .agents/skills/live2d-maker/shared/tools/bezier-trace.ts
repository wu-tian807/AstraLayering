import type { Canvas } from './svg-render.ts';

type Point = [number, number];
type Cubic = [Point, Point, Point, Point];

const maxIsoSegments = 250_000;
const maxFitDepth = 24;

const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Point, s: number): Point => [a[0] * s, a[1] * s];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const length = (a: Point) => Math.hypot(a[0], a[1]);
const dist2 = (a: Point, b: Point) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
const normalize = (a: Point): Point => {
  const l = length(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l] : [0, 0];
};

// Subpixel marching squares on a continuous 0..255 alpha field.
// Pixel (x, y) is sampled at center (x + 0.5, y + 0.5), padded with 0 outside the canvas
// so contours touching canvas edges close cleanly. Winding keeps the filled side on the right.
export function traceIsoAlpha(alpha: Buffer, { width, height }: Canvas, level = 112): Point[][] {
  const at = (x: number, y: number) => (x >= 0 && x < width && y >= 0 && y < height) ? alpha[y * width + x] : 0;
  const stride = width + 2;
  const hEdge = (x: number, y: number) => ((y + 1) * stride + (x + 1)) * 2;
  const vEdge = (x: number, y: number) => ((y + 1) * stride + (x + 1)) * 2 + 1;

  const nextEdge = new Map<number, number>();
  const nextEdgeAlt = new Map<number, number>();
  const edgePos = new Map<number, Point>();

  const interp = (a: number, b: number) => {
    const d = b - a;
    return Math.abs(d) < 1e-6 ? 0.5 : Math.max(0.01, Math.min(0.99, (level - a) / d));
  };
  const clampX = (v: number) => Math.max(0, Math.min(width, v));
  const clampY = (v: number) => Math.max(0, Math.min(height, v));

  const addSeg = (eFrom: number, pFrom: Point, eTo: number, pTo: Point) => {
    if (!edgePos.has(eFrom)) edgePos.set(eFrom, pFrom);
    if (!edgePos.has(eTo)) edgePos.set(eTo, pTo);
    if (!nextEdge.has(eFrom)) nextEdge.set(eFrom, eTo);
    else nextEdgeAlt.set(eFrom, eTo);
  };

  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const a0 = at(x, y), a1 = at(x + 1, y), a2 = at(x + 1, y + 1), a3 = at(x, y + 1);
      const mask = (a0 >= level ? 1 : 0) | (a1 >= level ? 2 : 0) | (a2 >= level ? 4 : 0) | (a3 >= level ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      const top = (): [number, Point] => [hEdge(x, y), [clampX(x + 0.5 + interp(a0, a1)), clampY(y + 0.5)]];
      const right = (): [number, Point] => [vEdge(x + 1, y), [clampX(x + 1.5), clampY(y + 0.5 + interp(a1, a2))]];
      const bottom = (): [number, Point] => [hEdge(x, y + 1), [clampX(x + 0.5 + interp(a3, a2)), clampY(y + 1.5)]];
      const left = (): [number, Point] => [vEdge(x, y), [clampX(x + 0.5), clampY(y + 0.5 + interp(a0, a3))]];

      let pairs: Array<[() => [number, Point], () => [number, Point]]>;
      switch (mask) {
        case 1:  pairs = [[top, left]]; break;
        case 2:  pairs = [[right, top]]; break;
        case 3:  pairs = [[right, left]]; break;
        case 4:  pairs = [[bottom, right]]; break;
        case 5: {
          const center = 0.25 * (a0 + a1 + a2 + a3);
          pairs = center >= level ? [[bottom, left], [top, right]] : [[top, left], [bottom, right]];
          break;
        }
        case 6:  pairs = [[bottom, top]]; break;
        case 7:  pairs = [[bottom, left]]; break;
        case 8:  pairs = [[left, bottom]]; break;
        case 9:  pairs = [[top, bottom]]; break;
        case 10: {
          const center = 0.25 * (a0 + a1 + a2 + a3);
          pairs = center >= level ? [[left, top], [right, bottom]] : [[right, top], [left, bottom]];
          break;
        }
        case 11: pairs = [[right, bottom]]; break;
        case 12: pairs = [[left, right]]; break;
        case 13: pairs = [[top, right]]; break;
        case 14: pairs = [[left, top]]; break;
        default: continue;
      }
      for (const [from, to] of pairs) {
        const [ef, pf] = from();
        const [et, pt] = to();
        addSeg(ef, pf, et, pt);
      }
    }
    if (nextEdge.size > maxIsoSegments) {
      throw new Error('候选边缘过于零碎，请减少选区细碎边缘，或改写提取说明后重新生成。');
    }
  }

  const loops: Point[][] = [];
  while (nextEdge.size) {
    const start = nextEdge.keys().next().value!;
    const pts: Point[] = [];
    let cur = start;
    while (true) {
      pts.push(edgePos.get(cur)!);
      const nxt = nextEdge.get(cur);
      if (nxt === undefined) break;
      if (nextEdgeAlt.has(cur)) {
        nextEdge.set(cur, nextEdgeAlt.get(cur)!);
        nextEdgeAlt.delete(cur);
      } else {
        nextEdge.delete(cur);
      }
      cur = nxt;
      if (cur === start) break;
    }
    if (pts.length >= 3) loops.push(pts);
  }
  return loops;
}

function evalCubic(b: Cubic, t: number): Point {
  const u = 1 - t;
  const b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t;
  return [
    b0 * b[0][0] + b1 * b[1][0] + b2 * b[2][0] + b3 * b[3][0],
    b0 * b[0][1] + b1 * b[1][1] + b2 * b[2][1] + b3 * b[3][1],
  ];
}

function evalCubicDeriv(b: Cubic, t: number): Point {
  const u = 1 - t;
  const d0 = sub(b[1], b[0]), d1 = sub(b[2], b[1]), d2 = sub(b[3], b[2]);
  return [
    3 * (u * u * d0[0] + 2 * u * t * d1[0] + t * t * d2[0]),
    3 * (u * u * d0[1] + 2 * u * t * d1[1] + t * t * d2[1]),
  ];
}

function evalCubicDeriv2(b: Cubic, t: number): Point {
  const d0 = sub(sub(b[2], mul(b[1], 2)), mul(b[0], -1));
  const d1 = sub(sub(b[3], mul(b[2], 2)), mul(b[1], -1));
  return [6 * ((1 - t) * d0[0] + t * d1[0]), 6 * ((1 - t) * d0[1] + t * d1[1])];
}

function resampleClosed(pts: Point[], stepPx = 1.5): Point[] {
  const n = pts.length;
  const cum = [0];
  for (let i = 0; i < n; i++) cum.push(cum[i] + length(sub(pts[(i + 1) % n], pts[i])));
  const total = cum[n];
  if (total < stepPx * 4) return pts;
  const count = Math.max(8, Math.round(total / stepPx));
  const spacing = total / count;
  const out: Point[] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = k * spacing;
    while (seg + 1 < n && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (target - cum[seg]) / segLen : 0;
    const a = pts[seg], b = pts[(seg + 1) % n];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function smoothClosed(pts: Point[], iterations: number): Point[] {
  const n = pts.length;
  if (n < 8 || iterations <= 0) return pts;
  const isCorner = new Uint8Array(n);
  for (const w of [2, 4]) {
    const win = Math.min(w, Math.floor(n / 4));
    for (let i = 0; i < n; i++) {
      const v1 = normalize(sub(pts[i], pts[(i - win + n) % n]));
      const v2 = normalize(sub(pts[(i + win) % n], pts[i]));
      if (dot(v1, v2) < 0.45) isCorner[i] = 1;
    }
  }
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    const nxt = new Array<Point>(n);
    for (let i = 0; i < n; i++) {
      if (isCorner[i]) { nxt[i] = cur[i]; continue; }
      const p = cur[(i - 1 + n) % n], c = cur[i], q = cur[(i + 1) % n];
      nxt[i] = [0.25 * p[0] + 0.5 * c[0] + 0.25 * q[0], 0.25 * p[1] + 0.5 * c[1] + 0.25 * q[1]];
    }
    cur = nxt;
  }
  return cur;
}

function findCorners(pts: Point[], angleThresholdCos = 0.55): number[] {
  const n = pts.length;
  if (n < 12) return [];
  const win = Math.min(3, Math.floor(n / 4));
  const scores = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v1 = normalize(sub(pts[i], pts[(i - win + n) % n]));
    const v2 = normalize(sub(pts[(i + win) % n], pts[i]));
    scores[i] = dot(v1, v2);
  }
  const corners: number[] = [];
  for (let i = 0; i < n; i++) {
    if (scores[i] >= angleThresholdCos) continue;
    let isMin = true;
    for (let k = -win; k <= win; k++) {
      if (k === 0) continue;
      const j = (i + k + n) % n;
      if (scores[j] < scores[i] || (scores[j] === scores[i] && j < i)) { isMin = false; break; }
    }
    if (isMin) corners.push(i);
  }
  return corners;
}

function chordLengthParam(pts: Point[]): number[] {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + length(sub(pts[i], pts[i - 1])));
  const total = u[u.length - 1] || 1;
  return u.map(v => v / total);
}

function generateBezier(pts: Point[], u: number[], tHat1: Point, tHat2: Point): Cubic {
  const n = pts.length, p0 = pts[0], p3 = pts[n - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < n; i++) {
    const t = u[i], s = 1 - t;
    const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
    const a1 = mul(tHat1, b1), a2 = mul(tHat2, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(pts[i], add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let alphaL = 0, alphaR = 0;
  if (Math.abs(det) > 1e-9) {
    alphaL = (c11 * x0 - c01 * x1) / det;
    alphaR = (c00 * x1 - c01 * x0) / det;
  }
  const segLen = length(sub(p3, p0));
  const eps = 1e-6 * segLen;
  if (alphaL < eps || alphaR < eps || alphaL > segLen * 2 || alphaR > segLen * 2) {
    const d = segLen / 3;
    return [p0, add(p0, mul(tHat1, d)), add(p3, mul(tHat2, d)), p3];
  }
  return [p0, add(p0, mul(tHat1, alphaL)), add(p3, mul(tHat2, alphaR)), p3];
}

function reparameterize(pts: Point[], u: number[], bez: Cubic): number[] {
  return u.map((t, i) => {
    if (i === 0) return 0;
    if (i === pts.length - 1) return 1;
    const q = evalCubic(bez, t), q1 = evalCubicDeriv(bez, t), q2 = evalCubicDeriv2(bez, t);
    const diff = sub(q, pts[i]);
    const den = dot(q1, q1) + dot(diff, q2);
    if (Math.abs(den) < 1e-9) return t;
    return Math.max(0, Math.min(1, t - dot(diff, q1) / den));
  });
}

function computeMaxError(pts: Point[], bez: Cubic, u: number[]) {
  let maxDist = 0, splitPoint = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const d = dist2(evalCubic(bez, u[i]), pts[i]);
    if (d >= maxDist) { maxDist = d; splitPoint = i; }
  }
  return { maxDist, splitPoint };
}

function fitCubic(pts: Point[], tHat1: Point, tHat2: Point, err2: number, out: Cubic[], depth = 0): void {
  if (pts.length <= 2 || depth >= maxFitDepth) {
    const d = length(sub(pts[pts.length - 1], pts[0])) / 3;
    out.push([pts[0], add(pts[0], mul(tHat1, d)), add(pts[pts.length - 1], mul(tHat2, d)), pts[pts.length - 1]]);
    return;
  }
  let u = chordLengthParam(pts);
  let bez = generateBezier(pts, u, tHat1, tHat2);
  let { maxDist, splitPoint } = computeMaxError(pts, bez, u);
  if (maxDist < err2) { out.push(bez); return; }
  if (maxDist < err2 * 16) {
    for (let it = 0; it < 4; it++) {
      u = reparameterize(pts, u, bez);
      bez = generateBezier(pts, u, tHat1, tHat2);
      ({ maxDist, splitPoint } = computeMaxError(pts, bez, u));
      if (maxDist < err2) { out.push(bez); return; }
    }
  }
  const tCenter = normalize(sub(pts[splitPoint - 1], pts[splitPoint + 1]));
  fitCubic(pts.slice(0, splitPoint + 1), tHat1, tCenter, err2, out, depth + 1);
  fitCubic(pts.slice(splitPoint), mul(tCenter, -1), tHat2, err2, out, depth + 1);
}

const fmt = (p: Point) => `${Number(p[0].toFixed(2))} ${Number(p[1].toFixed(2))}`;

export function fitLoopsToBezier(loops: Point[][], { errorPx = 0.55, smoothPasses = 1 } = {}): string {
  const err2 = errorPx * errorPx;
  return loops.map(rawPts => {
    if (rawPts.length < 6) {
      return rawPts.map((p, i) => `${i ? 'L' : 'M'}${fmt(p)}`).join('') + 'Z';
    }
    const uniform = resampleClosed(rawPts, 1.5);
    const pts = smoothClosed(uniform, smoothPasses);
    const n = pts.length;
    const corners = findCorners(pts, 0.55);
    type Span = { pts: Point[]; smoothStart: boolean; smoothEnd: boolean; startIdx: number; endIdx: number };
    const spans: Span[] = [];
    if (corners.length === 0) {
      const mid = Math.floor(n / 2);
      spans.push({ pts: pts.slice(0, mid + 1), smoothStart: true, smoothEnd: true, startIdx: 0, endIdx: mid });
      spans.push({ pts: [...pts.slice(mid), pts[0]], smoothStart: true, smoothEnd: true, startIdx: mid, endIdx: 0 });
    } else if (corners.length === 1) {
      const a = corners[0], mid = (a + Math.floor(n / 2)) % n;
      const collect = (from: number, to: number) => {
        const list: Point[] = [];
        let idx = from;
        while (true) { list.push(pts[idx]); if (idx === to) break; idx = (idx + 1) % n; }
        return list;
      };
      spans.push({ pts: collect(a, mid), smoothStart: false, smoothEnd: true, startIdx: a, endIdx: mid });
      spans.push({ pts: collect(mid, a), smoothStart: true, smoothEnd: false, startIdx: mid, endIdx: a });
    } else {
      for (let c = 0; c < corners.length; c++) {
        const a = corners[c], b = corners[(c + 1) % corners.length];
        const spanPts: Point[] = [];
        let idx = a;
        while (true) { spanPts.push(pts[idx]); if (idx === b) break; idx = (idx + 1) % n; }
        if (spanPts.length >= 2) spans.push({ pts: spanPts, smoothStart: false, smoothEnd: false, startIdx: a, endIdx: b });
      }
    }
    const beziers: Cubic[] = [];
    for (const span of spans) {
      const sp = span.pts;
      const k = Math.min(3, sp.length - 1);
      const t1 = span.smoothStart
        ? normalize(sub(pts[(span.startIdx + 2) % n], pts[(span.startIdx - 2 + n) % n]))
        : normalize(sub(sp[k], sp[0]));
      const t2 = span.smoothEnd
        ? normalize(sub(pts[(span.endIdx - 2 + n) % n], pts[(span.endIdx + 2) % n]))
        : normalize(sub(sp[sp.length - 1 - k], sp[sp.length - 1]));
      fitCubic(sp, t1, t2, err2, beziers);
    }
    if (!beziers.length) return '';
    return `M${fmt(beziers[0][0])}` + beziers.map(([, c1, c2, p3]) => `C${fmt(c1)} ${fmt(c2)} ${fmt(p3)}`).join('') + 'Z';
  }).join('');
}

export function traceSmoothAlpha(alpha: Buffer, canvas: Canvas,
  { level = 112, errorPx = 0.55, smoothPasses = 1 } = {}): string {
  return fitLoopsToBezier(traceIsoAlpha(alpha, canvas, level), { errorPx, smoothPasses });
}
