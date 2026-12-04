import {
  BODY_AXIS_LIMIT, bodyKeyformAt, bodyNodes, bodyParentPoint, checkBodyWarpGeometry,
  createBodyPointDeformer, evaluateHeadMountPose, lattice, refine, resolveBodyHeadCoupling, resolveBodySecondaryCoupling,
  validateBodyHeadCoupling, validateBodyNineAxis, warpPoint,
} from './body-nine-axis-model.js';

export const BODY_Y_KEYS = [-10, -5, 0, 5, 10];
export const BODY_X_KEYS = [-10, -5, 0, 5, 10];
export const BODY_Z_KEYS = [-10, -5, 0, 5, 10];
export const MIN_BODY_JACOBIAN = 0.28;
const SIDES = ['left', 'right'];
const REGIONS = ['upper_body', 'pelvis', 'legs', 'leg_left', 'leg_right', 'arm_left', 'arm_right', 'skirt', 'neck', 'head_mount'];
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const mix = (a, b, t) => a + (b - a) * t;
const blend = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const smooth = (a, b, y) => { const t = clamp((y - a) / (b - a)); return t * t * (3 - 2 * t); };
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const angle = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const deltaAngle = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const point = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
const between = (v, a, b) => Number.isFinite(v) && a <= v && v <= b;
const tuple = values => Array.from({ length: values.length / 2 }, (_, i) => [values[i * 2], values[i * 2 + 1]]);
const translated = (p, drop) => [p[0], p[1] + drop];

export function validateBodyRig(input, doc) {
  const fail = name => { throw Error('身体骨架：' + name); };
  if (!object(input) || !['full-body', 'half-body', 'bust'].includes(input.framing)) fail('framing 无效');
  const rig = { framing: input.framing };
  for (const name of ['pelvis', 'chest', 'neckBase', 'headPivot']) {
    if (!point(input[name])) fail(name + ' 须为画布坐标');
    rig[name] = [...input[name]];
  }
  if (!(rig.pelvis[1] > rig.chest[1] && rig.chest[1] > rig.neckBase[1])) fail('pelvis、chest、neckBase 须从下到上标定');
  if (rig.framing === 'full-body') {
    rig.legs = {};
    for (const side of SIDES) {
      const leg = input.legs?.[side];
      if (!object(leg) || !['hip', 'knee', 'ankle', 'contact'].every(k => point(leg[k]))) fail(side + ' 腿须标定 hip、knee、ankle、contact');
      if (!(leg.hip[1] < leg.knee[1] && leg.knee[1] < leg.ankle[1] && leg.ankle[1] <= leg.contact[1])) fail(side + ' 腿的髋、膝、踝、脚底须由上到下');
      if (leg.kneeBendSign !== undefined && ![-1, 1].includes(leg.kneeBendSign)) fail('kneeBendSign 须为 -1 或 1');
      const restBend = deltaAngle(angle(leg.knee, leg.ankle), angle(leg.hip, leg.knee));
      if (leg.kneeBendSign !== undefined && Math.abs(restBend) > 1e-6 && leg.kneeBendSign !== Math.sign(restBend)) {
        fail(side + ' 腿的 kneeBendSign 须与中性膝弯方向一致');
      }
      if (leg.softness !== undefined && !between(leg.softness, 0, 1)) fail('softness 须在 0–1');
      rig.legs[side] = structuredClone(leg);
    }
  }
  if (input.arms !== undefined) {
    if (!object(input.arms)) fail('arms 须为左右手臂坐标');
    rig.arms = {};
    for (const side of SIDES) {
      const arm = input.arms[side];
      if (arm === undefined) continue;
      if (!object(arm) || !['shoulder', 'elbow', 'wrist'].every(k => point(arm[k]))) fail(side + ' 臂须标定 shoulder、elbow、wrist');
      rig.arms[side] = structuredClone(arm);
    }
  }
  if (input.assignments !== undefined) {
    if (!object(input.assignments)) fail('assignments 须以 id 或 partId 为键');
    const ids = doc && new Set(doc.parts.flatMap(part => [part.id, part.partId]).filter(Boolean));
    for (const [id, entry] of Object.entries(input.assignments)) {
      if (!id || ids && !ids.has(id) || !object(entry) || !REGIONS.includes(entry.region)) fail('图层归属无效：' + id);
      if (entry.depth !== undefined && !['front', 'mid', 'back'].includes(entry.depth) && !Number.isFinite(entry.depth)) fail('图层深度无效：' + id);
    }
    rig.assignments = structuredClone(input.assignments);
  }
  return rig;
}

// Deterministic anatomical binding from canonical part-layering paths only.
// Arbitrary clothing, accessory, and free-named layers must never be guessed
// by multilingual name regexes; they inherit KRA structure or require explicit
// rig.assignments.
function canonicalPartBinding(part) {
  const raw = part.partId ?? (part.level === 'clothing' ? undefined : part.id);
  if (!raw || raw.startsWith('clothing:')) return null;
  const path = raw.replace(/^character:/, '').replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!path) return null;
  if (path === 'neck' || path.startsWith('neck/')) return { region: 'neck' };
  if (path === 'body' || path.startsWith('body/') || path === 'torso' || path.startsWith('torso/')) return { region: 'upper_body', depth: 'mid' };
  if (path === 'pelvis' || path.startsWith('pelvis/')) return { region: 'pelvis', depth: 'mid' };
  if (path === 'legs') return { region: 'legs', depth: 'mid' };
  if (/^(?:legs\/)?(?:leg_)?left(?:\/|$)/.test(path)) return { region: 'leg_left', depth: 'mid' };
  if (/^(?:legs\/)?(?:leg_)?right(?:\/|$)/.test(path)) return { region: 'leg_right', depth: 'mid' };
  if (/^(?:arms\/)?(?:arm_)?left(?:\/|$)/.test(path)) return { region: 'arm_left', depth: 'mid' };
  if (/^(?:arms\/)?(?:arm_)?right(?:\/|$)/.test(path)) return { region: 'arm_right', depth: 'mid' };
  return null;
}

function explicitAssignment(part, rig) {
  if (Object.hasOwn(rig.assignments ?? {}, part.id)) return rig.assignments[part.id];
  if (part.partId && Object.hasOwn(rig.assignments ?? {}, part.partId)) return rig.assignments[part.partId];
  return null;
}

function combineInheritedBindings(bindings) {
  const regions = new Set(bindings.map(b => b.region));
  if (!regions.size) return null;
  if (regions.size === 1) return { ...bindings[0] };
  if ([...regions].every(r => r === 'leg_left' || r === 'leg_right' || r === 'legs')) return { region: 'legs', depth: 'mid' };
  return null;
}

export function bodyRigBindings(doc, rig = {}, { attachments } = {}) {
  const byId = new Map(doc.parts.map(part => [part.id, part]));
  const cache = new Map();
  const visiting = new Set();
  const resolve = id => {
    if (cache.has(id)) return cache.get(id);
    if (visiting.has(id)) return null;
    const part = byId.get(id);
    if (!part) return null;
    visiting.add(id);
    let result = null;
    if (part.role === 'head_mount') {
      result = { region: 'head_mount' };
    } else {
      result = explicitAssignment(part, rig);
      if (!result && part.shadow) {
        const casterId = part.shadow.casters?.[0];
        if (casterId) result = resolve(casterId);
      }
      if (!result && !part.shadow) {
        result = canonicalPartBinding(part);
      }
      if (!result && !part.shadow && attachments) {
        const bases = attachments instanceof Map ? attachments.get(part.id) : attachments[part.id];
        if (Array.isArray(bases) && bases.length) {
          const resolved = bases.map(baseId => resolve(baseId)).filter(Boolean);
          if (resolved.length === bases.length) result = combineInheritedBindings(resolved);
        }
      }
    }
    visiting.delete(id);
    cache.set(id, result);
    return result;
  };
  return Object.fromEntries(doc.parts.map(part => [part.id, resolve(part.id)]));
}

const bounds = parts => parts.length ? [
  Math.min(...parts.map(p => p.bbox[0])), Math.min(...parts.map(p => p.bbox[1])),
  Math.max(...parts.map(p => p.bbox[2])), Math.max(...parts.map(p => p.bbox[3])),
] : undefined;
const centerX = box => (box[0] + box[2]) / 2;

export function guessBodyRig(doc) {
  const parts = doc.parts.filter(p => !p.role && !p.shadow);
  const all = doc.guides?.bodyBounds ?? bounds(parts) ?? [0, 0, ...(doc.canvas ?? [400, 800])];
  const h = Math.max(24, all[3] - all[1]), w = Math.max(12, all[2] - all[0]);
  const x = doc.guides?.axis ?? doc.axis ?? centerX(all);
  const neck = doc.guides?.neckBounds ?? bounds(parts.filter(p => canonicalPartBinding(p)?.region === 'neck'));
  const headPivot = doc.headMount?.pivot ?? doc.guides?.headPivot ?? [x, all[1]];
  const neckBase = [neck ? centerX(neck) : x, neck?.[3] ?? headPivot[1] + h * .04];
  const pelvis = [x, Math.max(neckBase[1] + h * .13, doc.guides?.waistY ?? neckBase[1] + h * .36)];
  const rig = {
    framing: doc.guides?.framing ?? 'bust', pelvis,
    chest: blend(neckBase, pelvis, .4), neckBase, headPivot: [...headPivot],
  };
  if (rig.framing === 'full-body') {
    const legParts = parts.filter(p => {
      const r = canonicalPartBinding(p)?.region;
      return r === 'leg_left' || r === 'leg_right';
    });
    const allLegs = bounds(legParts) ?? all;
    rig.legs = Object.fromEntries(SIDES.map((side, index) => {
      const own = legParts.filter(p => canonicalPartBinding(p)?.region === 'leg_' + side);
      const b = bounds(own) ?? allLegs;
      const end = Math.max(pelvis[1] + h * .15, b[3]);
      const from = clamp(pelvis[1], b[1], end - h * .13), span = end - from;
      const contactX = own.length ? centerX(b) : x + (index ? 1 : -1) * w * .12;
      const sign = Math.sign(contactX - x) || (index ? 1 : -1);
      const hip = [mix(x, contactX, .76) + sign * w * .025, from];
      const ankle = [contactX, end - span * .095];
      // Leave a small rest bend so the planted leg can extend as well as flex.
      const kneeOffset = Math.min(span * .115, (b[2] - b[0]) * .33);
      const knee = [mix(hip[0], ankle[0], .5) + sign * kneeOffset, mix(hip[1], ankle[1], .50)];
      return [side, { hip, knee, ankle, contact: [contactX, end], softness: .65 }];
    }));
  }
  return validateBodyRig(rig, doc);
}

export function validateBodyYPose(pose, framing) {
  if (!object(pose) || !Number.isFinite(pose.pelvisDrop)) throw Error('Body Y 需要有限的 pelvisDrop 像素值');
  const { pelvisDrop, upperPitch = 0, shoulderShift = 0, footLock = 'both', skirtFollow = .55 } = pose;
  if (!between(upperPitch, -12, 12) || !Number.isFinite(shoulderShift) || !between(skirtFollow, 0, 1)
    || !['both', 'left', 'right', 'none'].includes(footLock)) throw Error('Body Y 俯仰须在 ±12°，skirtFollow 须在 0–1，脚底约束无效');
  return { pelvisDrop, upperPitch, shoulderShift, footLock: framing === 'full-body' ? footLock : 'none', skirtFollow };
}

function legPose(rest, [dx, dy], locked) {
  const offset = ([x, y]) => [x + dx, y + dy];
  const { contact } = rest, hip = offset(rest.hip);
  let knee = offset(rest.knee), ankle = offset(rest.ankle);
  const thigh = distance(rest.hip, rest.knee), shin = distance(rest.knee, rest.ankle);
  const restKnee = deltaAngle(angle(rest.knee, rest.ankle), angle(rest.hip, rest.knee));
  let reachable = true;
  if (locked && (dx !== 0 || dy !== 0)) {
    ankle = rest.ankle;
    const span = distance(hip, ankle);
    reachable = span > 1e-8 && span >= Math.abs(thigh - shin) - 1e-8 && span <= thigh + shin + 1e-8;
    const bend = (rest.kneeBendSign ?? (Math.sign(restKnee) || 1))
      * Math.acos(clamp((span ** 2 - thigh ** 2 - shin ** 2) / (2 * thigh * shin), -1, 1));
    const direction = angle(hip, ankle) - Math.atan2(shin * Math.sin(bend), thigh + shin * Math.cos(bend));
    knee = [hip[0] + thigh * Math.cos(direction), hip[1] + thigh * Math.sin(direction)];
  }
  const a = deltaAngle(angle(hip, knee), angle(rest.hip, rest.knee));
  const b = deltaAngle(angle(knee, ankle), angle(rest.knee, rest.ankle));
  const rotate = (point, from, to, rotation) => {
    const dx = point[0] - from[0], dy = point[1] - from[1], c = Math.cos(rotation), s = Math.sin(rotation);
    return [to[0] + c * dx - s * dy, to[1] + s * dx + c * dy];
  };
  const soft = rest.softness ?? .65;
  const kneeBand = Math.min(rest.knee[1] - rest.hip[1], rest.ankle[1] - rest.knee[1]) * mix(.22, .52, soft);
  const ankleBand = (rest.ankle[1] - rest.knee[1]) * mix(.19, .42, soft);
  const foot = p => [p[0] + ankle[0] - rest.ankle[0], p[1] + ankle[1] - rest.ankle[1]];
  const map = p => {
    const y = p[1];
    const kneeMix = smooth(rest.knee[1] - kneeBand, rest.knee[1] + kneeBand, y);
    const ankleMix = smooth(rest.ankle[1] - ankleBand, rest.ankle[1], y);
    if (ankleMix === 1) return foot(p);
    return blend(blend(rotate(p, rest.hip, hip, a), rotate(p, rest.knee, knee, b), kneeMix), foot(p), ankleMix);
  };
  return { hip, knee, ankle, contact: foot(contact), locked, reachable, map,
    hipDeg: a * 180 / Math.PI, kneeDeg: deltaAngle(b, a) * 180 / Math.PI, ankleDeg: -b * 180 / Math.PI };
}

function bodyYFrame(rig, pose, amount) {
  const drop = pose.pelvisDrop * amount;
  const span = rig.pelvis[1] - rig.neckBase[1];
  const shoulderShift = pose.shoulderShift * amount;
  const tilt = pose.upperPitch * amount * Math.PI / 180;
  const upper = y => 1 - smooth(rig.chest[1], rig.pelvis[1], y);
  const depthTaper = y => smooth(rig.neckBase[1], rig.chest[1], y) * upper(y);
  const legs = rig.framing === 'full-body' ? Object.fromEntries(SIDES.map(side => [side,
    legPose(rig.legs[side], [0, drop], pose.footLock === 'both' || pose.footLock === side)])) : undefined;
  const shoulderY = drop + shoulderShift;
  const hipStart = legs ? Math.min(...SIDES.map(s => rig.legs[s].hip[1])) : rig.pelvis[1];
  const hipBand = legs ? Math.min(...SIDES.map(s => rig.legs[s].knee[1] - rig.legs[s].hip[1])) * .48 : 1;
  const hipSpan = legs ? Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]) : 1;
  const hipWidth = Math.max(1, hipSpan * .55);
  const legMidX = legs ? (rig.legs.left.hip[0] + rig.legs.right.hip[0]) / 2 : rig.pelvis[0];
  const legMidBand = Math.max(4, hipSpan * .08);
  const leftFirst = !legs || rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const shared = p => {
    const right = smooth(rig.pelvis[0] - hipWidth, rig.pelvis[0] + hipWidth, p[0]);
    const legsPoint = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
    return blend(translated(p, drop), legsPoint, smooth(hipStart - hipBand * .35, hipStart + hipBand, p[1]));
  };
  const map = (binding, p) => {
    const { region, depth = 'mid' } = binding;
    if (region === 'head_mount' || region === 'neck') return translated(p, shoulderY);
    if (legs && region === 'legs') {
      // Transition cleanly across the narrow gap between both legs so pixels on
      // either leg match that leg's exact IK deformation without cross-bleed.
      const right = smooth(legMidX - legMidBand, legMidX + legMidBand, p[0]);
      const pairPoint = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
      return blend(shared(p), pairPoint, smooth(hipStart, hipStart + hipBand, p[1]));
    }
    if (legs && region.startsWith('leg_')) {
      const seam = smooth(hipStart, hipStart + hipBand, p[1]);
      return blend(shared(p), legs[region.slice(4)].map(p), seam);
    }
    if (legs && region === 'skirt') return blend(translated(p, drop), shared(p), pose.skirtFollow);
    if (legs && region === 'pelvis') return shared(p);
    const radius = span * .48;
    const section = Math.sqrt(1 - clamp(Math.abs(p[0] - rig.chest[0]) / radius) ** 2);
    const z = typeof depth === 'number' ? clamp(depth, -radius, radius) : depth === 'front' ? span * .18 : depth === 'back' ? -span * .18 : 0;
    const shoulder = region.startsWith('arm_') && rig.arms?.[region.slice(4)]?.shoulder;
    const shiftWeight = upper(shoulder ? shoulder[1] : p[1]);
    return translated(p, drop + shoulderShift * shiftWeight - section * z * Math.sin(tilt) * depthTaper(p[1]));
  };
  return { map, legs, pelvis: translated(rig.pelvis, drop), chest: map({ region: 'upper_body' }, rig.chest),
    neckBase: translated(rig.neckBase, shoulderY), headPivot: translated(rig.headPivot, shoulderY) };
}

// Sample endpoints and projections between them to estimate separation of the artwork's lower leg envelopes.
function legClearance(frame, radii) {
  if (!frame.legs) return null;
  const { left, right } = frame.legs;
  const polyline = leg => [leg.knee, leg.ankle, leg.contact];
  const l = polyline(left), r = polyline(right);
  const pointSegment = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
    return distance(p, blend(a, b, len ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len) : 0));
  };
  let minimum = Infinity;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
    const [a, b] = l.slice(i), [c, d] = r.slice(j);
    const intersects = cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
    minimum = Math.min(minimum, intersects ? 0 : Math.min(pointSegment(a, c, d), pointSegment(b, c, d),
      pointSegment(c, a, b), pointSegment(d, a, b)));
  }
  return minimum - radii.left - radii.right;
}

const FIELDS = ['keyforms', 'keyformsY', 'keyformsZ', 'keyformsXY', 'keyformsXZ', 'keyformsYZ'];

function subdivide(node, replacedSides, minCols = 0) {
  const rowFactor = node.rows >= 8 ? 1 : Math.ceil(8 / node.rows);
  const colFactor = minCols <= 0 || node.cols >= minCols ? 1 : Math.ceil(minCols / node.cols);
  if (rowFactor === 1 && colFactor === 1) return;
  const width = node.cols + 1, rows = node.rows, cols = node.cols;
  // A smooth spline that is affine along the subdivided axes can be refined
  // exactly. Keep a coarse authored spline if refining it would alter another pose.
  if (node.interpolation === 'smooth' && FIELDS.some(field => Object.entries(node[field] ?? {}).some(([key, form]) => {
    if (field === 'keyformsY' && replacedSides.has(Math.sign(Number(key)))) return false;
    return form.some((p, i) => {
      const col = i % width, row = Math.floor(i / width);
      if (rowFactor > 1 && distance(p, blend(form[col], form[rows * width + col], row / rows)) > .0002) return true;
      if (colFactor > 1 && distance(p, blend(form[row * width], form[row * width + cols], col / cols)) > .0002) return true;
      return false;
    });
  }))) return;
  const nextCols = cols * colFactor, nextRows = rows * rowFactor, nextWidth = nextCols + 1;
  for (const field of FIELDS) for (const [key, form] of Object.entries(node[field] ?? {})) {
    node[field][key] = Array.from({ length: (nextRows + 1) * nextWidth }, (_, i) => {
      const row = Math.floor(i / nextWidth), col = i % nextWidth;
      const r0 = Math.floor(row / rowFactor), rr = (row % rowFactor) / rowFactor;
      const c0 = Math.floor(col / colFactor), cc = (col % colFactor) / colFactor;
      const at = (r, c) => form[r * width + c];
      const top = cc ? blend(at(r0, c0), at(r0, c0 + 1), cc) : at(r0, c0);
      if (!rr) return [...top];
      const bottom = cc ? blend(at(r0 + 1, c0), at(r0 + 1, c0 + 1), cc) : at(r0 + 1, c0);
      return blend(top, bottom, rr);
    });
  }
  node.rows = nextRows;
  node.cols = nextCols;
}

function gridRatio(grid, before, after) {
  let minimum = Infinity;
  const n = grid.cols + 1;
  for (let row = 0; row < grid.rows; row++) for (let col = 0; col < grid.cols; col++) {
    const i = row * n + col, a = i, b = i + 1, c = i + n, d = c + 1;
    for (const [j, k, l] of [[a, b, c], [b, d, c], [a, b, d], [a, d, c]]) {
      const base = cross(before[j], before[k], before[l]);
      if (Math.abs(base) > 1e-8) minimum = Math.min(minimum, cross(after[j], after[k], after[l]) / base);
    }
  }
  return minimum;
}

function prepareBodyMotion(doc, rig, bindings, { pairedFeet = false, axis = 'x' } = {}) {
  const neutral = createBodyPointDeformer(doc);
  const rows = doc.parts.map(node => {
    const binding = bindings[node.id];
    const latticePoints = lattice(node);
    const subdivision = node.interpolation === 'smooth' || node.parent ? 2 : 1;
    const probes = tuple(refine(latticePoints, node.cols, node.rows, subdivision));
    const sampled = { cols: node.cols * subdivision, rows: node.rows * subdivision };
    const feet = !rig.legs || node.role || node.shadow ? [] : SIDES.flatMap(side => {
      if (binding.region !== 'leg_' + side && !(pairedFeet && binding.region === 'legs')) return [];
      const contact = rig.legs[side].contact;
      if (!between(contact[0], node.bbox[0], node.bbox[2]) || !between(contact[1], node.bbox[1], node.bbox[3])) return [];
      return [{ side, contact, before: tuple(neutral(node, Float32Array.from(contact)))[0] }];
    });
    return {
      node, binding, sampled, probes, feet, world: tuple(neutral(node, latticePoints)),
      base: tuple(neutral(node, Float32Array.from(probes.flat()))),
      parentPoint: (p, key, inverse = false) => node.parent
        ? bodyParentPoint(doc, node, axis === 'x' ? key : 0, 0, axis === 'z' ? key : 0, ...p, inverse) : p,
    };
  });
  const radiusFor = side => {
    const leg = rig.legs?.[side];
    if (!leg) return 0;
    const widths = rows.filter(({node,binding}) => !node.shadow && binding.region === 'leg_' + side &&
      node.bbox[1] <= leg.ankle[1] && node.bbox[3] >= leg.knee[1])
      .map(({node}) => node.bbox[2] - node.bbox[0]);
    return widths.length ? Math.min(...widths, distance(leg.knee, leg.ankle) * .32) * .28 : 0;
  };
  const radii = { left: radiusFor('left'), right: radiusFor('right') };
  const solve = (pose, frameAt, { end = 0, reject = () => null, inspectPose } = {}) => {
    for (const side of SIDES) {
      if ((pose.footLock === 'both' || pose.footLock === side) && !rows.some(row => row.feet.some(foot => foot.side === side))) {
        throw Error(side + ' 脚底接点未落在对应腿部网格内，请调整 contact 或图层归属');
      }
    }
    const baseClearance = legClearance(frameAt(0), radii);
    // Preserve authored overlaps. Allow a small tolerance for the proxy envelopes.
    const clearanceLimit = baseClearance === null ? null : Math.min(2, baseClearance - 1);
    const test = factor => {
      let minJacobian = 1, legClearancePx = null, poseFailure;
      const anchorErrors = { left: 0, right: 0 };
      const samples = [];
      const reason = reject(factor);
      if (reason) return { reason };
      const inspect = (row, grid, key, frame) => {
        const local = Float32Array.from(grid.flat());
        const deform = p => row.parentPoint(warpPoint(row.node, local, ...p), key);
        poseFailure ??= inspectPose?.(row.node, deform);
        minJacobian = Math.min(minJacobian, gridRatio(row.sampled, row.base, row.probes.map(deform)));
        if (frame) for (const { side, contact, before } of row.feet) {
          if (frame.legs[side].locked) anchorErrors[side] = Math.max(anchorErrors[side], distance(before, deform(contact)));
        }
      };
      for (const t of [.25, .5, .75, 1]) {
        const frame = frameAt(t * factor), key = t * end;
        const clearance = legClearance(frame, radii);
        if (clearance !== null) legClearancePx = Math.min(legClearancePx ?? clearance, clearance);
        if (frame.legs && SIDES.some(side => !frame.legs[side].reachable)) return { reason: 'foot-unreachable' };
        if (clearance !== null && clearance < clearanceLimit) return { reason: 'leg-clearance' };
        const grids = rows.map(row => {
          const grid = row.world.map(p => row.parentPoint(frame.map(row.binding, p), key, true));
          inspect(row, grid, key, frame);
          return grid;
        });
        if (poseFailure) return { reason: poseFailure };
        if (minJacobian < MIN_BODY_JACOBIAN) return { reason: 'jacobian' };
        if (Math.max(...Object.values(anchorErrors)) >= .5) return { reason: 'foot-anchor' };
        if (t === .5 || t === 1) samples.push(grids);
      }
      // Inspect the interpolated grids the runtime actually draws, as well as
      // the analytic intermediate poses used to choose the two baked keys.
      for (let segment = 0; segment < 2; segment++) {
        for (const t of [.25, .5, .75]) {
          const at = (segment + t) / 2, frame = frameAt(at * factor);
          for (const [i, row] of rows.entries()) {
            const a = segment === 0 ? row.node.keyforms['0'] : samples[0][i];
            const b = samples[segment][i];
            inspect(row, a.map((p, j) => blend(p, b[j], t)), at * end, frame);
          }
        }
      }
      if (poseFailure) return { reason: poseFailure };
      if (minJacobian < MIN_BODY_JACOBIAN) return { reason: 'jacobian' };
      if (Math.max(...Object.values(anchorErrors)) >= .5) return { reason: 'foot-anchor' };
      return { minJacobian, legClearancePx, anchorErrors, samples };
    };
    let factor = 1, result = test(factor);
    const limitReason = result.reason ?? null;
    if (limitReason) {
      let hi = 1;
      factor = 0; result = test(0);
      if (result.reason) throw Error('中性模型未通过身体网格或锁地校验：' + result.reason);
      for (let i = 0; i < 13; i++) {
        const mid = (factor + hi) / 2, candidate = test(mid);
        if (candidate.reason) hi = mid;
        else { factor = mid; result = candidate; }
      }
    }
    const frame = frameAt(factor);
    const legs = frame.legs && Object.fromEntries(SIDES.map(side => {
      const { hipDeg, kneeDeg, ankleDeg, locked } = frame.legs[side];
      return [side, { hipDeg, kneeDeg, ankleDeg, anchorErrorPx: result.anchorErrors[side], locked }];
    }));
    return { samples: result.samples, diagnostic: { clamped: factor < 1, factor, limitReason, legs,
      minJacobian: result.minJacobian, legClearancePx: result.legClearancePx, anchorErrorPx: Math.max(...Object.values(result.anchorErrors)) } };
  };
  return { rows, solve };
}

export function persistBodyHeadCoupling(doc, axis, requested = {}) {
  const coupling = validateBodyHeadCoupling(requested);
  const gain = { ...doc.headCoupling?.gain };
  const defaults = resolveBodyHeadCoupling(doc);
  gain.y = defaults.gain.y;
  if (axis !== 'y') gain.x = axis === 'x' ? coupling.gain?.x ?? defaults.gain.x : defaults.gain.x;
  if (axis === 'z') gain.z = coupling.gain?.z ?? defaults.gain.z;
  doc.headCoupling = { gain, lagMs: coupling.lagMs ?? defaults.lagMs };
}

export function solveBodyY(source, calibration, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  if (!object(inputs) || !inputs.down && !inputs.up) throw Error('solveY 需要 down 或 up');
  const poses = {};
  for (const direction of ['down', 'up']) {
    if (inputs[direction] === undefined) continue;
    const pose = validateBodyYPose(inputs[direction], rig.framing);
    if (direction === 'down' ? pose.pelvisDrop < 0 : pose.pelvisDrop > 0) throw Error('down 的 pelvisDrop 须为非负，up 须为非正');
    poses[direction] = pose;
  }
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) {
    throw Error('以下图层尚未指定身体归属，请在 rig.assignments 中显式配置：' + unassigned.join('、'));
  }
  const signs = new Set(Object.keys(poses).map(side => side === 'down' ? -1 : 1));
  for (const part of doc.parts) {
    const region = bindings[part.id].region;
    if (rig.legs && (region === 'legs' || region.startsWith('leg_') || region === 'skirt')) {
      subdivide(part, signs, region === 'legs' ? 8 : 0);
    }
  }
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings);
  const solved = Object.fromEntries(Object.entries(poses).map(([side, pose]) => [
    side, solve(pose, factor => bodyYFrame(rig, pose, factor), {
      reject: factor => Math.abs(pose.shoulderShift * factor) > (rig.pelvis[1] - rig.neckBase[1]) * .08 ? 'shoulder-shift' : null,
    }),
  ]));
  const keys = Object.entries(solved).flatMap(([side, value]) => value.samples.map((grid, i) =>
    [(side === 'down' ? -1 : 1) * BODY_AXIS_LIMIT * (i + 1) / 2, grid]));
  for (const {node} of rows) {
    // Keep authored corner offsets relative to their prior single-axis pose.
    for (const [field, index] of [['keyformsXY', 1], ['keyformsYZ', 0]]) {
      for (const [key, form] of Object.entries(node[field] ?? {})) {
        const y = Number(key.split(',')[index]);
        const before = bodyKeyformAt(node, 0, y);
        node[field][key] = form.map((p, i) => [p[0] - before[i * 2], p[1] - before[i * 2 + 1]]);
      }
    }
  }
  for (const node of bodyNodes(doc)) {
    for (const key of Object.keys(node.keyformsY ?? {})) if (signs.has(Math.sign(Number(key)))) delete node.keyformsY[key];
  }
  if (doc.headMount) doc.headMount.pivot = [...rig.headPivot];
  for (const [i, {node}] of rows.entries()) {
    node.keyformsY ??= {};
    for (const [y, grid] of keys) node.keyformsY[y] = grid[i];
    for (const [field, index] of [['keyformsXY', 1], ['keyformsYZ', 0]]) {
      for (const [key, form] of Object.entries(node[field] ?? {})) {
        const y = Number(key.split(',')[index]);
        const after = bodyKeyformAt(node, 0, y);
        node[field][key] = form.map((p, i) => [p[0] + after[i * 2], p[1] + after[i * 2 + 1]]);
      }
    }
  }
  const yKeys = [...new Set([0, ...rows.flatMap(({node}) => Object.keys(node.keyformsY).map(Number))])].sort((a,b) => a-b);
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyAngleY');
  const param = { ...current, id: 'ParamBodyAngleY', name: current?.name ?? '身体上下 Y', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: yKeys };
  delete param.status;
  doc.parameters = current ? parameters.map(p => p === current ? param : p) : [...parameters, param];
  persistBodyHeadCoupling(doc, 'y');
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses,
    diagnostics: { y: Object.fromEntries(Object.entries(solved).map(([side,v]) => [side, v.diagnostic])) } };
}

const X_DIRECTIONS = ['neg', 'pos'];
const X_LIMITS = {
  chestTurnDeg: [0, 26], pelvisTurnDeg: [-20, 24], torsoShiftX: [-50, 50],
  parallaxScale: [0, 2], perspective: [0, 1], verticalPerspective: [0, 1],
  armSwingDeg: [0, 14], skirtFollow: [0, 1], skirtSweep: [0, 1],
};
const X_DEFAULTS = {
  chestTurnDeg: 16, pelvisTurnDeg: 8, torsoShiftX: 0, parallaxScale: 1, perspective: .55,
  verticalPerspective: .45, armSwingDeg: 6, skirtFollow: .60, skirtSweep: .60, footLock: 'both',
};
const X_STYLES = {
  c_sway: { chestTurnDeg: 16, pelvisTurnDeg: 8, shiftRatio: .036, armSwingDeg: 7, skirtSweep: .68 },
  s_curve: { chestTurnDeg: 20, pelvisTurnDeg: -10, shiftRatio: .032, armSwingDeg: 8, skirtFollow: .72, skirtSweep: .76 },
  upright: { chestTurnDeg: 12, pelvisTurnDeg: 6, shiftRatio: .018, armSwingDeg: 4, skirtFollow: .46, skirtSweep: .40 },
};
const xPolarity = plan => {
  const binding = plan?.binding?.x;
  if (binding !== 'forward' && binding !== 'reverse') throw Error('身体方案缺少有效的 binding.x');
  return binding === 'forward' ? 1 : -1;
};

export function suggestBodyX(rig, plan) {
  const polarity = xPolarity(plan);
  if (!Object.hasOwn(X_STYLES, plan.deformationStyle)) throw Error('身体方案的 deformationStyle 无效');
  const { shiftRatio, ...style } = X_STYLES[plan.deformationStyle];
  const restraint = polarity < 0 ? .8 : 1;
  return { ...X_DEFAULTS, ...style,
    chestTurnDeg: style.chestTurnDeg * restraint, pelvisTurnDeg: style.pelvisTurnDeg * restraint,
    torsoShiftX: Math.min(X_LIMITS.torsoShiftX[1], (rig.pelvis[1] - rig.neckBase[1]) * shiftRatio) * restraint,
    footLock: rig.framing === 'full-body' ? 'both' : 'none' };
}

export function validateBodyXPose(pose, framing, defaults) {
  if (!object(pose) || Object.keys(pose).some(key => key !== 'footLock' && !Object.hasOwn(X_LIMITS, key))) {
    throw Error('solveX 姿态须为受支持的参数对象');
  }
  const result = { ...X_DEFAULTS, ...defaults, ...pose };
  for (const [key, [min, max]] of Object.entries(X_LIMITS)) {
    if (!between(result[key], min, max)) throw Error('Body X ' + key + ' 须在 ' + min + ' 至 ' + max + ' 之间');
  }
  if (!['both', 'left', 'right', 'none'].includes(result.footLock)) throw Error('Body X 的 footLock 无效');
  if (framing !== 'full-body') result.footLock = 'none';
  return result;
}

function bodyArmShoulders(doc, rig, bindings) {
  const span = rig.pelvis[1] - rig.neckBase[1];
  return Object.fromEntries(SIDES.map(side => {
    if (rig.arms?.[side]) return [side, rig.arms[side].shoulder];
    const arm = doc.parts.filter(part => bindings[part.id].region === 'arm_' + side && !part.role && !part.shadow);
    const upper = arm.find(part => (part.partId ?? part.id).split('/').at(-1) === 'upper_arm')
      ?? arm.reduce((top, part) => !top || part.bbox[1] < top.bbox[1] ? part : top, undefined);
    if (!upper) return [side, undefined];
    const [left, top, right, bottom] = upper.bbox;
    return [side, [(left + right) / 2, top + Math.min((bottom - top) * .14, span * .16)]];
  }));
}

function bodyXFrame(rig, pose, amount, shoulders = {}) {
  const span = rig.pelvis[1] - rig.neckBase[1];
  const hipSpan = rig.legs ? Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]) : 0;
  const shoulderSpan = Math.max(0, ...SIDES.map(side => Math.abs((rig.arms?.[side]?.shoulder[0] ?? rig.chest[0]) - rig.chest[0])));
  const width = Math.max(1, span * .56, hipSpan * .72, shoulderSpan);
  const radians = amount * Math.PI / 180;
  const chestAngle = pose.chestTurnDeg * radians, pelvisAngle = pose.pelvisTurnDeg * radians;
  const shift = pose.torsoShiftX * amount;
  const verticalReach = Math.min(span * .04, 2.5);
  const projection = (p, weight, depth) => {
    const angle = mix(chestAngle, pelvisAngle, weight), c = Math.cos(angle), s = Math.sin(angle);
    const radius = width * mix(1, .83, weight);
    const x = mix(rig.chest[0], rig.pelvis[0], weight), y = mix(rig.chest[1], rig.pelvis[1], weight);
    const dx = p[0] - x, u = dx / radius;
    // Round the front of the cylinder and ease its side profile into a tangent
    // so layers extending beyond the shoulder still turn without a hard crease.
    const zSurface = radius * .82 * Math.sqrt(.12 + .88 * Math.exp(-1.65 * u * u));
    const offset = depth === 'front' ? width * .36 : depth === 'back' ? -width * .44
      : typeof depth === 'number' ? clamp(depth, -width, width) : 0;
    const z = zSurface + offset * pose.parallaxScale;
    const depthChange = clamp((z * (c - 1) - dx * s) / radius, -1, 1);
    // Let depth shift the surface details, while the outer silhouette is
    // dominated by cosine foreshortening rather than lens magnification.
    const horizontal = 1 / (1 - pose.perspective * .10 * depthChange / (1 + u * u));
    const vertical = pose.verticalPerspective * depthChange * verticalReach * clamp(.9 * (p[1] - y) / span - .55, -1, 1);
    return [x + (dx * c + z * s) * horizontal + shift * mix(1, .40, weight), p[1] + vertical];
  };
  const torso = (p, depth) => projection(p, smooth(rig.chest[1], rig.pelvis[1], p[1]), depth);
  const neckTarget = projection(rig.neckBase, 0, 'mid');
  const neck = ([x, y]) => [x + neckTarget[0] - rig.neckBase[0], y + neckTarget[1] - rig.neckBase[1]];
  const neckWeight = y => 1 - smooth(rig.neckBase[1], rig.chest[1], y);
  const upper = (p, depth) => {
    // Only the central collar follows the neck translation. Applying it out
    // to the shoulders would slide one rim past the foreshortened silhouette.
    const collar = 1 - smooth(width * .26, width * .72, Math.abs(p[0] - rig.neckBase[0]));
    return blend(torso(p, depth), neck(p), collar * neckWeight(p[1]));
  };
  const legs = rig.legs && Object.fromEntries(SIDES.map(side => {
    const leg = rig.legs[side], hip = projection(leg.hip, 1, 'mid');
    return [side, legPose(leg, [hip[0] - leg.hip[0], hip[1] - leg.hip[1]], pose.footLock === 'both' || pose.footLock === side)];
  }));
  const leftFirst = !legs || rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const hipLine = legs ? Math.min(...SIDES.map(side => rig.legs[side].hip[1])) : rig.pelvis[1];
  const hipBand = legs ? Math.min(...SIDES.map(side => rig.legs[side].knee[1] - rig.legs[side].hip[1])) * .48 : 1;
  const legMid = legs ? (rig.legs.left.hip[0] + rig.legs.right.hip[0]) / 2 : rig.pelvis[0];
  const gap = Math.max(1, hipSpan * .08);
  const pair = (p, blendWidth) => {
    const right = smooth(legMid - blendWidth, legMid + blendWidth, p[0]);
    return blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
  };
  const arms = Object.fromEntries(SIDES.map(side => {
    const canvasSide = (side === 'left') === leftFirst ? -1 : 1;
    const shoulder = shoulders[side] ?? rig.arms?.[side]?.shoulder ?? [rig.chest[0] + canvasSide * width * .78, rig.chest[1]];
    const [sx, sy] = shoulder;
    const lateral = Math.sign(sx - rig.chest[0]) || canvasSide;
    const swing = -pose.armSwingDeg * radians * .07 * clamp(pose.chestTurnDeg / 16);
    const c = Math.cos(swing), s = Math.sin(swing);
    // Use one similarity transform for the entire arm and hand.
    const scale = 1 - lateral * pose.perspective * .02 * Math.sin(chestAngle);
    return [side, (p, depth) => {
      const dx = p[0] - sx, dy = p[1] - sy;
      const parallax = upper(shoulder, depth);
      return [parallax[0] + (dx * c - dy * s) * scale, parallax[1] + (dx * s + dy * c) * scale];
    }];
  }));
  const skirtYaw = Math.sin(pelvisAngle) * pose.skirtSweep;
  const map = ({ region, depth = 'mid' }, p) => {
    if (region === 'head_mount') return neck(p);
    if (region === 'neck') return blend(torso(p, depth), neck(p), neckWeight(p[1]));
    if (region === 'upper_body') return upper(p, depth);
    if (region.startsWith('arm_')) return arms[region.slice(4)](p, depth);
    const pelvis = projection(p, 1, depth);
    if (region === 'skirt') {
      const hem = smooth(rig.pelvis[1] - span * .12, rig.pelvis[1] + span * .72, p[1]);
      const side = Math.abs(p[0] - rig.pelvis[0]) / width;
      const [x, y] = blend(torso(p, depth), pelvis, pose.skirtFollow);
      const skirt = [x + hem * skirtYaw * Math.min(width * .12, 6), y];
      if (!legs) return skirt;
      // Keep the inner drape coordinated with the hips while letting the hem
      // and outer fabric turn independently of the planted legs.
      const follow = pose.skirtFollow * .28 * (1 - .65 * hem) * (1 - smooth(.44, .96, side)) *
        smooth(hipLine, hipLine + hipBand, p[1]);
      return blend(skirt, pair(p, width), follow);
    }
    if (legs && (region === 'legs' || region.startsWith('leg_'))) {
      const weight = smooth(hipLine, hipLine + hipBand, p[1]);
      return blend(pelvis, region === 'legs' ? pair(p, gap) : legs[region.slice(4)].map(p), weight);
    }
    return pelvis;
  };
  return { map, legs, pelvis: projection(rig.pelvis, 1, 'mid'), chest: upper(rig.chest, 'mid'),
    neckBase: neck(rig.neckBase), headPivot: neck(rig.headPivot) };
}

export function solveBodyX(source, calibration, plan, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  if (!object(inputs)) throw Error('solveX 须为对象');
  const { neg = {}, pos = {}, ...common } = inputs;
  if (!object(neg) || !object(pos)) throw Error('solveX.neg / pos 须为对象');
  const defaults = suggestBodyX(rig, plan);
  const poses = Object.fromEntries(X_DIRECTIONS.map((side, index) => {
    const inherited = calibration.solveY?.[index === 0 ? 'down' : 'up']?.footLock;
    return [side, validateBodyXPose({ ...common, ...{ neg, pos }[side] }, rig.framing,
      { ...defaults, footLock: inherited ?? defaults.footLock })];
  }));
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) throw Error('以下图层尚未指定身体归属，请设置 assignments：' + unassigned.join('、'));
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const polarity = xPolarity(plan);
  const diagnostics = { x: {} };
  for (const [index, side] of X_DIRECTIONS.entries()) {
    const sign = index === 0 ? -1 : 1, pose = poses[side];
    const result = solve(pose, factor => bodyXFrame(rig, pose, sign * polarity * factor, shoulders), { end: sign * BODY_AXIS_LIMIT });
    for (const [i, { node }] of rows.entries()) {
      node.keyforms[sign * 5] = result.samples[0][i];
      node.keyforms[sign * 10] = result.samples[1][i];
    }
    diagnostics.x[side] = result.diagnostic;
  }
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyAngleX');
  const param = { ...current, id: 'ParamBodyAngleX', name: current?.name ?? '身体旋转 X', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: [...BODY_X_KEYS] };
  delete param.status;
  doc.parameters = current ? parameters.map(p => p === current ? param : p) : [...parameters, param];
  persistBodyHeadCoupling(doc, 'x', options.headCoupling);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses, diagnostics };
}

const Z_LIMITS = {
  chestTiltDeg: [0, 18], pelvisTiltDeg: [-12, 12], pelvisShiftX: [-80, 80],
  neckTiltDeg: [-10, 8], armGravity: [0, 1], skirtFollow: [0, 1],
};
const Z_DEFAULTS = {
  chestTiltDeg: 10.5, pelvisTiltDeg: 5.5, pelvisShiftX: 0, neckTiltDeg: -1.5,
  armGravity: .72, skirtFollow: .82, footLock: 'both',
};
const Z_STYLES = {
  c_sway: { chestTiltDeg: 10.5, pelvisTiltDeg: 5.5, neckTiltDeg: -1.5, shift: .095, skirtFollow: .85 },
  s_curve: { chestTiltDeg: 12, pelvisTiltDeg: -7, neckTiltDeg: -2.5, shift: -.11, skirtFollow: .88 },
  upright: { chestTiltDeg: 6, pelvisTiltDeg: 2.5, neckTiltDeg: -.5, shift: .04, skirtFollow: .60 },
};
const Z_DIRECTIONS = ['neg', 'pos'];
const headMountTiltLimit = 14;

function zPolarity(plan) {
  const binding = plan?.binding?.z;
  if (binding !== 'forward' && binding !== 'reverse') throw Error('身体方案缺少有效的 binding.z');
  return binding === 'forward' ? 1 : -1;
}

export function suggestBodyZ(rig, plan) {
  zPolarity(plan);
  if (!Object.hasOwn(Z_STYLES, plan.deformationStyle)) throw Error('身体方案的 deformationStyle 无效');
  const { shift, ...style } = Z_STYLES[plan.deformationStyle];
  return { ...Z_DEFAULTS, ...style,
    pelvisShiftX: clamp((rig.pelvis[1] - rig.neckBase[1]) * shift, -80, 80),
    footLock: rig.framing === 'full-body' ? 'both' : 'none' };
}

export function validateBodyZPose(pose, framing, defaults) {
  if (!object(pose) || Object.keys(pose).some(key => key !== 'footLock' && !Object.hasOwn(Z_LIMITS, key))) {
    throw Error('solveZ 姿态须为受支持的参数对象');
  }
  const normalized = { ...Z_DEFAULTS, ...defaults, ...pose };
  for (const [key, [min, max]] of Object.entries(Z_LIMITS)) {
    if (!between(normalized[key], min, max)) throw Error('Body Z ' + key + ' 须在 ' + min + ' 至 ' + max + ' 之间');
  }
  if (!['both', 'left', 'right', 'none'].includes(normalized.footLock)) throw Error('Body Z 的 footLock 无效');
  if (framing !== 'full-body') normalized.footLock = 'none';
  return normalized;
}

const rotateAbout = (p, from, target, radians) => {
  const dx = p[0] - from[0], dy = p[1] - from[1], c = Math.cos(radians), s = Math.sin(radians);
  return [target[0] + dx * c - dy * s, target[1] + dx * s + dy * c];
};

// Integrate a tangent whose angle varies linearly along the rest segment.
// The arc retains its rest length, with the exact chord given by sinc.
function spinePoint(from, to, target, startTilt, endTilt, t) {
  const half = (endTilt - startTilt) * t / 2;
  const sinc = Math.abs(half) < 1e-8 ? 1 : Math.sin(half) / half;
  return rotateAbout(blend(from, to, t * sinc), from, target, startTilt + half);
}

function bodyZFrame(rig, pose, amount, shoulders = {}) {
  const radians = amount * Math.PI / 180;
  const pelvisTilt = pose.pelvisTiltDeg * radians;
  const chestTilt = pose.chestTiltDeg * radians;
  const neckTilt = (pose.chestTiltDeg + pose.neckTiltDeg) * radians;
  const span = rig.pelvis[1] - rig.neckBase[1];
  const pelvis = [rig.pelvis[0] + pose.pelvisShiftX * amount, rig.pelvis[1]];
  const chest = spinePoint(rig.pelvis, rig.chest, pelvis, pelvisTilt, chestTilt, 1);
  const neckBase = spinePoint(rig.chest, rig.neckBase, chest, chestTilt, neckTilt, 1);
  const neck = p => rotateAbout(p, rig.neckBase, neckBase, neckTilt);
  const hip = p => rotateAbout(p, rig.pelvis, pelvis, pelvisTilt);
  const spine = p => {
    if (p[1] <= rig.neckBase[1]) return neck(p);
    if (p[1] >= rig.pelvis[1]) return hip(p);
    const lower = p[1] >= rig.chest[1];
    const [from, to, target, startTilt, endTilt] = lower
      ? [rig.pelvis, rig.chest, pelvis, pelvisTilt, chestTilt]
      : [rig.chest, rig.neckBase, chest, chestTilt, neckTilt];
    const t = (p[1] - from[1]) / (to[1] - from[1]);
    return rotateAbout(p, blend(from, to, t), spinePoint(from, to, target, startTilt, endTilt, t), mix(startTilt, endTilt, t));
  };
  const legs = rig.legs && Object.fromEntries(SIDES.map(side => {
    const leg = rig.legs[side], target = hip(leg.hip);
    return [side, legPose(leg, [target[0] - leg.hip[0], target[1] - leg.hip[1]], pose.footLock === 'both' || pose.footLock === side)];
  }));
  const leftFirst = !legs || rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const hipStart = legs ? Math.min(...SIDES.map(side => rig.legs[side].hip[1])) : rig.pelvis[1];
  const hipBand = legs ? Math.min(...SIDES.map(side => rig.legs[side].knee[1] - rig.legs[side].hip[1])) * .48 : 1;
  const legMid = legs ? (rig.legs.left.hip[0] + rig.legs.right.hip[0]) / 2 : rig.pelvis[0];
  const legGap = legs ? Math.max(1, Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]) * .08) : 1;
  const arms = Object.fromEntries(SIDES.map(side => {
    const sign = (side === 'left') === leftFirst ? -1 : 1;
    const shoulder = shoulders[side] ?? rig.arms?.[side]?.shoulder ?? [rig.chest[0] + sign * span * .44, rig.chest[1]];
    const target = spine(shoulder);
    return [side, p => rotateAbout(p, shoulder, target, chestTilt * (1 - pose.armGravity))];
  }));
  const map = ({ region }, p) => {
    if (region === 'neck' || region === 'head_mount') return neck(p);
    if (region.startsWith('arm_')) return arms[region.slice(4)](p);
    if (region === 'skirt') {
      const hem = smooth(rig.pelvis[1], rig.pelvis[1] + span, p[1]);
      return rotateAbout(p, rig.pelvis, pelvis, pelvisTilt * (1 + .55 * pose.skirtFollow * hem));
    }
    if (legs && (region === 'legs' || region.startsWith('leg_'))) {
      let point;
      if (region === 'legs') {
        const right = smooth(legMid - legGap, legMid + legGap, p[0]);
        point = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
      } else point = legs[region.slice(4)].map(p);
      return blend(hip(p), point, smooth(hipStart, hipStart + hipBand, p[1]));
    }
    return region === 'pelvis' ? hip(p) : spine(p);
  };
  return { map, pelvis, chest, neckBase, headPivot: neck(rig.headPivot), legs };
}

export function solveBodyZ(source, calibration, plan, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  const mount = doc.parts.find(part => part.id === doc.headMount?.nodeId && part.role === 'head_mount');
  if (!mount) throw Error('身体 Z 轴需要可变形的 head_mount 部件');
  if (!object(inputs)) throw Error('solveZ 须为对象');
  const { neg = {}, pos = {}, ...common } = inputs;
  if (!object(neg) || !object(pos)) throw Error('solveZ.neg / pos 须为对象');
  const defaults = suggestBodyZ(rig, plan);
  const poses = Object.fromEntries(Z_DIRECTIONS.map((side, index) => {
    const footLock = calibration.solveY?.[index === 0 ? 'down' : 'up']?.footLock ?? defaults.footLock;
    const pose = validateBodyZPose({ ...common, ...{ neg, pos }[side] }, rig.framing, { ...defaults, footLock });
    if (pose.chestTiltDeg + pose.neckTiltDeg <= 0) throw Error('胸腔与颈部合计倾角须大于零，以保持 plan.binding.z 的方向');
    return [side, pose];
  }));
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) throw Error('以下图层尚未指定身体归属，请设置 assignments：' + unassigned.join('、'));
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true, axis: 'z' });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const polarity = zPolarity(plan);
  const diagnostics = { z: {} };
  const pivot = doc.headMount.pivot;
  const tangent = [pivot[0], pivot[1] - Math.max(8, (mount.bbox[3] - mount.bbox[1]) * .25)];
  for (const [index, side] of Z_DIRECTIONS.entries()) {
    const sign = index === 0 ? -1 : 1, pose = poses[side];
    const result = solve(pose, factor => bodyZFrame(rig, pose, sign * polarity * factor, shoulders), {
      end: sign * BODY_AXIS_LIMIT,
      inspectPose(node, deform) {
        if (node !== mount) return;
        const a = deform(pivot), b = deform(tangent);
        const angle = Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI;
        if (Math.abs(angle) >= headMountTiltLimit - .01) return 'head-mount-tilt';
      },
    });
    for (const [i, { node }] of rows.entries()) {
      node.keyformsZ ??= {};
      node.keyformsZ[sign * 5] = result.samples[0][i];
      node.keyformsZ[sign * 10] = result.samples[1][i];
    }
    const headMountTiltDeg = evaluateHeadMountPose(doc, 0, 0, sign * BODY_AXIS_LIMIT).rotationDeg;
    diagnostics.z[side] = { ...result.diagnostic, headMountTiltDeg };
  }
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyAngleZ');
  const parameter = { ...current, id: 'ParamBodyAngleZ', name: current?.name ?? '身体侧倾 Z', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: [...BODY_Z_KEYS] };
  delete parameter.status;
  doc.parameters = current ? parameters.map(p => p === current ? parameter : p) : [...parameters, parameter];
  persistBodyHeadCoupling(doc, 'z', options.headCoupling);
  doc.secondaryCoupling = resolveBodySecondaryCoupling(doc);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses, diagnostics };
}

export function bodyRigPose(rig, poses, diagnostics, y, xState, zState) {
  const side = y < 0 ? 'down' : 'up';
  const pose = poses?.[side] ?? validateBodyYPose({ pelvisDrop: 0 }, rig.framing);
  const factor = diagnostics?.y?.[side]?.factor ?? 1;
  const frame = bodyYFrame(rig, pose, clamp(Math.abs(y) / BODY_AXIS_LIMIT) * factor);
  const x = xState?.value ?? 0, xSide = x < 0 ? 'neg' : 'pos';
  const xPose = x && xState?.poses[xSide];
  const xFrame = xPose && bodyXFrame(rig, xPose, clamp(x / BODY_AXIS_LIMIT, -1, 1) * xPolarity(xState.plan) *
    (xState.diagnostics?.x[xSide]?.factor ?? 1));
  const z = zState?.value ?? 0, zSide = z < 0 ? 'neg' : 'pos';
  const zPose = z && zState?.poses[zSide];
  const zFrame = zPose && bodyZFrame(rig, zPose, clamp(z / BODY_AXIS_LIMIT, -1, 1) * zPolarity(zState.plan) *
    (zState.diagnostics?.z[zSide]?.factor ?? 1));
  const add = (rest, point, ...others) => others.reduce((p, other) => other
    ? [p[0] + other[0] - rest[0], p[1] + other[1] - rest[1]] : p, point);
  const spine = Object.fromEntries(['pelvis', 'chest', 'neckBase', 'headPivot'].map(key => [
    key, add(rig[key], frame[key], xFrame && xFrame[key], zFrame && zFrame[key]),
  ]));
  const legs = frame.legs && Object.fromEntries(SIDES.map(side => {
    const points = Object.fromEntries(['hip', 'knee', 'ankle', 'contact'].map(key => [
      key, add(rig.legs[side][key], frame.legs[side][key], xFrame && xFrame.legs[side][key], zFrame && zFrame.legs[side][key]),
    ]));
    const locked = (y !== 0 || !xFrame && !zFrame ? frame.legs[side].locked : true) &&
      (!xFrame || xFrame.legs[side].locked) && (!zFrame || zFrame.legs[side].locked);
    return [side, { ...points, locked }];
  }));
  return { ...spine, legs };
}
