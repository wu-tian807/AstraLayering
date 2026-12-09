import {
  HEAD_ROLL_LIMIT,
  checkWarpGeometry,
  createGridDeformer,
  descendants as bodyDescendants,
  dragKeyform,
  evaluateHeadCoupledPose,
  headRollLimit,
  inversePoint,
  inverseWarpPoint,
  lattice,
  meshIndices,
  nodes as bodyNodes,
  refine,
  resolveHeadSecondaryCoupling,
  span,
  warpPoint,
} from './nine-axis-model.js';

// Body nine-axis v2: artist-owned group Warp hierarchy over ParamBodyAngleX/Y/Z.
// All grids live in undeformed canvas pixels. A node's local (x, y, z) shape is
// evaluated first, then carried through its parent and ancestor Warp deformers.
// Group warps carry all descendants; parts retain local editable meshes.
// A virtual `head_mount` part tracks where the completed head attaches at the
// neck so head and body deformations compose cleanly without mutating head steps.
export const BODY_AXIS_LIMIT = 10;
export const bodyLevelNames = { body: '脖子＋素体＋配饰', clothing: '衣服与穿戴' };
const validObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

export function validateBodyHeadCoupling(coupling) {
  if (!validObject(coupling)) throw Error('headCoupling 须为对象');
  const { gain, lagMs } = coupling;
  if (gain !== undefined && (!validObject(gain) || Object.entries(gain).some(([axis, value]) =>
    !['x', 'y', 'z'].includes(axis) || !Number.isFinite(value) || value < 0 || value > 1))) {
    throw Error('headCoupling.gain 的 x/y/z 须在 0 至 1');
  }
  if (lagMs !== undefined && (!Number.isFinite(lagMs) || lagMs < 0 || lagMs > 500)) {
    throw Error('headCoupling.lagMs 须在 0 至 500');
  }
  return coupling;
}

export function resolveBodyHeadCoupling(doc) {
  return { gain: { x: 1, y: .68, z: 1, ...doc?.headCoupling?.gain }, lagMs: doc?.headCoupling?.lagMs ?? 110 };
}

export function resolveBodySecondaryCoupling(doc) {
  const value = doc?.secondaryCoupling;
  return { bodyXToZ: { gain: value?.bodyXToZ?.gain ?? .50, lagMs: value?.bodyXToZ?.lagMs ?? 140 },
    bodyXToY: value?.bodyXToY ?? .16 };
}

function validateSecondaryCoupling(value) {
  if (!validObject(value) || (value.bodyXToZ !== undefined && !validObject(value.bodyXToZ))) {
    throw Error('secondaryCoupling 与 bodyXToZ 须为对象');
  }
  for (const [key, input, maximum] of [
    ['bodyXToZ.gain', value.bodyXToZ?.gain, 1], ['bodyXToZ.lagMs', value.bodyXToZ?.lagMs, 500],
    ['bodyXToY', value.bodyXToY, .5],
  ]) {
    if (input !== undefined && (!Number.isFinite(input) || input < 0 || input > maximum)) {
      throw Error(`secondaryCoupling.${key} 须在 0 至 ${maximum}`);
    }
  }
}

export { bodyDescendants, bodyNodes };

const formFields = [
  ['keyforms', 'X', 1],
  ['keyformsY', 'Y', 1],
  ['keyformsZ', 'Z', 1],
  ['keyformsLean', 'Lean', 1],
  ['keyformsKneeInward', 'KneeInward', 1],
  ['keyformsXY', 'XY', 2],
  ['keyformsXZ', 'XZ', 2],
  ['keyformsYZ', 'YZ', 2],
];

export const DEFAULT_BODY_Y_DYNAMICS = Object.freeze({
  downMax: -6.8,
  upMax: 6.8,
  squatKneeInward: 0,
  squatShadow: 0.4,
  yDamping: 0.85,
});

export const DEFAULT_BODY_SQUAT_SHADOW_STYLE = Object.freeze({
  tint: Object.freeze([0.58, 0.52, 0.70]),
  upperWeight: 0.48,
  kneeWeight: 0.38,
  maxShade: 0.62,
  castBoost: 0.35,
});

export function resolveBodySquatShadowStyle(spec) {
  return {
    tint: spec?.tint ? [...spec.tint] : [...DEFAULT_BODY_SQUAT_SHADOW_STYLE.tint],
    upperWeight: spec?.upperWeight ?? DEFAULT_BODY_SQUAT_SHADOW_STYLE.upperWeight,
    kneeWeight: spec?.kneeWeight ?? DEFAULT_BODY_SQUAT_SHADOW_STYLE.kneeWeight,
    maxShade: spec?.maxShade ?? DEFAULT_BODY_SQUAT_SHADOW_STYLE.maxShade,
    castBoost: spec?.castBoost ?? DEFAULT_BODY_SQUAT_SHADOW_STYLE.castBoost,
  };
}

export function resolveBodyYDynamics(doc) {
  const saved = doc?.yDynamics;
  if (saved) return { ...DEFAULT_BODY_Y_DYNAMICS, ...saved };
  const gainY = doc?.headCoupling?.gain?.y;
  if (Number.isFinite(gainY)) {
    const reach = Math.round(Math.max(0, Math.min(1, gainY)) * BODY_AXIS_LIMIT * 100) / 100;
    return { ...DEFAULT_BODY_Y_DYNAMICS, downMax: -reach, upMax: reach };
  }
  return { ...DEFAULT_BODY_Y_DYNAMICS };
}

export function validateBodyYDynamics(value) {
  if (!validObject(value)) throw Error('yDynamics 须为对象');
  const limits = {
    downMax: [-10, 0],
    upMax: [0, 10],
    squatKneeInward: [0, 10],
    squatShadow: [0, 1],
    yDamping: [0.45, 1.2],
  };
  for (const [key, input] of Object.entries(value)) {
    const range = limits[key];
    if (!range) throw Error('yDynamics 包含未知字段：' + key);
    if (!Number.isFinite(input) || input < range[0] || input > range[1]) {
      throw Error(`yDynamics.${key} 须在 ${range[0]} 至 ${range[1]}`);
    }
  }
  return value;
}

export function evaluateBodyYSquatKneeInward(doc, y = 0, options = {}) {
  if (options.secondaryCoupling === false || !Number.isFinite(y) || y >= 0) return 0;
  const range = bodyCapabilities(doc).kneeInward;
  if (!(range.min < range.max)) return 0;
  const dyn = options.dynamics ? { ...resolveBodyYDynamics(doc), ...options.dynamics } : resolveBodyYDynamics(doc);
  if (!(dyn.squatKneeInward > 0)) return 0;
  const denom = Math.abs(dyn.downMax) > 0 ? Math.abs(dyn.downMax) : BODY_AXIS_LIMIT;
  const t = Math.min(1, Math.abs(y) / denom);
  // Progressive curve: tiny head nods keep knees nearly straight while deeper squats tuck smoothly.
  return clampCoupledAxis(dyn.squatKneeInward * Math.pow(t, 1.2), range);
}

export function evaluateBodyYSquatShadow(doc, y = 0, options = {}) {
  if (!Number.isFinite(y) || y >= 0) return 0;
  if (!doc?.squatShadow?.parts?.length) return 0;
  const dyn = options.dynamics ? { ...resolveBodyYDynamics(doc), ...options.dynamics } : resolveBodyYDynamics(doc);
  if (!(dyn.squatShadow > 0)) return 0;
  const denom = Math.abs(dyn.downMax) > 0 ? Math.abs(dyn.downMax) : BODY_AXIS_LIMIT;
  const t = Math.min(1, Math.abs(y) / denom);
  return Math.max(0, Math.min(1, dyn.squatShadow * Math.pow(t, 1.15)));
}

const BODY_Y_SPRING_OMEGA_SCALE = 1.45;
const BODY_Y_SETTLE_EPSILON = 0.01;
const BODY_Y_SETTLE_VEL_EPSILON = 0.05;

// Exact closed-form 2nd-order damped spring for Body Y follow across underdamped
// (Q-bouncy), critically damped (clean steady settle), and overdamped regimes.
export function settleBodyYSpring(current, velocity, target, ms, lagMs, range, damping = DEFAULT_BODY_Y_DYNAMICS.yDamping) {
  const clampRange = v => range ? Math.max(range.min, Math.min(range.max, v)) : v;
  if (lagMs <= 0 || (Math.abs(target - current) <= BODY_Y_SETTLE_EPSILON && Math.abs(velocity) <= BODY_Y_SETTLE_VEL_EPSILON)) {
    return { value: clampRange(target), velocity: 0, settled: true };
  }
  const dt = Math.max(0, ms) / 1000;
  if (dt === 0) return { value: current, velocity, settled: false };
  const omega0 = BODY_Y_SPRING_OMEGA_SCALE / (lagMs / 1000);
  const zeta = Math.max(0.45, Math.min(1.2, Number.isFinite(damping) ? damping : DEFAULT_BODY_Y_DYNAMICS.yDamping));
  const e0 = current - target;
  const v0 = velocity;
  let nextErr, nextVel;
  if (zeta < 0.999) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega0 * dt);
    const cos = Math.cos(omegaD * dt);
    const sin = Math.sin(omegaD * dt);
    const b = (v0 + zeta * omega0 * e0) / omegaD;
    nextErr = decay * (e0 * cos + b * sin);
    nextVel = decay * (v0 * cos - ((zeta * omega0 * v0 + omega0 * omega0 * e0) / omegaD) * sin);
  } else if (zeta <= 1.001) {
    const decay = Math.exp(-omega0 * dt);
    const c2 = v0 + omega0 * e0;
    nextErr = decay * (e0 + c2 * dt);
    nextVel = decay * (v0 - omega0 * c2 * dt);
  } else {
    const sq = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega0 * (zeta - sq);
    const r2 = -omega0 * (zeta + sq);
    const c1 = (v0 - r2 * e0) / (r1 - r2);
    const c2 = e0 - c1;
    const exp1 = Math.exp(r1 * dt);
    const exp2 = Math.exp(r2 * dt);
    nextErr = c1 * exp1 + c2 * exp2;
    nextVel = c1 * r1 * exp1 + c2 * r2 * exp2;
  }
  let next = target + nextErr;
  const clamped = clampRange(next);
  if (clamped !== next) {
    if ((clamped > next && nextVel < 0) || (clamped < next && nextVel > 0)) nextVel = 0;
    next = clamped;
  }
  if (Math.abs(target - next) <= BODY_Y_SETTLE_EPSILON && Math.abs(nextVel) <= BODY_Y_SETTLE_VEL_EPSILON) {
    return { value: clampRange(target), velocity: 0, settled: true };
  }
  return { value: next, velocity: nextVel, settled: false };
}

export const DEFAULT_BODY_LEAN_DYNAMICS = Object.freeze({
  holdStiffness: 105,
  holdDamping: 20.5,
  returnStiffness: 120,
  returnDamping: 10.2,
  nodImpulse: 1.15,
  nodStiffness: 72,
  nodDamping: 10.5,
  maxNodDeg: 5,
  forwardMax: 10,
  forwardBodyYMax: 0,
  backwardMax: -10,
});

export function resolveBodyLeanDynamics(doc) {
  return { ...DEFAULT_BODY_LEAN_DYNAMICS, ...(doc?.leanDynamics ?? {}) };
}

export function evaluateBodyLeanCoupledY(doc, baseY, lean = 0, options = {}) {
  const y = Number.isFinite(baseY) ? baseY : 0;
  if (options.secondaryCoupling === false || !Number.isFinite(lean) || lean <= 0) return y;
  const range = bodyCapabilities(doc).y;
  if (!(range.min < range.max)) return y;
  const dyn = options.dynamics ? { ...resolveBodyLeanDynamics(doc), ...options.dynamics } : resolveBodyLeanDynamics(doc);
  if (!dyn.forwardBodyYMax) return y;
  const denom = Math.max(0.5, dyn.forwardMax || BODY_AXIS_LIMIT);
  const t = Math.min(1, lean / denom);
  return clampCoupledAxis(y + dyn.forwardBodyYMax * t, range);
}

function validateBodyLeanDynamics(value) {
  if (!validObject(value)) throw Error('leanDynamics 须为对象');
  const limits = {
    holdStiffness: [10, 400], holdDamping: [1, 80],
    returnStiffness: [10, 400], returnDamping: [1, 80],
    nodImpulse: [0, 5], nodStiffness: [10, 400], nodDamping: [1, 80], maxNodDeg: [0, 15],
    forwardMax: [0, 10], forwardBodyYMax: [-10, 0], backwardMax: [-10, 0],
  };
  for (const [key, input] of Object.entries(value)) {
    const range = limits[key];
    if (!range) throw Error('leanDynamics 包含未知字段：' + key);
    if (!Number.isFinite(input) || input < range[0] || input > range[1]) {
      throw Error(`leanDynamics.${key} 须在 ${range[0]} 至 ${range[1]}`);
    }
  }
  return value;
}

export function validateBodyNineAxis(doc) {
  if (doc?.version !== 2 || doc.kind !== 'body-nine-axis') throw Error('身体九轴数据须为 version 2');
  if (doc.headCoupling !== undefined) validateBodyHeadCoupling(doc.headCoupling);
  if (doc.secondaryCoupling !== undefined) validateSecondaryCoupling(doc.secondaryCoupling);
  if (doc.yDynamics !== undefined) validateBodyYDynamics(doc.yDynamics);
  if (doc.squatShadow !== undefined) {
    const ss = doc.squatShadow;
    const validBand = b => Array.isArray(b) && b.length === 3 && b.every(Number.isFinite) && b[1] > b[0] && b[2] > b[1];
    const validTint = t => Array.isArray(t) && t.length === 3 && t.every(v => Number.isFinite(v) && v >= 0 && v <= 1);
    const validUnit = v => Number.isFinite(v) && v >= 0 && v <= 1;
    if (!validObject(ss) || !Array.isArray(ss.parts) || ss.parts.some(id => typeof id !== 'string' || !id)
      || !Number.isFinite(ss.hipY) || !Number.isFinite(ss.kneeY) || !Number.isFinite(ss.ankleY)
      || !(ss.kneeY > ss.hipY && ss.ankleY > ss.kneeY)
      || (ss.partBands !== undefined && (!validObject(ss.partBands) || Object.values(ss.partBands).some(b => !validBand(b))))
      || (ss.tint !== undefined && !validTint(ss.tint))
      || (ss.upperWeight !== undefined && !validUnit(ss.upperWeight))
      || (ss.kneeWeight !== undefined && !validUnit(ss.kneeWeight))
      || (ss.maxShade !== undefined && !validUnit(ss.maxShade))
      || (ss.castBoost !== undefined && !validUnit(ss.castBoost))) {
      throw Error('身体九轴 squatShadow 须包含有效的 leg parts、递增的 hipY / kneeY / ankleY 与合法明暗参数');
    }
  }
  if (doc.leanDynamics !== undefined) validateBodyLeanDynamics(doc.leanDynamics);
  if (!Array.isArray(doc.deformers)) throw Error('身体九轴数据缺少 deformers 数组');
  if (!Array.isArray(doc.parts) || !doc.parts.length) throw Error('身体九轴数据没有部件');
  if (!Array.isArray(doc.levels) || !doc.levels.length) throw Error('身体九轴数据没有预览层级');
  const ids = new Set();
  const partIds = new Set(doc.parts.map(p => p.id));
  for (const p of bodyNodes(doc)) {
    if (typeof p.id !== 'string' || !p.id || ids.has(p.id)) throw Error('部件编号无效或重复：' + p.id);
    ids.add(p.id);
    if (!bodyLevelNames[p.level]) throw Error(p.id + '：未知层级 ' + p.level);
    if (partIds.has(p.id) && !(p.uuid || p.material === 'transparent') && !/^layers\/[\w-]+\.png$/.test(p.texture)) {
      throw Error(p.id + '：贴图路径无效');
    }
    if (!Number.isInteger(p.cols) || !Number.isInteger(p.rows) || p.cols < 1 || p.rows < 1) throw Error(p.id + '：网格尺寸无效');
    if (!Array.isArray(p.bbox) || p.bbox.length !== 4 || !p.bbox.every(Number.isFinite) || !(p.bbox[2] > p.bbox[0] && p.bbox[3] > p.bbox[1])) {
      throw Error(p.id + '：网格范围无效');
    }
    if (partIds.has(p.id) && (!Array.isArray(p.textureBounds) || p.textureBounds.length !== 4 || !p.textureBounds.every(Number.isFinite) || p.textureBounds[2] <= 0 || p.textureBounds[3] <= 0)) {
      throw Error(p.id + '：贴图范围无效');
    }
    if (p.interpolation !== undefined && !['linear', 'smooth'].includes(p.interpolation)) throw Error(p.id + '：interpolation 须为 linear 或 smooth');
    const count = (p.cols + 1) * (p.rows + 1);
    if (!Object.keys(p.keyforms ?? {}).includes('0')) throw Error(p.id + '：缺少静止关键形');
    for (const [field, name, arity] of formFields) {
      const forms = p[field] ?? {};
      for (const k of Object.keys(forms)) {
        const parts = k.split(',');
        const validKey = arity === 1
          ? parts.length === 1 && parts[0] !== '' && Number.isFinite(Number(parts[0]))
          : parts.length === 2 && parts.every(v => v !== '' && Number.isFinite(Number(v)));
        if (!validKey) throw Error(`${p.id}：${name} 关键形参数无效 ${k}`);
        const pts = forms[k];
        if (!Array.isArray(pts) || pts.length !== count || pts.some(q => !Array.isArray(q) || q.length !== 2 || !q.every(Number.isFinite))) {
          throw Error(`${p.id}：${name} 关键形 ${k} 需要 ${count} 个控制点`);
        }
      }
    }
  }
  const parents = new Map(doc.deformers.map(p => [p.id, p]));
  const byId = new Map(bodyNodes(doc).map(p => [p.id, p]));
  for (const p of bodyNodes(doc)) {
    if (p.mirror !== undefined && (!byId.has(p.mirror) || p.mirror === p.id || partIds.has(p.id) !== partIds.has(p.mirror) || byId.get(p.mirror).mirror !== p.id)) {
      throw Error(p.id + '：mirror 必须与同类节点互相配对');
    }
    const chain = new Set([p.id]);
    let next = p.parent;
    while (next !== undefined && next !== null) {
      if (!parents.has(next)) throw Error(p.id + '：父变形器不存在 ' + next);
      if (chain.has(next)) throw Error(p.id + '：父子变形器存在循环 ' + next);
      chain.add(next);
      next = parents.get(next).parent;
    }
  }
  for (const p of doc.parts) {
    if (p.role !== undefined && !['mask', 'head_mount'].includes(p.role)) throw Error(p.id + '：未知角色 ' + p.role);
    if (p.shadow !== undefined) {
      const s = p.shadow;
      if (!s) throw Error(p.id + '：阴影需要投射者和接收者');
      for (const key of ['casters', 'receivers']) {
        if (!Array.isArray(s[key]) || !s[key].length || s[key].some(id => !partIds.has(id) || id === p.id)) {
          throw Error(p.id + '：阴影的投射者和接收者必须是已有贴图部件');
        }
      }
      if (s.casters.some(id => doc.parts.find(q => q.id === id).shadow)) throw Error(p.id + '：阴影不能作为另一阴影的投射者');
      if (!p.clip || !Array.isArray(p.clip.by) || p.clip.invert || p.clip.by.length !== s.receivers.length || s.receivers.some(id => !p.clip.by.includes(id))) {
        throw Error(p.id + '：阴影须裁切到当前接收部件');
      }
    }
    if (p.clip === undefined) continue;
    const by = p.clip?.by;
    if (!Array.isArray(by) || !by.length || by.some(id => !partIds.has(id) || id === p.id)) {
      throw Error(p.id + '：裁切来源无效：须为其他贴图部件，组级 Warp 没有蒙版像素');
    }
    if (p.clip.invert !== undefined && typeof p.clip.invert !== 'boolean') throw Error(p.id + '：裁切反转须为布尔值');
  }
  for (const l of doc.levels) {
    if (!Array.isArray(l.includes) || l.includes.some(x => !bodyLevelNames[x])) throw Error('预览层级无效：' + l.id);
  }
  if (doc.headMount !== undefined) {
    const { nodeId, pivot } = doc.headMount ?? {};
    if (typeof nodeId !== 'string' || !byId.has(nodeId) || !Array.isArray(pivot) || pivot.length !== 2 || !pivot.every(Number.isFinite)) {
      throw Error('身体九轴 headMount 需要有效的承载节点和颈部基准点');
    }
  }
  return doc;
}

export function bodyAxisForms(part, axis = 'x') {
  if (axis === 'x') return part.keyforms;
  if (axis === 'y') return { '0': part.keyforms['0'], ...part.keyformsY };
  if (axis === 'lean') return { '0': part.keyforms['0'], ...part.keyformsLean };
  if (axis === 'kneeInward') return { '0': part.keyforms['0'], ...part.keyformsKneeInward };
  return { '0': part.keyforms['0'], ...part.keyformsZ };
}

export const bodyKeyValues = (part, axis = 'x') =>
  Object.keys(bodyAxisForms(part, axis)).map(Number).sort((a, b) => a - b);

// Grid form at discrete key triple (x, y, z). Pairwise corner refinements
// override additive single-axis composition when authored; otherwise single-axis
// offsets from rest compose cleanly as in Cubism parameter blending.
function bodyGridForm(part, x, y, z) {
  const R = part.keyforms['0'];
  const X = x ? part.keyforms[String(x)] : R;
  const Y = y ? part.keyformsY?.[String(y)] ?? R : R;
  const Z = z ? part.keyformsZ?.[String(z)] ?? R : R;
  if (!y && !z) return X;
  if (!x && !z) return Y;
  if (!x && !y) return Z;
  const xy = x && y ? part.keyformsXY?.[`${x},${y}`] : undefined;
  const xz = x && z ? part.keyformsXZ?.[`${x},${z}`] : undefined;
  const yz = y && z ? part.keyformsYZ?.[`${y},${z}`] : undefined;
  if (!z && xy) return xy;
  if (!y && xz) return xz;
  if (!x && yz) return yz;
  return R.map((r, i) => {
    let dx = (X[i][0] - r[0]) + (Y[i][0] - r[0]) + (Z[i][0] - r[0]);
    let dy = (X[i][1] - r[1]) + (Y[i][1] - r[1]) + (Z[i][1] - r[1]);
    if (xy) {
      dx += xy[i][0] - (X[i][0] + Y[i][0] - r[0]);
      dy += xy[i][1] - (X[i][1] + Y[i][1] - r[1]);
    }
    if (xz) {
      dx += xz[i][0] - (X[i][0] + Z[i][0] - r[0]);
      dy += xz[i][1] - (X[i][1] + Z[i][1] - r[1]);
    }
    if (yz) {
      dx += yz[i][0] - (Y[i][0] + Z[i][0] - r[0]);
      dy += yz[i][1] - (Y[i][1] + Z[i][1] - r[1]);
    }
    return [r[0] + dx, r[1] + dy];
  });
}

// Trilinear blend over X, Y, Z keyforms, plus additive independent lean and knee-inward offsets.
export function bodyKeyformAt(part, x = 0, y = 0, z = 0, lean = 0, kneeInward = 0, out = new Float32Array((part.cols + 1) * (part.rows + 1) * 2)) {
  if (lean instanceof Float32Array) {
    out = lean;
    lean = 0;
    kneeInward = 0;
  } else if (kneeInward instanceof Float32Array) {
    out = kneeInward;
    kneeInward = 0;
  }
  const [x0, x1, sx] = span(bodyKeyValues(part, 'x'), x);
  const [y0, y1, sy] = part.keyformsY ? span(bodyKeyValues(part, 'y'), y) : [0, 0, 0];
  const [z0, z1, sz] = part.keyformsZ ? span(bodyKeyValues(part, 'z'), z) : [0, 0, 0];
  const c000 = bodyGridForm(part, x0, y0, z0);
  const c100 = x1 === x0 ? c000 : bodyGridForm(part, x1, y0, z0);
  const c010 = y1 === y0 ? c000 : bodyGridForm(part, x0, y1, z0);
  const c110 = x1 === x0 ? c010 : y1 === y0 ? c100 : bodyGridForm(part, x1, y1, z0);
  if (z0 === z1 && sz === 0) {
    for (let i = 0; i < c000.length; i++) {
      for (const k of [0, 1]) {
        out[i * 2 + k] = (c000[i][k] * (1 - sx) + c100[i][k] * sx) * (1 - sy)
          + (c010[i][k] * (1 - sx) + c110[i][k] * sx) * sy;
      }
    }
  } else {
    const c001 = bodyGridForm(part, x0, y0, z1);
    const c101 = x1 === x0 ? c001 : bodyGridForm(part, x1, y0, z1);
    const c011 = y1 === y0 ? c001 : bodyGridForm(part, x0, y1, z1);
    const c111 = x1 === x0 ? c011 : y1 === y0 ? c101 : bodyGridForm(part, x1, y1, z1);
    for (let i = 0; i < c000.length; i++) {
      for (const k of [0, 1]) {
        const front = (c000[i][k] * (1 - sx) + c100[i][k] * sx) * (1 - sy)
          + (c010[i][k] * (1 - sx) + c110[i][k] * sx) * sy;
        const back = (c001[i][k] * (1 - sx) + c101[i][k] * sx) * (1 - sy)
          + (c011[i][k] * (1 - sx) + c111[i][k] * sx) * sy;
        out[i * 2 + k] = front * (1 - sz) + back * sz;
      }
    }
  }
  if (lean && part.keyformsLean) {
    const [l0, l1, sl] = span(bodyKeyValues(part, 'lean'), lean);
    const R = part.keyforms['0'];
    const L0 = l0 ? part.keyformsLean[String(l0)] ?? R : R;
    const L1 = l1 === l0 ? L0 : l1 ? part.keyformsLean[String(l1)] ?? R : R;
    for (let i = 0; i < R.length; i++) {
      for (const k of [0, 1]) {
        out[i * 2 + k] += (L0[i][k] * (1 - sl) + L1[i][k] * sl) - R[i][k];
      }
    }
  }
  if (kneeInward && part.keyformsKneeInward) {
    const [k0, k1, sk] = span(bodyKeyValues(part, 'kneeInward'), kneeInward);
    const R = part.keyforms['0'];
    const K0 = k0 ? part.keyformsKneeInward[String(k0)] ?? R : R;
    const K1 = k1 === k0 ? K0 : k1 ? part.keyformsKneeInward[String(k1)] ?? R : R;
    for (let i = 0; i < R.length; i++) {
      for (const k of [0, 1]) {
        out[i * 2 + k] += (K0[i][k] * (1 - sk) + K1[i][k] * sk) - R[i][k];
      }
    }
  }
  return out;
}

function parentChain(doc, node, x, y, z, lean = 0, kneeInward = 0, byId = new Map(doc.deformers.map(n => [n.id, n])), cache) {
  const chain = [];
  for (let id = node.parent; id; id = byId.get(id).parent) {
    const p = byId.get(id);
    let pts = cache?.get(p);
    if (!pts) {
      pts = bodyKeyformAt(p, x, y, z, lean, kneeInward);
      cache?.set(p, pts);
    }
    chain.push([p, pts]);
  }
  return chain;
}

export function bodyParentPoint(doc, node, x, y, z, px, py, inverse = false, lean = 0, kneeInward = 0) {
  const chain = parentChain(doc, node, x, y, z, lean, kneeInward);
  let cx = px, cy = py;
  if (inverse) {
    for (let i = chain.length - 1; i >= 0; i--) {
      [cx, cy] = inverseWarpPoint(chain[i][0], chain[i][1], cx, cy);
    }
  } else {
    for (let i = 0; i < chain.length; i++) {
      [cx, cy] = warpPoint(chain[i][0], chain[i][1], cx, cy);
    }
  }
  return [cx, cy];
}

export function createBodyPointDeformer(doc, x = 0, y = 0, z = 0, lean = 0, kneeInward = 0) {
  // Match the original body evaluator even when the rest lattice cannot be
  // represented exactly by the Float32 keyform.
  return createGridDeformer(doc, node => bodyKeyformAt(node, x, y, z, lean, kneeInward), { roundRest: value => value });
}

export function evaluateBodyPoints(doc, node, x = 0, y = 0, z = 0, subdivision = 1, lean = 0, kneeInward = 0) {
  const samples = refine(lattice(node), node.cols, node.rows, subdivision);
  return createBodyPointDeformer(doc, x, y, z, lean, kneeInward)(node, samples);
}

// Compute the similarity transform (translation + rotation + uniform scale) carrying
// the whole completed head from the deformed head_mount node at body pose (x, y, z, lean, kneeInward).
// Using a single uniform scale preserves facial proportions while letting forward/backward
// lean scale the head cleanly with the neck and shoulders.
export function evaluateHeadMountPose(doc, x = 0, y = 0, z = 0, lean = 0, kneeInward = 0) {
  if (!doc?.headMount) return null;
  const node = bodyNodes(doc).find(n => n.id === doc.headMount.nodeId);
  if (!node) return null;
  const [px, py] = doc.headMount.pivot;
  const spanY = Math.max(8, (node.bbox[3] - node.bbox[1]) * 0.25);
  const spanX = Math.max(8, (node.bbox[2] - node.bbox[0]) * 0.25);
  const deform = createBodyPointDeformer(doc, x, y, z, lean, kneeInward);
  const out = deform(node, new Float32Array([px, py, px, py - spanY, px + spanX, py]));
  const nx = out[0], ny = out[1], tx = out[2] - nx, ty = out[3] - ny, rx = out[4] - nx, ry = out[5] - ny;
  const angleRad = Math.atan2(tx, -ty);
  const scaleY = Math.hypot(tx, ty) / spanY;
  const scaleX = Math.hypot(rx, ry) / spanX;
  const scale = (scaleX + scaleY) / 2;
  const cos = Math.cos(angleRad), sin = Math.sin(angleRad);
  const sc = scale * cos, ss = scale * sin;
  return {
    pivot: [px, py],
    target: [nx, ny],
    offset: [nx - px, ny - py],
    rotationRad: angleRad,
    rotationDeg: angleRad * 180 / Math.PI,
    scale,
    transformPoint(hx, hy) {
      const dx = hx - px, dy = hy - py;
      return [nx + sc * dx - ss * dy, ny + ss * dx + sc * dy];
    },
    transformPoints(points, target = new Float32Array(points.length)) {
      for (let i = 0; i < points.length; i += 2) {
        const dx = points[i] - px, dy = points[i + 1] - py;
        target[i] = nx + sc * dx - ss * dy;
        target[i + 1] = ny + ss * dx + sc * dy;
      }
      return target;
    },
  };
}

export function bodyReparent(doc, ids, parent) {
  const byId = new Map(bodyNodes(doc).map(n => [n.id, n]));
  if (parent && !doc.deformers.some(n => n.id === parent)) throw Error('父变形器不存在：' + parent);
  if (new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) throw Error('改挂的部件或变形器编号无效');
  for (const id of ids) if (parent && bodyDescendants(doc, id).has(parent)) throw Error(id + '：改挂会造成父子循环');
  if (ids.some(id => ids.some(other => other !== id && bodyDescendants(doc, other).has(id)))) {
    throw Error('一次改挂不能同时选中祖先和它的子级');
  }
  const keyCoords = (field, key) => {
    if (field === 'keyforms') return [Number(key), 0, 0, 0, 0];
    if (field === 'keyformsY') return [0, Number(key), 0, 0, 0];
    if (field === 'keyformsZ') return [0, 0, Number(key), 0, 0];
    if (field === 'keyformsLean') return [0, 0, 0, Number(key), 0];
    if (field === 'keyformsKneeInward') return [0, 0, 0, 0, Number(key)];
    const [a, b] = key.split(',').map(Number);
    if (field === 'keyformsXY') return [a, b, 0, 0, 0];
    if (field === 'keyformsXZ') return [a, 0, b, 0, 0];
    return [0, a, b, 0, 0];
  };
  const collectKeys = node => {
    const found = new Map();
    const add = (field, key) => { const id = `${field}:${key}`; if (!found.has(id)) found.set(id, [field, key, ...keyCoords(field, key)]); };
    const visit = start => {
      for (let cur = start; cur; cur = byId.get(cur.parent)) {
        for (const [field] of formFields) for (const key of Object.keys(cur[field] ?? {})) add(field, key);
      }
    };
    visit(node);
    if (parent) visit(byId.get(parent));
    return [...found.values()];
  };
  const before = ids.map(id => {
    const n = byId.get(id), snapshots = [];
    for (const [field, key, x, y, z, lean, kneeInward] of collectKeys(n)) {
      const evaluated = evaluateBodyPoints(doc, n, x, y, z, 1, lean, kneeInward);
      const pts = Array.from({ length: evaluated.length / 2 }, (_, i) => [evaluated[i * 2], evaluated[i * 2 + 1]]);
      snapshots.push({ field, key, x, y, z, lean, kneeInward, owned: Object.hasOwn(n[field] ?? {}, key), points: pts });
    }
    return { n, snapshots };
  });
  for (const { n, snapshots } of before) {
    if (parent) n.parent = parent; else delete n.parent;
    const rest = n.keyforms['0'];
    for (const { field, key, x, y, z, lean, kneeInward, owned, points } of snapshots) {
      const local = points.map(([px, py]) => bodyParentPoint(doc, n, x, y, z, px, py, true, lean, kneeInward));
      const changed = local.some((q, i) => Math.abs(q[0] - rest[i][0]) > 1e-5 || Math.abs(q[1] - rest[i][1]) > 1e-5);
      if (owned || changed) {
        n[field] ??= {};
        n[field][key] = local;
      }
    }
    // A corner needs both axis keys on the sampling lattice, even when its
    // single-axis poses are unchanged from the baked neutral pose.
    for (const [field, first, second] of [
      ['keyformsXY', 'keyforms', 'keyformsY'],
      ['keyformsXZ', 'keyforms', 'keyformsZ'],
      ['keyformsYZ', 'keyformsY', 'keyformsZ'],
    ]) {
      for (const key of Object.keys(n[field] ?? {})) {
        const [a, b] = key.split(',');
        n[first] ??= {};
        n[second] ??= {};
        n[first][a] ??= n.keyforms['0'].map(point => [...point]);
        n[second][b] ??= n.keyforms['0'].map(point => [...point]);
      }
    }
  }
}

export function checkBodyWarpGeometry(node) {
  for (const [field] of formFields) {
    const forms = node[field];
    if (!forms) continue;
    checkWarpGeometry({ ...node, keyforms: forms, keyformsY: undefined, keyformsXY: undefined });
  }
}

export function bodyLevelParts(doc, levelId) {
  const level = doc.levels.find(l => l.id === levelId) ?? doc.levels[0];
  return doc.parts.filter(p => level.includes.includes(p.level));
}

export function bodyCapabilities(doc) {
  const all = bodyNodes(doc);
  const byId = new Map(all.map(n => [n.id, n]));
  const form = (n, field, key) => {
    const p = n[field]?.[String(key)];
    return Array.isArray(p) && p.length === (n.cols + 1) * (n.rows + 1)
      && p.every(q => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));
  };
  const inheritedForm = (node, field, key) => {
    const visited = new Set();
    for (let current = node; current && !visited.has(current.id); current = byId.get(current.parent)) {
      visited.add(current.id);
      if (Object.hasOwn(current[field] ?? {}, String(key))) return form(current, field, key);
    }
    return false;
  };
  const axis = (id, field) => {
    const param = doc.parameters?.find(p => p.id === id && !p.status);
    const authored = all.filter(n => Object.keys(n[field] ?? {}).some(key => key !== '0'));
    const keys = [...new Set([0, ...(param?.keys ?? []).filter(k =>
      Number.isFinite(k) && (k === 0 || (authored.length > 0 && authored.every(n => inheritedForm(n, field, k))))
    )])].sort((a, b) => a - b);
    return { keys, min: keys[0], max: keys.at(-1) };
  };
  return {
    x: axis('ParamBodyAngleX', 'keyforms'),
    y: axis('ParamBodyAngleY', 'keyformsY'),
    z: axis('ParamBodyAngleZ', 'keyformsZ'),
    lean: axis('ParamBodyDistance', 'keyformsLean'),
    kneeInward: axis('ParamBodyKneeInward', 'keyformsKneeInward'),
  };
}

const couplingAxes = ['x', 'y', 'z'];
const fallbackHeadReach = { x: 30, y: 25, z: HEAD_ROLL_LIMIT };
const clampCoupledAxis = (value, { min, max }) => Math.max(min, Math.min(max, value));
const reach = (value, range) => value < 0 ? -range.min : range.max;
const normalize = (value, range) => {
  const limit = reach(value, range);
  return limit > 0 ? value / limit : 0;
};

export function bodyCouplingHeadRanges(headDoc) {
  const roll = headRollLimit(headDoc);
  return Object.fromEntries(couplingAxes.map(axis => {
    const parameter = headDoc?.parameters?.find(p => p.id === 'ParamAngle' + axis.toUpperCase());
    const fallback = fallbackHeadReach[axis];
    const min = Number.isFinite(parameter?.min) ? Math.min(0, parameter.min) : -fallback;
    const max = Number.isFinite(parameter?.max) ? Math.max(0, parameter.max) : fallback;
    return [axis, axis === 'z' && roll > 0 ? { min: Math.max(-roll, min), max: Math.min(roll, max) } : { min, max }];
  }));
}

// Baking Step05 fills defaults. Preview reads only declared secondary channels
// so older body models do not acquire motion just by opening them.
function declaredSecondaryCoupling(doc, headDoc, headCoupling) {
  return {
    headCoupling: resolveHeadSecondaryCoupling(headCoupling ?? headDoc),
    bodyXToZ: { gain: doc?.secondaryCoupling?.bodyXToZ?.gain ?? 0, lagMs: doc?.secondaryCoupling?.bodyXToZ?.lagMs ?? 0 },
    bodyXToY: doc?.secondaryCoupling?.bodyXToY ?? 0,
  };
}

export function hasBodySecondaryCoupling(doc) {
  const { bodyXToZ, bodyXToY } = declaredSecondaryCoupling(doc);
  return bodyXToZ.gain > 0 || bodyXToY > 0;
}

export function evaluateBodyZPrimary(doc, headDoc, headZ) {
  const available = bodyCapabilities(doc);
  if (available.z.min >= available.z.max) return 0;
  const ranges = bodyCouplingHeadRanges(headDoc);
  const { gain } = resolveBodyHeadCoupling(doc);
  return clampCoupledAxis(normalize(headZ, ranges.z) * BODY_AXIS_LIMIT * gain.z, available.z);
}

export function evaluateBodyCoupledPose(doc, headDoc, input = {}, options = {}) {
  const body = { x: input.x ?? 0, y: input.y ?? 0, z: input.z ?? 0 };
  const yDyn = options.yDynamics ? { ...resolveBodyYDynamics(doc), ...options.yDynamics } : resolveBodyYDynamics(doc);
  const secondary = options.secondaryCoupling !== false;
  if (options.coupleHead !== true) {
    const kneeInward = input.kneeInward ?? evaluateBodyYSquatKneeInward(doc, body.y, { secondaryCoupling: secondary, dynamics: yDyn });
    const squatShadow = evaluateBodyYSquatShadow(doc, body.y, { secondaryCoupling: secondary, dynamics: yDyn });
    return { ...body, yBase: body.y, bodyXToY: 0, kneeInward, squatShadow, head: { x: input.head?.x ?? 0, y: input.head?.y ?? 0, z: input.head?.z ?? 0 },
      channels: { inducedHeadZ: 0, bodyZPrimary: body.z, bodyZSecondary: 0 },
      timing: { primaryLagMs: 0, secondaryLagMs: 0, yDamping: yDyn.yDamping } };
  }

  const ranges = bodyCouplingHeadRanges(headDoc);
  const { gain, lagMs } = resolveBodyHeadCoupling(doc);
  const { headCoupling, bodyXToZ, bodyXToY } = declaredSecondaryCoupling(doc, headDoc, options.headCoupling);
  const headSecondary = options.headSecondaryCoupling ?? secondary;
  const headInput = Object.fromEntries(couplingAxes.map(axis => {
    const explicit = input[axis];
    return [axis, input.head?.[axis] ?? (explicit === undefined ? 0 : explicit / BODY_AXIS_LIMIT * reach(explicit, ranges[axis]))];
  }));
  const { inducedZ: inducedHeadZ, ...head } = evaluateHeadCoupledPose(headDoc, headInput, {
    ranges, coupling: headCoupling, secondaryCoupling: headSecondary,
  });

  const available = bodyCapabilities(doc);
  const effectiveYRange = {
    min: Math.max(available.y.min, yDyn.downMax),
    max: Math.min(available.y.max, yDyn.upMax),
  };
  for (const axis of couplingAxes) {
    const range = available[axis];
    if (input[axis] === undefined && range.min < range.max) {
      if (axis === 'z') {
        body.z = evaluateBodyZPrimary(doc, headDoc, head.z);
      } else if (axis === 'y') {
        const normY = normalize(head.y, ranges.y);
        const targetY = normY < 0 ? (-normY) * yDyn.downMax : normY * yDyn.upMax;
        body.y = clampCoupledAxis(targetY, effectiveYRange);
      } else {
        body[axis] = clampCoupledAxis(normalize(head[axis], ranges[axis]) * BODY_AXIS_LIMIT * gain[axis], range);
      }
    }
  }
  const yBase = body.y;
  if (secondary && bodyXToY > 0 && input.y === undefined && available.y.min < available.y.max) {
    const xNorm = Math.min(1, Math.abs(body.x) / BODY_AXIS_LIMIT);
    const yNorm = Math.min(1, Math.abs(normalize(head.y, ranges.y)));
    const dip = -BODY_AXIS_LIMIT * bodyXToY * xNorm * xNorm * (1 - .5 * yNorm);
    body.y = clampCoupledAxis(body.y + dip, effectiveYRange);
  }
  const bodyZPrimary = body.z;
  let bodyZSecondary = 0;
  if (secondary && bodyXToZ.gain > 0 && input.z === undefined && available.z.min < available.z.max) {
    const vertical = headSecondary && headCoupling.headXYToZ > 0 ? Math.abs(normalize(head.y, ranges.y)) : 0;
    const weight = (1 - Math.min(1, vertical)) ** 2;
    bodyZSecondary = body.x * bodyXToZ.gain * weight;
    body.z = clampCoupledAxis(bodyZPrimary + bodyZSecondary, available.z);
  }
  const kneeInward = input.kneeInward ?? evaluateBodyYSquatKneeInward(doc, body.y, { secondaryCoupling: secondary, dynamics: yDyn });
  const squatShadow = evaluateBodyYSquatShadow(doc, body.y, { secondaryCoupling: secondary, dynamics: yDyn });
  return { ...body, yBase, bodyXToY: body.y - yBase, kneeInward, squatShadow, head, channels: { inducedHeadZ, bodyZPrimary, bodyZSecondary },
    timing: { primaryLagMs: lagMs, secondaryLagMs: bodyXToZ.lagMs, yDamping: yDyn.yDamping } };
}

export { dragKeyform, inversePoint, inverseWarpPoint, lattice, meshIndices, refine, warpPoint };
