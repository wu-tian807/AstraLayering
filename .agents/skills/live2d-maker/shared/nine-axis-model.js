import { warpBatch } from './nine-axis-warp.js';

// Head nine-axis v2: artist-owned warp hierarchy, independent of draw order.
// All grids are expressed in the undeformed canvas coordinate system. A node's
// local shape is evaluated first, then carried through its parent and ancestors.
// Group warps have no texture; parts retain their own local editable mesh.
// An axisSources document keeps independent authors intact. Root corrections
// are evaluated before the part-specific continuous axis mapping; source trees
// are never rendered, resampled into root grids, or treated as editable nodes.
// Each part owns a (cols+1)×(rows+1) control lattice in canvas pixels with
// keyforms on ParamAngleX and, once a pitch step has run, keyformsY on ParamAngleY
// sharing the rest form keyforms["0"]; step05 adds the corners as keyformsXY
// keyed "x,y". The art mesh UV is the regular lattice over bbox.
// Masks follow Cubism clipping: a part with clip {by, invert} is drawn only
// where (or, inverted, only where not) the union of its sources' current alpha
// covers it; a part with role "mask" is never drawn itself, only clips others.
export const HEAD_ROLL_LIMIT = 15;
export const DEFAULT_HEAD_XY_TO_Z = 0.9;
export const DEFAULT_HEAD_COUPLING_CURVE = 0.65;
export const HEAD_SETTLE_EPSILON = 0.01;
export const HEAD_COUPLING_LIMITS = Object.freeze({
  headXYToZ: [0, 1],
  curve: [0.5, 2],
  headXToZ: [-0.3, 0.3],
  lagMs: [0, 150],
});

export function settleHeadZ(current, target, elapsedMs, lagMs) {
  return lagMs <= 0 || Math.abs(target - current) <= HEAD_SETTLE_EPSILON
    ? target
    : current + (target - current) * -Math.expm1(-elapsedMs / lagMs);
}
export const levelNames = { face: '脖子＋脸＋五官', hair: '头发', accessory: '头饰' };

export function validateHeadSecondaryCoupling(coupling) {
  if (!coupling || typeof coupling !== 'object' || Array.isArray(coupling)) {
    throw Error('头部 secondaryCoupling 须为对象');
  }
  const allowed = Object.keys(HEAD_COUPLING_LIMITS);
  if (Object.keys(coupling).some(key => !allowed.includes(key))) {
    throw Error(`头部 secondaryCoupling 仅支持 ${allowed.join('、')}`);
  }
  for (const [key, [min, max]] of Object.entries(HEAD_COUPLING_LIMITS)) {
    const value = coupling[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)) {
      throw Error(`secondaryCoupling.${key} 须在 ${min} 至 ${max}`);
    }
  }
  return coupling;
}

export function validateHeadCouplingDocument(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.version !== 1 || input.kind !== 'head-coupling') {
    throw Error('coupling.json 须为 version 1 且 kind 为 head-coupling');
  }
  const allowed = ['version', 'kind', 'secondaryCoupling', 'reason'];
  if (Object.keys(input).some(key => !allowed.includes(key))) {
    throw Error('coupling.json 包含未知字段');
  }
  const coupling = validateHeadSecondaryCoupling(input.secondaryCoupling);
  for (const key of Object.keys(HEAD_COUPLING_LIMITS)) {
    if (coupling[key] === undefined) throw Error(`coupling.json 的 secondaryCoupling 缺少 ${key}`);
  }
  if (typeof input.reason !== 'string' || !input.reason.trim()) {
    throw Error('coupling.json 须包含非空 reason 说明');
  }
  return {
    version: 1,
    kind: 'head-coupling',
    secondaryCoupling: {
      headXYToZ: coupling.headXYToZ,
      curve: coupling.curve,
      headXToZ: coupling.headXToZ,
      lagMs: coupling.lagMs,
    },
    reason: input.reason.trim(),
  };
}

export function resolveHeadSecondaryCoupling(source) {
  const coupling = source && typeof source === 'object' && 'secondaryCoupling' in source ? source.secondaryCoupling : source;
  return {
    headXYToZ: coupling?.headXYToZ ?? 0,
    curve: coupling?.curve ?? DEFAULT_HEAD_COUPLING_CURVE,
    headXToZ: coupling?.headXToZ ?? 0,
    lagMs: coupling?.lagMs ?? 0,
  };
}

export function validateHeadNineAxis(doc) {
  if (doc?.version !== 2 || doc.kind !== 'head-nine-axis') throw Error('头部九轴数据须为 version 2');
  if (!Array.isArray(doc.deformers)) throw Error('头部九轴数据缺少 deformers 数组');
  if (!Array.isArray(doc.parts) || !doc.parts.length) throw Error('头部九轴数据没有部件');
  if (!Array.isArray(doc.levels) || !doc.levels.length) throw Error('头部九轴数据没有预览层级');
  if (doc.secondaryCoupling !== undefined) validateHeadSecondaryCoupling(doc.secondaryCoupling);
  const ids = new Set();
  const partIds = new Set(doc.parts.map(p => p.id));
  if (doc.headRoll !== undefined) {
    const { pivot, parts } = doc.headRoll ?? {};
    const z = Array.isArray(doc.parameters) && doc.parameters.find(p => p?.id === 'ParamAngleZ');
    if (!Array.isArray(pivot) || pivot.length !== 2 || !pivot.every(Number.isFinite) ||
        !Array.isArray(parts) || !parts.length || new Set(parts).size !== parts.length ||
        parts.some(id => !partIds.has(id) || /^neck(?:\/|$)/.test(id)) ||
        !Number.isFinite(z?.max) || z.max <= 0 || z.max > HEAD_ROLL_LIMIT || z.min !== -z.max) {
      throw Error(`头部 Z 轴需要有效的转轴中心、随动部件及不超过 ±${HEAD_ROLL_LIMIT}° 的对称范围`);
    }
  }
  for (const p of nodes(doc)) {
    if (typeof p.id !== 'string' || ids.has(p.id)) throw Error('部件编号无效或重复：' + p.id);
    ids.add(p.id);
    if (!levelNames[p.level]) throw Error(p.id + '：未知层级 ' + p.level);
    if (partIds.has(p.id) && !(p.uuid || p.material === 'transparent') && !/^layers\/[\w-]+\.png$/.test(p.texture)) throw Error(p.id + '：贴图路径无效');
    if (!Number.isInteger(p.cols) || !Number.isInteger(p.rows) || p.cols < 1 || p.rows < 1) throw Error(p.id + '：网格尺寸无效');
    if (!Array.isArray(p.bbox) || p.bbox.length !== 4 || !(p.bbox[2] > p.bbox[0] && p.bbox[3] > p.bbox[1])) throw Error(p.id + '：网格范围无效');
    if (partIds.has(p.id) && (!Array.isArray(p.textureBounds) || p.textureBounds.length !== 4 || !p.textureBounds.every(Number.isFinite) || p.textureBounds[2] <= 0 || p.textureBounds[3] <= 0)) throw Error(p.id + '：贴图范围无效');
    if (!p.bbox.every(Number.isFinite)) throw Error(p.id + '：网格范围须为有限数字');
    if (p.interpolation !== undefined && !['linear', 'smooth'].includes(p.interpolation)) throw Error(p.id + '：interpolation 须为 linear 或 smooth');
    if (p.parameterInterpolation?.x !== undefined && !['linear', 'ellipse'].includes(p.parameterInterpolation.x)) throw Error(p.id + '：X 插值须为 linear 或 ellipse');
    const count = (p.cols + 1) * (p.rows + 1);
    if (!Object.keys(p.keyforms ?? {}).includes('0')) throw Error(p.id + '：缺少静止关键形');
    for (const [forms, name] of [[p.keyforms, 'X'], [p.keyformsY ?? {}, 'Y'], [p.keyformsXY ?? {}, '斜向']]) for (const k of Object.keys(forms)) {
      if (!(name === '斜向' ? k.split(',').length === 2 && k.split(',').every(v => v && Number.isFinite(Number(v))) : Number.isFinite(Number(k)))) throw Error(`${p.id}：${name} 关键形参数无效 ${k}`);
      const pts = forms[k];
      if (!Array.isArray(pts) || pts.length !== count || pts.some(q => !Array.isArray(q) || q.length !== 2 || !q.every(Number.isFinite)))
        throw Error(`${p.id}：${name} 关键形 ${k} 需要 ${count} 个控制点`);
    }
  }
  const parents = new Map(doc.deformers.map(p => [p.id, p]));
  const byId = new Map(nodes(doc).map(p=>[p.id,p]));
  for (const p of nodes(doc)) {
    if (p.mirror !== undefined && (!byId.has(p.mirror) || p.mirror===p.id || partIds.has(p.id)!==partIds.has(p.mirror) || byId.get(p.mirror).mirror!==p.id)) throw Error(p.id+'：mirror 必须与同类节点互相配对');
    const chain = new Set([p.id]); let next = p.parent;
    while (next !== undefined && next !== null) {
      if (!parents.has(next)) throw Error(p.id + '：父变形器不存在 ' + next);
      if (chain.has(next)) throw Error(p.id + '：父子变形器存在循环 ' + next);
      chain.add(next); next = parents.get(next).parent;
    }
    if (p.parameterInterpolation?.x === 'ellipse' && (keyValues(p).length !== 3 || keyValues(p)[1] !== 0)) throw Error(p.id + '：ellipse 需要负值、0、正值三个 X 关键形；增加中间形前改为 linear');
    if (/^neck(?:\/|$)/.test(p.id)) {
      if (p.parent) throw Error(p.id + '：脖子必须保持固定，不能挂到头部变形器');
      const rest = p.keyforms['0'];
      for (const forms of [p.keyforms, p.keyformsY ?? {}, p.keyformsXY ?? {}]) for (const points of Object.values(forms))
        if (points.some((q, i) => Math.abs(q[0] - rest[i][0]) > 1e-5 || Math.abs(q[1] - rest[i][1]) > 1e-5)) throw Error(p.id + '：脖子不能跟随转头移动、拉斜或拉长；修正脸与固定脖子的连接');
    }
  }
  for (const p of doc.parts) {
    if (p.role !== undefined && p.role !== 'mask') throw Error(p.id + '：未知角色 ' + p.role);
    if (p.shadow !== undefined) {
      const s = p.shadow;
      if (!s) throw Error(p.id + '：阴影需要投射者和接收者');
      for (const key of ['casters','receivers']) if (!Array.isArray(s[key]) || !s[key].length || s[key].some(id => !partIds.has(id) || id === p.id))
        throw Error(p.id + '：阴影的投射者和接收者必须是已有贴图部件');
      if (s.casters.some(id => doc.parts.find(q => q.id === id).shadow)) throw Error(p.id + '：阴影不能作为另一阴影的投射者');
      if (!p.clip || !Array.isArray(p.clip.by) || p.clip.invert || p.clip.by.length !== s.receivers.length || s.receivers.some(id => !p.clip.by.includes(id)))
        throw Error(p.id + '：阴影须裁切到当前接收部件');
    }
    if (p.clip === undefined) continue;
    const by = p.clip?.by;
    if (!Array.isArray(by) || !by.length || by.some(id => !partIds.has(id) || id === p.id)) throw Error(p.id + '：裁切来源无效：须为其他贴图部件，组级 Warp 没有蒙版像素');
    if (p.clip.invert !== undefined && typeof p.clip.invert !== 'boolean') throw Error(p.id + '：裁切反转须为布尔值');
  }
  for (const l of doc.levels) if (!Array.isArray(l.includes) || l.includes.some(x => !levelNames[x])) throw Error('预览层级无效：' + l.id);
  if (doc.axisSources !== undefined) {
    if (!Array.isArray(doc.axisSources) || doc.axisSources.length !== 3) throw Error('axisSources 须包含完整 x/up/down 三份独立作者');
    const axes = new Set(), parts = new Map(doc.parts.map(p => [p.id, p]));
    let originalIds;
    for (const source of doc.axisSources) {
      if (!source || !['x', 'up', 'down'].includes(source.axis) || axes.has(source.axis)) throw Error('axisSources 方向无效或重复');
      axes.add(source.axis);
      if (!source.doc || Object.hasOwn(source.doc, 'axisSources')) throw Error('axisSources 不允许递归源作者');
      validateHeadNineAxis(source.doc);
      originalIds ??= new Set(source.doc.parts.map(p => p.id));
      if (source.doc.parts.length !== originalIds.size || source.doc.parts.some(p => !originalIds.has(p.id))) throw Error(source.axis + '：三份源部件集合须一致');
      for (const p of source.doc.parts) {
        const root = parts.get(p.id);
        if (!root || ['textureBounds', 'bbox', 'cols', 'rows', ...(p.uuid || root.uuid ? [] : ['texture'])].some(k => JSON.stringify(p[k]) !== JSON.stringify(root[k])))
          throw Error(source.axis + '/' + p.id + '：原图层、贴图范围或 UV 网格不一致');
        if (p.keyforms['0'].some((q, i) => q.some((v, k) => Math.abs(v - root.keyforms['0'][i][k]) > 1e-5)))
          throw Error(source.axis + '/' + p.id + '：原形不一致');
        const rest = lattice(root), neutral = evaluatePoints(source.doc, p, 0, 0, 2), samples = refine(rest, root.cols, root.rows, 2);
        if (root.keyforms['0'].some((q, i) => q.some((v, k) => Math.abs(v - rest[i * 2 + k]) > 1e-5)) || neutral.some((v, i) => Math.abs(v - samples[i]) > 1e-5))
          throw Error(source.axis + '/' + p.id + '：共同中性原形或源父链静止姿态已改变');
      }
      const geometrySource = doc.source?.geometryDocument ? { document: doc.source.geometryDocument } : doc.source;
      if (JSON.stringify(source.doc.source) !== JSON.stringify(geometrySource)) throw Error(source.axis + '：共同中性输入 source 不一致');
      for (const k of ['canvas', 'view', 'axis']) if (JSON.stringify(source.doc[k]) !== JSON.stringify(doc[k])) throw Error(source.axis + '：共同中性输入 ' + k + ' 不一致');
      // Source docs are protected snapshots. Drop any previously prepared
      // mapping when an explicit validation occurs, including after reopening.
      sourceMappings.delete(source.doc);
    }
  }
  return doc;
}

// One parameter's forms: X is keyforms; Y is keyformsY plus the shared rest form.
export const axisForms = (part, axis = 'x') => axis === 'x' ? part.keyforms : { '0': part.keyforms['0'], ...part.keyformsY };
export const keyValues = (part, axis = 'x') => Object.keys(axisForms(part, axis)).map(Number).sort((a, b) => a - b);

// Preview readiness follows the delivered single axes. Diagonal keyforms are
// optional refinements: gridForm composes X/Y offsets where no XY form exists.
// Static local nodes inherit their ancestors' motion. Each displayed level
// needs an authored carrier; only contributors to an axis need its forms.
export function nineAxisCapabilities(doc, allowPlane = true) {
  const all = nodes(doc), form = (n, field, key) => {
    const p = n[field]?.[String(key)];
    return Array.isArray(p) && p.length === (n.cols + 1) * (n.rows + 1) && p.every(q => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));
  };
  const byId = new Map(all.map(n => [n.id,n]));
  const inheritedForm = (node, field, key) => {
    const visited = new Set();
    for (let current = node; current && !visited.has(current.id); current = byId.get(current.parent)) {
      visited.add(current.id);
      if (Object.hasOwn(current[field] ?? {}, String(key))) return form(current, field, key);
    }
    return false;
  };
  const scopes = [...new Set(all.map(n => n.level))].map(level => {
    const scope = new Set(all.filter(n => n.level === level));
    for (const n of scope) if (byId.has(n.parent)) scope.add(byId.get(n.parent));
    return [...scope];
  });
  const contributors = (scope, field) => scope.filter(n => Object.keys(n[field] ?? {}).some(key => key !== '0'));
  const complete = (field, keys) => scopes.length > 0 && scopes.every(scope => {
    const authored = contributors(scope,field);
    // Sparse local corrections inherit the carrier's available directions;
    // an explicitly malformed form still fails instead of being inherited.
    return authored.length > 0 && authored.every(n => keys.every(key => inheritedForm(n,field,key)));
  });
  const axis = (id, field) => {
    const keys = [...new Set([0, ...doc.parameters?.find(p => p.id === id && !p.status)?.keys?.filter(k =>
      Number.isFinite(k) && (k === 0 || complete(field,[k]))) ?? []])].sort((a, b) => a - b);
    return { keys, min: keys[0], max: keys.at(-1) };
  };
  const x = axis('ParamAngleX', 'keyforms'), y = axis('ParamAngleY', 'keyformsY');
  const cornerKeys = [x.min, x.max].flatMap(a => [y.min, y.max].map(b => `${a},${b}`));
  const plane = allowPlane && all.length > 0 && x.min < 0 && x.max > 0 && y.min < 0 && y.max > 0
    && all.every(n => Object.keys(n.keyformsXY ?? {}).every(key => form(n, 'keyformsXY', key)));
  const region = plane ? 'plane' : y.min < 0 && y.max > 0 ? 'cross' : y.max > 0 ? 'horizontal-plus-positive-y' : y.min < 0 ? 'horizontal-plus-negative-y' : 'horizontal';
  return { x, y, plane, region, cornerKeys: plane ? cornerKeys : [] };
}

// The neighbouring keys of a value and its fraction between them; values
// outside the keys hold the end key.
export function span(keys, value) {
  if (value <= keys[0]) return [keys[0], keys[0], 0];
  if (value >= keys.at(-1)) return [keys.at(-1), keys.at(-1), 0];
  const i = keys.findIndex((k, n) => value >= k && value <= keys[n + 1]);
  return [keys[i], keys[i + 1], (value - keys[i]) / (keys[i + 1] - keys[i])];
}
// The form at a grid point of the keys: an axis keyform, a corner, or, for a
// corner not made yet, the X and Y offsets from the rest form added up.
function gridForm(part, x, y) {
  if (!y) return part.keyforms[String(x)];
  const Y = part.keyformsY[String(y)];
  if (!x) return Y;
  const corner = part.keyformsXY?.[`${x},${y}`];
  if (corner) return corner;
  const X = part.keyforms[String(x)], R = part.keyforms['0'];
  return X.map((q, i) => [q[0] + Y[i][0] - R[i][0], q[1] + Y[i][1] - R[i][1]]);
}
// Bilinear blend over the 3×3 grid of keyforms, as Cubism blends two parameters.
export function keyformAt(part, x, y = 0, out = new Float32Array((part.cols + 1) * (part.rows + 1) * 2)) {
  const [x0, x1, s] = span(keyValues(part), x), [y0, y1, t] = part.keyformsY ? span(keyValues(part, 'y'), y) : [0, 0, 0];
  const A = gridForm(part, x0, y0), B = gridForm(part, x1, y0), C = gridForm(part, x0, y1), D = gridForm(part, x1, y1);
  if (part.parameterInterpolation?.x === 'ellipse') {
    const keys = keyValues(part), value = Math.max(-1, Math.min(1, x / (x < 0 ? -keys[0] : keys[2]))), theta = value * Math.PI / 2;
    const rows = [y0, y1].map(Y => keys.map(X => gridForm(part, X, Y)));
    const cos = Math.cos(theta), sin = Math.sin(theta);
    const ellipse = (forms, i, k) => { const [L, M, R] = forms, c = (L[i][k] + R[i][k]) / 2; return c + (M[i][k] - c) * cos + (R[i][k] - L[i][k]) / 2 * sin; };
    for (let i = 0; i < A.length; i++) for (const k of [0, 1]) out[i * 2 + k] = ellipse(rows[0], i, k) * (1 - t) + ellipse(rows[1], i, k) * t;
  } else for (let i = 0; i < A.length; i++) for (const k of [0, 1])
      out[i * 2 + k] = (A[i][k] * (1 - s) + B[i][k] * s) * (1 - t) + (C[i][k] * (1 - s) + D[i][k] * s) * t;
  return out;
}

export const nodes = doc => [...doc.deformers, ...doc.parts];
export function kraReferences(document) {
  const doc = structuredClone(document);
  const strip = value => {
    for (const part of value.parts ?? []) if (part.uuid || part.material === 'transparent') {
      delete part.texture;
      delete part.opacity;
      delete part.blendMode;
      delete part.drawOrder;
      if (part.shadow) part.shadow = { casters: part.shadow.casters, receivers: part.shadow.receivers };
    }
    for (const axis of value.axisSources ?? []) strip(axis.doc);
  };
  strip(doc); return doc;
}
export function descendants(doc, id) {
  const found = new Set([id]);
  for (let changed = true; changed;) { changed = false; for (const n of nodes(doc)) if (found.has(n.parent) && !found.has(n.id)) { found.add(n.id); changed = true; } }
  return found;
}

// Interpolate displacement rather than absolute position, so rest grids and
// points outside a parent's rectangle retain identity. Smooth uses a tensor
// cubic curve through the authored handles; rendering subdivisions are separate.
const cubic = (a, b, c, d, t) => b + .5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
export function warpPoint(part, points, x, y) {
  const [x0, y0, x1, y1] = part.bbox, { cols, rows } = part;
  const u = Math.max(0, Math.min(cols, (x - x0) / (x1 - x0) * cols)), v = Math.max(0, Math.min(rows, (y - y0) / (y1 - y0) * rows));
  const i = Math.min(cols - 1, Math.floor(u)), j = Math.min(rows - 1, Math.floor(v)), s = u - i, t = v - j;
  const at = (I, J, k) => {
    // Linear extrapolation of edge handles preserves an affine transform at edges.
    const a = Math.max(0, Math.min(cols, I)), b = Math.max(0, Math.min(rows, J));
    const value = (C, R) => points[(R * (cols + 1) + C) * 2 + k] - (k ? y0 + (y1 - y0) * R / rows : x0 + (x1 - x0) * C / cols);
    let q = value(a, b);
    if (I !== a) q += (I - a) * (a === 0 ? value(1, b) - q : q - value(cols - 1, b));
    if (J !== b) q += (J - b) * (b === 0 ? value(a, 1) - value(a, b) : value(a, b) - value(a, rows - 1));
    return q;
  };
  const displacement = k => {
    if (part.interpolation !== 'smooth') return (at(i, j, k) * (1 - s) + at(i + 1, j, k) * s) * (1 - t) + (at(i, j + 1, k) * (1 - s) + at(i + 1, j + 1, k) * s) * t;
    const row = J => cubic(at(i - 1, J, k), at(i, J, k), at(i + 1, J, k), at(i + 2, J, k), s);
    return cubic(row(j - 1), row(j), row(j + 1), row(j + 2), t);
  };
  return [x + displacement(0), y + displacement(1)];
}
export function inversePoint(transform, x, y, label = '变形') {
  // Keep the fast Newton path. If an edge's change of derivative causes a
  // cycle, restart with backtracking rather than accepting a larger residual.
  for (const backtrack of [false, true]) {
    let px = x, py = y;
    for (let i = 0; i < (backtrack ? 80 : 30); i++) {
      const q = transform(px, py), dx = q[0] - x, dy = q[1] - y, error = Math.hypot(dx, dy);
      if (!Number.isFinite(error)) break;
      const h = .01, a = transform(px + h, py), b = transform(px, py + h);
      const ax = (a[0] - q[0]) / h, ay = (a[1] - q[1]) / h, bx = (b[0] - q[0]) / h, by = (b[1] - q[1]) / h, det = ax * by - bx * ay;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-8) break;
      if (error < 1e-5) { if (det > 0) return [px, py]; break; }
      const stepX = (by * dx - bx * dy) / det, stepY = (ax * dy - ay * dx) / det;
      if (!backtrack) { px -= stepX; py -= stepY; continue; }
      let accepted = false;
      for (let step = 1; step >= 1 / 32768; step /= 2) {
        const nx = px - step * stepX, ny = py - step * stepY, next = transform(nx, ny);
        if (Math.hypot(next[0] - x, next[1] - y) < error) { px = nx; py = ny; accepted = true; break; }
      }
      if (!accepted) break;
    }
  }
  throw Error(label + '：无法反解父级变形；先修正折叠或过度压缩的网格');
}
export function inverseWarpPoint(part, points, x, y) {
  return inversePoint((px, py) => warpPoint(part, points, px, py), x, y, part.id);
}

// Float32 control storage must not add a second rounding displacement when an
// identity root carries a source's original function. Detect identity once per
// prepared grid (also important for neutral groups with fractional spacing).
function preparedWarp(node, points, roundRest = Math.fround) {
  const [x0, y0, x1, y1] = node.bbox;
  let identity = true;
  for (let j = 0; j <= node.rows && identity; j++) for (let i = 0; i <= node.cols; i++) {
    const k = (j * (node.cols + 1) + i) * 2;
    if (points[k] !== roundRest(x0 + (x1 - x0) * i / node.cols) || points[k + 1] !== roundRest(y0 + (y1 - y0) * j / node.rows)) { identity = false; break; }
  }
  if (identity) return [node, points, true];
  // Pose-dependent displacement, including the same linear edge handles as
  // warpPoint. Prepare it once, rather than subtracting the rest lattice and
  // allocating interpolation closures for every rendered vertex.
  const { cols, rows } = node, stride = (cols + 1) * 2;
  const delta = new Float64Array(points.length);
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const k = j * stride + i * 2;
    delta[k] = points[k] - (x0 + (x1 - x0) * i / cols);
    delta[k + 1] = points[k + 1] - (y0 + (y1 - y0) * j / rows);
  }
  const padded = new Float64Array((cols + 3) * (rows + 3) * 2);
  for (let j = -1; j <= rows + 1; j++) for (let i = -1; i <= cols + 1; i++) {
    const a = Math.max(0, Math.min(cols, i)), b = Math.max(0, Math.min(rows, j)), source = b * stride + a * 2;
    const target = ((j + 1) * (cols + 3) + i + 1) * 2;
    for (let k = 0; k < 2; k++) {
      let q = delta[source + k];
      if (i !== a) q += (i - a) * (a === 0 ? delta[source + 2 + k] - q : q - delta[source - 2 + k]);
      if (j !== b) q += (j - b) * (b === 0 ? delta[source + stride + k] - delta[source + k] : delta[source + k] - delta[source - stride + k]);
      padded[target + k] = q;
    }
  }
  let curves;
  if (node.interpolation === 'smooth') {
    curves = new Float64Array(cols * (rows + 3) * 8);
    for (let j = 0; j < rows + 3; j++) for (let i = 0; i < cols; i++) for (let k = 0; k < 2; k++) {
      const source = (j * (cols + 3) + i) * 2 + k, target = (j * cols + i) * 8 + k * 4;
      const a = padded[source], b = padded[source + 2], c = padded[source + 4], d = padded[source + 6];
      curves[target] = b; curves[target + 1] = c - a;
      curves[target + 2] = 2 * a - 5 * b + 4 * c - d;
      curves[target + 3] = 3 * (b - c) + d - a;
    }
  }
  return [node, points, false, padded, curves];
}
function carryWarp(warp, point) {
  if (warp[2]) return;
  const node = warp[0], data = warp[3], [x0, y0, x1, y1] = node.bbox, { cols, rows } = node;
  const u = Math.max(0, Math.min(cols, (point[0] - x0) / (x1 - x0) * cols));
  const v = Math.max(0, Math.min(rows, (point[1] - y0) / (y1 - y0) * rows));
  const i = Math.min(cols - 1, Math.floor(u)), j = Math.min(rows - 1, Math.floor(v)), s = u - i, t = v - j;
  const stride = (cols + 3) * 2;
  if (node.interpolation === 'smooth') {
    const curves = warp[4], start = (j * cols + i) * 8, step = cols * 8;
    for (let k = 0; k < 2; k++) {
      const a = start + k * 4, b = a + step, c = b + step, d = c + step;
      point[k] += cubic(
        curves[a] + .5 * s * (curves[a + 1] + s * (curves[a + 2] + s * curves[a + 3])),
        curves[b] + .5 * s * (curves[b + 1] + s * (curves[b + 2] + s * curves[b + 3])),
        curves[c] + .5 * s * (curves[c + 1] + s * (curves[c + 2] + s * curves[c + 3])),
        curves[d] + .5 * s * (curves[d + 1] + s * (curves[d + 2] + s * curves[d + 3])), t);
    }
  } else {
    const start = (j + 1) * stride + (i + 1) * 2;
    for (let k = 0; k < 2; k++) {
      const a = start + k, b = a + stride;
      point[k] += (data[a] * (1 - s) + data[a + 2] * s) * (1 - t) + (data[b] * (1 - s) + data[b + 2] * s) * t;
    }
  }
}
const carryInto = (chain, point) => { for (let i = 0; i < chain.length; i++) carryWarp(chain[i], point); };
function prepareNodes(x, y) {
  const cache = new Map();
  return node => {
    let warp = cache.get(node);
    if (!warp) { warp = preparedWarp(node, keyformAt(node, x, y)); cache.set(node, warp); }
    return warp;
  };
}
function parentChain(doc, node, x, y, byId = new Map(doc.deformers.map(n => [n.id, n])), prepared) {
  const chain = [];
  for (let id = node.parent; id; id = byId.get(id).parent) {
    const p = byId.get(id); chain.push(prepared ? prepared(p) : preparedWarp(p, keyformAt(p, x, y)));
  }
  return chain;
}
const carry = (chain, px, py) => {
  const point = [px, py];
  carryInto(chain, point);
  return point;
};

// One angle entry per protected source doc, not one Map/chain per vertex.
// Mutable root corrections are prepared afresh for every evaluation/edit.
const sourceMappings = new WeakMap();
function sourceMapping(doc, x, y) {
  const old = sourceMappings.get(doc);
  if (old?.x === x && old?.y === y) return old.parts;
  const byId = new Map(doc.deformers.map(n => [n.id, n])), prepared = prepareNodes(x, y);
  const parts = new Map(doc.parts.map(p => [p.id, [prepared(p), ...parentChain(doc, p, x, y, byId, prepared)]]));
  sourceMappings.set(doc, { x, y, parts });
  return parts;
}
function axisChains(doc, node, x, y) {
  // Each original leaf enters its independent axis mapping once, before the
  // current author groups. Those groups act on the resulting canvas image.
  const partId = node.id;
  if (!doc.axisSources || (!x && !y) || !doc.parts.some(p => p.id === partId)) return;
  const X = x ? sourceMapping(doc.axisSources.find(s => s.axis === 'x').doc, x, 0).get(partId) : undefined;
  const Y = y ? sourceMapping(doc.axisSources.find(s => s.axis === (y > 0 ? 'up' : 'down')).doc, 0, y).get(partId) : undefined;
  // New root-only artwork (e.g. a later jaw mask) has no original source map.
  // It follows its authored root chain once; never borrow the face's source T.
  if (!X && !Y) return;
  return [X, Y];
}
function axisMapping(doc, node, x, y) {
  const axes = axisChains(doc, node, x, y);
  if (!axes) return;
  const [X, Y] = axes;
  if (!X) return (px, py) => carry(Y, px, py);
  if (!Y) return (px, py) => carry(X, px, py);
  return (px, py) => {
    const a = carry(X, px, py), b = carry(Y, px, py);
    return [a[0] + b[0] - px, a[1] + b[1] - py];
  };
}
export function axisPoint(doc, node, x, y, px, py) {
  const base = axisMapping(doc, node, x, y);
  return base ? base(px, py) : [px, py];
}
function parentTransform(doc, node, x, y) {
  const chain = parentChain(doc, node, x, y), base = axisMapping(doc, node, x, y);
  return (px, py, inverse = false) => {
    if (inverse) {
      for (let i = chain.length - 1; i >= 0; i--) if (!chain[i][2]) [px, py] = inverseWarpPoint(chain[i][0], chain[i][1], px, py);
      if (base) [px, py] = inversePoint(base, px, py, node.id + ' axisSources');
    } else {
      if (base) [px, py] = base(px, py);
      [px, py] = carry(chain, px, py);
    }
    return [px, py];
  };
}
export function parentPoint(doc, node, x, y, px, py, inverse = false) {
  return parentTransform(doc, node, x, y)(px, py, inverse);
}
export function headRollLimit(doc) {
  return doc?.headRoll ? doc.parameters?.find(p => p.id === 'ParamAngleZ')?.max ?? 0 : 0;
}

export function hasHeadSecondaryCoupling(doc, coupling) {
  const { headXYToZ, headXToZ } = resolveHeadSecondaryCoupling(coupling ?? doc);
  return (headXYToZ > 0 || Math.abs(headXToZ) > 0) && headRollLimit(doc) > 0;
}

function headPoseRanges(doc) {
  const capabilities = doc && nineAxisCapabilities(doc);
  const range = (axis, id) => {
    if (capabilities && capabilities[axis].min < capabilities[axis].max) return capabilities[axis];
    const parameter = doc?.parameters?.find(p => p.id === id);
    return {
      min: Number.isFinite(parameter?.min) ? Math.min(0, parameter.min) : 0,
      max: Number.isFinite(parameter?.max) ? Math.max(0, parameter.max) : 0,
    };
  };
  const roll = headRollLimit(doc);
  return { x: range('x', 'ParamAngleX'), y: range('y', 'ParamAngleY'), z: { min: -roll, max: roll } };
}

export function evaluateHeadCoupledPose(doc, input = {}, options = {}) {
  const { x: rangeX, y: rangeY, z: rangeZ } = options.ranges ?? headPoseRanges(doc);
  const resolved = resolveHeadSecondaryCoupling(options.coupling ?? doc);
  const enabled = options.secondaryCoupling !== false;
  const gain = enabled ? (options.headXYToZ ?? resolved.headXYToZ) : 0;
  const curve = options.curve ?? resolved.curve;
  const xGain = enabled ? (options.headXToZ ?? resolved.headXToZ) : 0;
  const clamp = (value, { min, max }) => Math.max(min, Math.min(max, value));
  const reach = (value, range) => value < 0 ? -range.min : range.max;
  const norm = (value, range) => reach(value, range) > 0 ? value / reach(value, range) : 0;
  const x = clamp(input.x ?? 0, rangeX), y = clamp(input.y ?? 0, rangeY);
  const nx = norm(x, rangeX), ny = norm(y, rangeY);
  const product = -nx * ny;
  const xyContribution = (product ? Math.sign(product) * Math.abs(product) ** curve : 0) * gain;
  const xContribution = nx * xGain;
  const contribution = Math.max(-1, Math.min(1, xyContribution + xContribution));
  const inducedZ = rangeZ.min < rangeZ.max ? contribution * reach(contribution, rangeZ) || 0 : 0;
  return { x, y, z: clamp((input.z ?? 0) + inducedZ, rangeZ), inducedZ };
}

export function deformPoints(doc, node, samples, x, y, out = new Float32Array(samples.length)) {
  const local = preparedWarp(node, keyformAt(node, x, y)), chain = parentChain(doc, node, x, y), axes = axisChains(doc, node, x, y);
  return deformPrepared(local, chain, axes, samples, out);
}
// One synchronous pose snapshot. Callers making edits create a fresh evaluator;
// only protected independent source mappings persist between frames.
export function createPointDeformer(doc, x, y) {
  const sources = doc.axisSources && new Map(doc.axisSources.map(s => [s.axis, s.doc]));
  const X = x && sources ? sourceMapping(sources.get('x'), x, 0) : null;
  const Y = y && sources ? sourceMapping(sources.get(y > 0 ? 'up' : 'down'), 0, y) : null;
  const parts = sources ? new Set(doc.parts.map(p => p.id)) : null;
  return createGridDeformer(doc, node => keyformAt(node, x, y), { independentAxes: node => {
    if (!parts?.has(node.id)) return;
    const ax = X?.get(node.id), ay = Y?.get(node.id);
    if (ax || ay) return [ax, ay];
  } });
}

export function createGridDeformer(doc, formAt, { independentAxes, roundRest } = {}) {
  const byId = new Map(doc.deformers.map(node => [node.id, node])), grids = new Map(), chains = new Map();
  const prepared = node => {
    let grid = grids.get(node);
    if (!grid) { grid = preparedWarp(node, formAt(node), roundRest); grids.set(node, grid); }
    return grid;
  };
  return (node, samples, out = new Float32Array(samples.length)) => {
    let chain = chains.get(node);
    if (!chain) { chain = parentChain(doc, node, 0, 0, byId, prepared); chains.set(node, chain); }
    return deformPrepared(prepared(node), chain, independentAxes?.(node), samples, out);
  };
}
function deformPrepared(local, chain, axes, samples, out) {
  // Bulk meshes keep the same f64 operations in a tight native loop. Tiny
  // control grids avoid copying through the bulk scratch arena.
  if (samples.length >= 256) return warpBatch(local, chain, axes, samples, out);
  const point = [0, 0], other = [0, 0], X = axes?.[0], Y = axes?.[1];
  for (let i = 0; i < samples.length; i += 2) {
    point[0] = samples[i]; point[1] = samples[i + 1];
    carryWarp(local, point);
    if (axes) {
      if (X && Y) {
        const px = point[0], py = point[1]; other[0] = px; other[1] = py;
        carryInto(X, point); carryInto(Y, other);
        point[0] = point[0] + other[0] - px; point[1] = point[1] + other[1] - py;
      } else carryInto(X ?? Y, point);
    }
    carryInto(chain, point);
    out[i] = point[0]; out[i + 1] = point[1];
  }
  return out;
}
export function evaluatePoints(doc, node, x, y = 0, subdivision = 1, z = 0) {
  const samples = refine(lattice(node), node.cols, node.rows, subdivision);
  return rollEvaluatedPoints(doc, node, deformPoints(doc, node, samples, x, y), z);
}

// Roll the final X/Y pose around the neck contact without changing the input.
export function rollEvaluatedPoints(doc, node, points, z) {
  if (!z || !Number.isFinite(z) || !doc.headRoll?.parts.includes(node.id)) return points;
  const [cx, cy] = doc.headRoll.pivot, limit = headRollLimit(doc);
  const angle = Math.max(-limit, Math.min(limit, z)) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle), out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 2) {
    const dx = points[i] - cx, dy = points[i + 1] - cy;
    out[i] = cx + cos * dx - sin * dy;
    out[i + 1] = cy + sin * dx + cos * dy;
  }
  return out;
}

// Reparenting retains each existing keyed shape in canvas space. It does not
// invent grouping or silently reset an already authored child deformation.
export function reparent(doc, ids, parent) {
  const byId = new Map(nodes(doc).map(n => [n.id, n]));
  if (parent && !doc.deformers.some(n => n.id === parent)) throw Error('父变形器不存在：' + parent);
  if (new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) throw Error('改挂的部件或变形器编号无效');
  for (const id of ids) if (parent && descendants(doc, id).has(parent)) throw Error(id + '：改挂会造成父子循环');
  if (ids.some(id => ids.some(other => other !== id && descendants(doc, other).has(id)))) throw Error('一次改挂不能同时选中祖先和它的子级');
  const forms = n => [['keyforms', n.keyforms], ['keyformsY', n.keyformsY ?? {}], ['keyformsXY', n.keyformsXY ?? {}]];
  const before = ids.map(id => {
    const n = byId.get(id), snapshots = [];
    for (const [field, keys] of forms(n)) for (const key of Object.keys(keys)) {
      const [x, y] = field === 'keyforms' ? [Number(key), 0] : field === 'keyformsY' ? [0, Number(key)] : key.split(',').map(Number);
      snapshots.push({ field, key, x, y, points: keys[key].map(([px, py]) => parentPoint(doc, n, x, y, px, py)) });
    }
    return { n, snapshots };
  });
  for (const { n, snapshots } of before) {
    if (parent) n.parent = parent; else delete n.parent;
    for (const { field, key, x, y, points } of snapshots) n[field][key] = points.map(([px, py]) => parentPoint(doc, n, x, y, px, py, true));
  }
}
export function checkWarpGeometry(node) {
  const forms = [...Object.values(node.keyforms), ...Object.values(node.keyformsY ?? {}), ...Object.values(node.keyformsXY ?? {})];
  for (const pts of forms) for (let j = 0; j < node.rows; j++) for (let i = 0; i < node.cols; i++) {
    const a = pts[j * (node.cols + 1) + i], b = pts[j * (node.cols + 1) + i + 1], c = pts[(j + 1) * (node.cols + 1) + i], d = pts[(j + 1) * (node.cols + 1) + i + 1];
    const cross = (A, B, C) => (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    if (cross(a, b, c) <= 1e-6 || cross(b, d, c) <= 1e-6) throw Error(`${node.id}：第 ${j} 行第 ${i} 列网格折叠或面积为零`);
  }
}

export function lattice(part) {
  const [x0, y0, x1, y1] = part.bbox, out = new Float32Array((part.cols + 1) * (part.rows + 1) * 2);
  for (let j = 0; j <= part.rows; j++) for (let i = 0; i <= part.cols; i++) {
    const k = (j * (part.cols + 1) + i) * 2;
    out[k] = x0 + (x1 - x0) * i / part.cols; out[k + 1] = y0 + (y1 - y0) * j / part.rows;
  }
  return out;
}

// Bilinear refinement of a control lattice: the art mesh follows the warp
// inside each cell, as a Cubism warp deformer does.
export function refine(points, cols, rows, n, out, vertical = n) {
  const C = cols * n, R = rows * vertical;
  out ??= new Float32Array((C + 1) * (R + 1) * 2);
  for (let J = 0; J <= R; J++) for (let I = 0; I <= C; I++) {
    const i = Math.min(cols - 1, Math.floor(I / n)), j = Math.min(rows - 1, Math.floor(J / vertical)), u = I / n - i, v = J / vertical - j;
    const p = (q, c) => points[(q) * 2 + c], a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1, k = (J * (C + 1) + I) * 2;
    for (const axis of [0, 1]) out[k + axis] = (p(a, axis) * (1 - u) + p(b, axis) * u) * (1 - v) + (p(c, axis) * (1 - u) + p(d, axis) * u) * v;
  }
  return out;
}

export function meshIndices(cols, rows) {
  const out = new Uint32Array(cols * rows * 6);
  let k = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
    out.set([a, c, b, b, c, d], k); k += 6;
  }
  return out;
}

export function levelParts(doc, levelId) {
  const level = doc.levels.find(l => l.id === levelId) ?? doc.levels[0];
  return doc.parts.filter(p => level.includes.includes(p.level));
}

// Soft-selection drag: move the grabbed point fully and its neighbours by a
// smooth falloff within `radius` canvas pixels, measured on the start form.
export function dragKeyform(start, index, dx, dy, radius) {
  const [gx, gy] = start[index];
  return start.map(([x, y], i) => {
    if (i === index) return [x + dx, y + dy];
    if (!(radius > 0)) return [x, y];
    const d = Math.hypot(x - gx, y - gy) / radius;
    if (d >= 1) return [x, y];
    const w = (1 - d * d) ** 2;
    return [x + dx * w, y + dy * w];
  });
}

// Tree for the deformer panel: level → group → parts, in top-first draw order.
export function deformerTree(doc) {
  const levels = new Map();
  for (const p of [...doc.parts].reverse()) {
    let level = levels.get(p.level);
    if (!level) levels.set(p.level, level = { id: p.level, name: levelNames[p.level], groups: new Map() });
    const g = p.group ?? p.id;
    if (!level.groups.has(g)) level.groups.set(g, []);
    level.groups.get(g).push(p);
  }
  return ['face', 'hair', 'accessory'].filter(l => levels.has(l)).map(l => ({ ...levels.get(l), groups: [...levels.get(l).groups].map(([id, parts]) => ({ id, parts })) }));
}
