import { BODY_AXIS_LIMIT } from '../body-nine-axis-model.js';

export { BODY_AXIS_LIMIT };
export const BODY_Y_KEYS = [-10, -5, 0, 5, 10];
export const BODY_KNEE_INWARD_KEYS = [0, 5, 10];
export const BODY_X_KEYS = [-10, -5, 0, 5, 10];
export const BODY_Z_KEYS = [-10, -5, 0, 5, 10];
export const BODY_LEAN_KEYS = [-10, -5, 0, 5, 10];
export const MIN_BODY_JACOBIAN = 0.28;
export const SIDES = ['left', 'right'];
export const REGIONS = ['upper_body', 'pelvis', 'legs', 'leg_left', 'leg_right', 'arm_left', 'arm_right', 'skirt', 'neck', 'head_mount'];

export const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const blend = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
export const smooth = (a, b, y) => {
  if (a === b) return y >= b ? 1 : 0;
  const t = clamp((y - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const angle = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
export const deltaAngle = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
export const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
export const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
export const point = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
export const between = (v, a, b) => Number.isFinite(v) && a <= v && v <= b;
export const tuple = values => Array.from({ length: values.length / 2 }, (_, i) => [values[i * 2], values[i * 2 + 1]]);
export const translated = (p, drop) => [p[0], p[1] + drop];
export const rotateAbout = (p, from, target, radians) => {
  const dx = p[0] - from[0], dy = p[1] - from[1], c = Math.cos(radians), s = Math.sin(radians);
  return [target[0] + dx * c - dy * s, target[1] + dx * s + dy * c];
};

export function xPolarity(plan) {
  const binding = plan?.binding?.x;
  if (binding !== 'forward' && binding !== 'reverse') throw Error('身体方案缺少有效的 binding.x');
  return binding === 'forward' ? 1 : -1;
}

export function zPolarity(plan) {
  const binding = plan?.binding?.z;
  if (binding !== 'forward' && binding !== 'reverse') throw Error('身体方案缺少有效的 binding.z');
  return binding === 'forward' ? 1 : -1;
}

// Frontal perspective leg compression/extension for pure straight-leg Body Y.
// On crouch (dy > 0), thigh foreshortening absorbs `thighRatio` of vertical drop while
// shin absorbs `1 - thighRatio`, keeping knees vertically straight and ankles locked.
export function bodyYLegPose(rest, dy, locked, thighRatio = 0.68, legacyKnee) {
  if (!locked || dy === 0) {
    const move = ([x, y]) => [x, y + dy];
    return {
      hip: move(rest.hip), knee: move(rest.knee), ankle: move(rest.ankle), contact: move(rest.contact),
      locked, reachable: true, map: move, hipDeg: 0, kneeDeg: 0, ankleDeg: 0,
    };
  }
  const hipToKneeY = Math.max(1, rest.knee[1] - rest.hip[1]);
  const kneeToAnkleY = Math.max(1, rest.ankle[1] - rest.knee[1]);
  const hipToAnkleY = Math.max(1, rest.ankle[1] - rest.hip[1]);
  const reachable = dy <= hipToAnkleY * .28 && dy >= -hipToAnkleY * .14;
  const uKnee = clamp(kneeToAnkleY / hipToAnkleY, .18, .82);
  // On crouch, thigh absorbs `thighRatio`; on lift, keep extension gentler and nearly uniform.
  const kneeDropShare = dy > 0
    ? clamp(1 - thighRatio, .16, .60)
    : clamp(1 - mix(.5, thighRatio, .35), .30, .55);
  const power = clamp(Math.log(kneeDropShare) / Math.log(uKnee), 1.0, 3.2);
  const restCenterX = y => y <= rest.knee[1]
    ? mix(rest.hip[0], rest.knee[0], clamp((y - rest.hip[1]) / hipToKneeY))
    : mix(rest.knee[0], rest.ankle[0], clamp((y - rest.knee[1]) / kneeToAnkleY));
  const mapY = y => {
    if (y <= rest.hip[1]) return y + dy;
    if (y >= rest.ankle[1]) return y;
    const u = clamp((rest.ankle[1] - y) / hipToAnkleY);
    return y + dy * Math.pow(u, power);
  };
  const legacyStyle = legacyKnee?.style;
  const legacyBend = legacyKnee?.bend ?? 0;
  let kneeShiftX = 0;
  if (dy > 0 && (legacyStyle === 'inward' || legacyStyle === 'outward') && legacyBend > 0) {
    const sideSign = Math.sign(rest.knee[0] - legacyKnee.pelvisX) || Math.sign(rest.hip[0] - legacyKnee.pelvisX) || 1;
    kneeShiftX = (legacyStyle === 'inward' ? -sideSign : sideSign) * Math.min(hipToAnkleY * .14, dy * .42 * legacyBend);
  }
  const kneeWeight = y => {
    if (!kneeShiftX || y <= rest.hip[1] || y >= rest.ankle[1]) return 0;
    return y <= rest.knee[1] ? smooth(rest.hip[1], rest.knee[1], y) : 1 - smooth(rest.knee[1], rest.ankle[1], y);
  };
  const hipTarget = [rest.hip[0], rest.hip[1] + dy];
  const kneeTarget = [rest.knee[0] + kneeShiftX, mapY(rest.knee[1])];
  const ankleTarget = [...rest.ankle];
  const a = deltaAngle(angle(hipTarget, kneeTarget), angle(rest.hip, rest.knee));
  const b = deltaAngle(angle(kneeTarget, ankleTarget), angle(rest.knee, rest.ankle));
  const compress = Math.max(0, dy) / hipToAnkleY;
  const map = p => {
    const py = mapY(p[1]);
    if (p[1] >= rest.ankle[1]) return [p[0], p[1]];
    const cxRest = restCenterX(p[1]);
    // Gentle perspective fullness across foreshortened thigh and forward-projecting knee on crouch.
    const upperFull = 1 - smooth(rest.hip[1], rest.ankle[1], p[1]);
    const kneeBell = Math.exp(-(((p[1] - rest.knee[1]) / Math.max(1, hipToKneeY * .45)) ** 2));
    const fullness = dy > 0 ? 1 + Math.min(.032, compress * .16) * (upperFull * .7 + kneeBell * .35) : 1;
    return [cxRest + kneeShiftX * kneeWeight(p[1]) + (p[0] - cxRest) * fullness, py];
  };
  return {
    hip: hipTarget, knee: kneeTarget, ankle: ankleTarget, contact: [...rest.contact],
    locked: true, reachable, map,
    hipDeg: a * 180 / Math.PI, kneeDeg: deltaAngle(b, a) * 180 / Math.PI, ankleDeg: -b * 180 / Math.PI,
  };
}

// Orthogonal inward-knee articulation for ParamBodyKneeInward (0..+10).
// Shifts knees inward toward pelvis centerline while strictly locking hips and feet.
export function bodyKneeInwardLegPose(rest, inwardPx, locked, pelvisX) {
  if (!inwardPx) {
    const keep = ([x, y]) => [x, y];
    return {
      hip: [...rest.hip], knee: [...rest.knee], ankle: [...rest.ankle], contact: [...rest.contact],
      locked, reachable: true, map: keep, hipDeg: 0, kneeDeg: 0, ankleDeg: 0,
    };
  }
  const hipToAnkleY = Math.max(1, rest.ankle[1] - rest.hip[1]);
  const sideSign = Math.sign(rest.knee[0] - pelvisX) || Math.sign(rest.hip[0] - pelvisX) || Math.sign(rest.contact[0] - pelvisX) || 1;
  const shiftX = -sideSign * inwardPx;
  const reachable = Math.abs(inwardPx) <= hipToAnkleY * .22;
  const kneeWeight = y => {
    if (y <= rest.hip[1] || y >= rest.ankle[1]) return 0;
    const up = smooth(rest.hip[1], rest.knee[1], y);
    const down = 1 - smooth(rest.knee[1], rest.ankle[1], y);
    return y <= rest.knee[1] ? up : down;
  };
  const hipTarget = [...rest.hip];
  const kneeTarget = [rest.knee[0] + shiftX, rest.knee[1]];
  const ankleTarget = [...rest.ankle];
  const a = deltaAngle(angle(hipTarget, kneeTarget), angle(rest.hip, rest.knee));
  const b = deltaAngle(angle(kneeTarget, ankleTarget), angle(rest.knee, rest.ankle));
  const map = p => {
    if (p[1] <= rest.hip[1] || p[1] >= rest.ankle[1]) return [p[0], p[1]];
    return [p[0] + shiftX * kneeWeight(p[1]), p[1]];
  };
  return {
    hip: hipTarget, knee: kneeTarget, ankle: ankleTarget, contact: [...rest.contact],
    locked, reachable, map,
    hipDeg: a * 180 / Math.PI, kneeDeg: deltaAngle(b, a) * 180 / Math.PI, ankleDeg: -b * 180 / Math.PI,
  };
}

export function legPose(rest, [dx, dy], locked) {
  const offset = ([x, y]) => [x + dx, y + dy];
  const { contact } = rest, hip = offset(rest.hip);
  let knee = offset(rest.knee), ankle = offset(rest.ankle);
  const thigh = distance(rest.hip, rest.knee), shin = distance(rest.knee, rest.ankle);
  const restKnee = deltaAngle(angle(rest.knee, rest.ankle), angle(rest.hip, rest.knee));
  let reachable = true;
  if (locked && (dx !== 0 || dy !== 0)) {
    ankle = rest.ankle;
    const span = distance(hip, ankle);
    const maxRigid = thigh + shin;
    // Straight or near-straight standing legs (|restKnee| < 0.08 rad) have an infinite-slope acos
    // singularity in 2-bone IK; track the hip-to-ankle chord while carrying the rotated neutral
    // knee offset so small calibrated bends stay continuous through neutral.
    if (Math.abs(restKnee) < .08 || span >= maxRigid - 1e-8) {
      reachable = span > 1e-8 && span >= maxRigid * .72 && span <= maxRigid * 1.06 + 1e-8;
      const ratio = thigh / Math.max(1e-8, maxRigid);
      const restChord = blend(rest.hip, rest.ankle, ratio);
      const ox = rest.knee[0] - restChord[0], oy = rest.knee[1] - restChord[1];
      const chordRot = deltaAngle(angle(hip, ankle), angle(rest.hip, rest.ankle));
      const cc = Math.cos(chordRot), ss = Math.sin(chordRot);
      const stretchTaper = span > maxRigid ? clamp(1 - (span - maxRigid) / Math.max(1, maxRigid * .04)) : 1;
      const chord = blend(hip, ankle, ratio);
      knee = [
        chord[0] + (ox * cc - oy * ss) * stretchTaper,
        chord[1] + (ox * ss + oy * cc) * stretchTaper,
      ];
    } else {
      reachable = span > 1e-8 && span >= Math.abs(thigh - shin) - 1e-8 && span <= maxRigid + 1e-8;
      const bend = (rest.kneeBendSign ?? (Math.sign(restKnee) || 1))
        * Math.acos(clamp((span ** 2 - thigh ** 2 - shin ** 2) / (2 * thigh * shin), -1, 1));
      const direction = angle(hip, ankle) - Math.atan2(shin * Math.sin(bend), thigh + shin * Math.cos(bend));
      knee = [hip[0] + thigh * Math.cos(direction), hip[1] + thigh * Math.sin(direction)];
    }
  }
  const a = deltaAngle(angle(hip, knee), angle(rest.hip, rest.knee));
  const b = deltaAngle(angle(knee, ankle), angle(rest.knee, rest.ankle));
  const soft = rest.softness ?? .65;
  const kneeBand = Math.min(rest.knee[1] - rest.hip[1], rest.ankle[1] - rest.knee[1]) * mix(.22, .52, soft);
  const ankleBand = (rest.ankle[1] - rest.knee[1]) * mix(.19, .42, soft);
  const foot = p => [p[0] + ankle[0] - rest.ankle[0], p[1] + ankle[1] - rest.ankle[1]];
  const map = p => {
    const y = p[1];
    const kneeMix = smooth(rest.knee[1] - kneeBand, rest.knee[1] + kneeBand, y);
    const ankleMix = smooth(rest.ankle[1] - ankleBand, rest.ankle[1], y);
    if (ankleMix === 1) return foot(p);
    return blend(blend(rotateAbout(p, rest.hip, hip, a), rotateAbout(p, rest.knee, knee, b), kneeMix), foot(p), ankleMix);
  };
  return { hip, knee, ankle, contact: foot(contact), locked, reachable, map,
    hipDeg: a * 180 / Math.PI, kneeDeg: deltaAngle(b, a) * 180 / Math.PI, ankleDeg: -b * 180 / Math.PI };
}
