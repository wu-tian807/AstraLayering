import {
  bodyParentPoint, createBodyPointDeformer, lattice, refine, resolveBodyHeadCoupling,
  validateBodyHeadCoupling, warpPoint,
} from '../../shared/body-nine-axis-model.js';
import {
  MIN_BODY_JACOBIAN, REGIONS, SIDES, angle, between, blend, clamp, cross, deltaAngle,
  distance, mix, object, point, tuple,
} from '../../shared/body-pose/common.js';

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
      // Place the rest knee cleanly along the leg's neutral centerline (no outward O-leg bias).
      const knee = [mix(hip[0], ankle[0], .5), mix(hip[1], ankle[1], .50)];
      return [side, { hip, knee, ankle, contact: [contactX, end], softness: .65 }];
    }));
  }
  return validateBodyRig(rig, doc);
}

export function bodyProportionMetrics(rig, headMetrics) {
  const torsoSpanPx = Math.max(1, rig.pelvis[1] - rig.neckBase[1]);
  const neckSpanPx = Math.max(1, rig.neckBase[1] - rig.headPivot[1]);
  const footY = rig.legs ? Math.max(rig.legs.left.contact[1], rig.legs.right.contact[1]) : null;
  const measuredHead = Number.isFinite(headMetrics?.headHeightPx) && headMetrics.headHeightPx > 8 ? headMetrics.headHeightPx : null;
  const headHeightPx = measuredHead ?? Math.max(
    neckSpanPx * 2,
    rig.headPivot[1] * .88,
    footY ? (footY - rig.pelvis[1]) * .22 : torsoSpanPx * .75,
  );
  const crownTopY = Number.isFinite(headMetrics?.crownTopY) ? headMetrics.crownTopY : 0;
  const totalHeightPx = footY === null ? null : Math.max(headHeightPx, footY - crownTopY);
  const headBodyRatio = totalHeightPx === null ? null : totalHeightPx / Math.max(1, headHeightPx);
  const torsoToHeadRatio = torsoSpanPx / Math.max(1, headHeightPx);
  const slenderness = clamp((torsoToHeadRatio - .55) / (1.30 - .55));
  const round2 = value => Math.round(value * 100) / 100;
  return {
    framing: rig.framing,
    torsoSpanPx: Math.round(torsoSpanPx * 10) / 10,
    neckSpanPx: Math.round(neckSpanPx * 10) / 10,
    headHeightPx: Math.round(headHeightPx * 10) / 10,
    headHeightSource: measuredHead ? 'head_model' : 'rig_estimate',
    headBodyRatio: headBodyRatio === null ? null : round2(headBodyRatio),
    torsoToHeadRatio: round2(torsoToHeadRatio),
    slenderness: round2(slenderness),
  };
}

export function bodyArmShoulders(doc, rig, bindings) {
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

// Sample endpoints and projections between them to estimate separation of the artwork's lower leg envelopes.
export function legClearance(frame, radii) {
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

const FIELDS = ['keyforms', 'keyformsY', 'keyformsZ', 'keyformsLean', 'keyformsKneeInward', 'keyformsXY', 'keyformsXZ', 'keyformsYZ'];

export function subdivide(node, replacedSides, minCols = 0) {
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

export function prepareBodyMotion(doc, rig, bindings, { pairedFeet = false, axis = 'x' } = {}) {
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
        ? bodyParentPoint(doc, node, axis === 'x' ? key : 0, 0, axis === 'z' ? key : 0, ...p, inverse,
          axis === 'lean' ? key : 0, axis === 'kneeInward' ? key : 0) : p,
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
  gain.y = axis === 'y' ? coupling.gain?.y ?? defaults.gain.y : defaults.gain.y;
  if (axis !== 'y') gain.x = axis === 'x' ? coupling.gain?.x ?? defaults.gain.x : defaults.gain.x;
  if (axis === 'z') gain.z = coupling.gain?.z ?? defaults.gain.z;
  doc.headCoupling = { gain, lagMs: coupling.lagMs ?? defaults.lagMs };
}
