import {
  SIDES, between, blend, bodyKneeInwardLegPose, bodyYLegPose, clamp, mix, object, smooth, translated,
} from './common.js';

export function validateBodyYPose(pose, framing) {
  if (!object(pose) || !Number.isFinite(pose.pelvisDrop)) throw Error('Body Y 需要有限的 pelvisDrop 像素值');
  const {
    pelvisDrop, upperPitch = 0, shoulderShift = 0, footLock = 'both',
    thighRatio = 0.68, skirtDrop = 1.0,
    headDropPx = 0, armLiftDeg = 0, skirtFlare = 0, muscleFlow = 0,
  } = pose;
  if (!between(upperPitch, -12, 12) || !Number.isFinite(shoulderShift)
    || !['both', 'left', 'right', 'none'].includes(footLock)
    || !between(thighRatio, 0.5, 0.82) || !between(skirtDrop, 0.5, 1.15)
    || !between(headDropPx, -20, 30) || !between(armLiftDeg, -10, 12)
    || !between(skirtFlare, -.1, .15) || !between(muscleFlow, 0, 1.5)) {
    throw Error('Body Y 参数超限：俯仰须在 ±12°、thighRatio 须在 0.5–0.82、skirtDrop 须在 0.5–1.15、headDropPx 须在 -20–30、armLiftDeg 须在 -10–12、skirtFlare 须在 -0.1–0.15、muscleFlow 须在 0–1.5，且 footLock 须有效');
  }
  return {
    pelvisDrop, upperPitch, shoulderShift,
    footLock: framing === 'full-body' ? footLock : 'none',
    thighRatio: framing === 'full-body' ? thighRatio : 0.68,
    skirtDrop,
    headDropPx, armLiftDeg, skirtFlare, muscleFlow,
  };
}

export function validateBodyKneeInwardPose(pose, framing) {
  if (framing !== 'full-body') {
    return { kneeInwardPx: 0, thighFollow: 0.65, skirtInwardFollow: 0.25, footLock: 'none' };
  }
  if (!object(pose) || !Number.isFinite(pose.kneeInwardPx)) throw Error('腿部内扣需要有限的 kneeInwardPx 像素值');
  const {
    kneeInwardPx, thighFollow = 0.65, skirtInwardFollow = 0.25, footLock = 'both',
  } = pose;
  if (!between(kneeInwardPx, 0, 90) || !between(thighFollow, 0, 1)
    || !between(skirtInwardFollow, 0, 1) || !['both', 'left', 'right', 'none'].includes(footLock)) {
    throw Error('腿部内扣参数超限：kneeInwardPx 须在 0–90、thighFollow 与 skirtInwardFollow 须在 0–1，且 footLock 须有效');
  }
  return { kneeInwardPx, thighFollow, skirtInwardFollow, footLock };
}

export function bodyYFrame(rig, pose, amount, shoulders = {}) {
  const drop = pose.pelvisDrop * amount;
  const span = Math.max(1, rig.pelvis[1] - rig.neckBase[1]);
  const hipSpan = rig.legs ? Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]) : 1;
  const shoulderSpan = Math.max(0, ...SIDES.map(side => Math.abs((rig.arms?.[side]?.shoulder[0] ?? rig.chest[0]) - rig.chest[0])));
  const width = Math.max(1, span * .56, hipSpan * .72, shoulderSpan);
  const shoulderShift = pose.shoulderShift * amount;
  const hDrop = (pose.headDropPx ?? 0) * amount;
  const armLift = (pose.armLiftDeg ?? 0) * amount * Math.PI / 180;
  const flare = (pose.skirtFlare ?? 0) * amount;
  const muscle = pose.muscleFlow ?? 0;
  const tilt = pose.upperPitch * amount * Math.PI / 180;
  const sinTilt = Math.sin(tilt);
  const yDir = Math.sign(pose.pelvisDrop) || Math.sign(pose.upperPitch) || 1;
  const muscleDrive = muscle > 0
    ? yDir * amount * muscle * clamp(Math.abs(pose.pelvisDrop) / Math.max(12, span * .16) + Math.abs(pose.upperPitch) / 10, .35, 1.25)
    : 0;
  const upper = y => 1 - smooth(rig.chest[1], rig.pelvis[1], y);
  const torsoUpper = y => 1 - smooth(rig.neckBase[1], rig.pelvis[1], y);
  const depthTaper = y => smooth(rig.neckBase[1], rig.chest[1], y) * upper(y);
  // 3D pitch foreshortening for v2 Body Y poses (preserve legacy pitch alignment on old rig.json records).
  const hasPitchPerspective = pose.skirtDrop !== undefined;
  const pitchDrop = hasPitchPerspective ? span * .24 * sinTilt : 0;
  const pitchScaleX = y => {
    if (!hasPitchPerspective || !sinTilt) return 1;
    const upperFlare = smooth(rig.neckBase[1], mix(rig.neckBase[1], rig.chest[1], .75), y);
    const lever = mix(1, -.32, smooth(rig.chest[1], rig.pelvis[1], y));
    const lowerFade = 1 - smooth(rig.pelvis[1], rig.pelvis[1] + span * .35, y);
    return 1 + clamp(.32 * sinTilt * upperFlare * lever * lowerFade, -.06, .06);
  };
  const thighRatio = pose.thighRatio ?? 0.68;
  const skirtDrop = pose.skirtDrop ?? 1.0;
  const legacyKnee = pose.kneeStyle === 'inward' || pose.kneeStyle === 'outward'
    ? { style: pose.kneeStyle, bend: pose.kneeBend ?? 0.65, pelvisX: rig.pelvis[0] }
    : undefined;
  const legs = rig.framing === 'full-body' ? Object.fromEntries(SIDES.map(side => {
    const locked = pose.footLock === 'both' || pose.footLock === side;
    return [side, bodyYLegPose(rig.legs[side], drop, locked, thighRatio, legacyKnee)];
  })) : undefined;
  const shoulderY = drop + shoulderShift + pitchDrop;
  const hipStart = legs ? Math.min(...SIDES.map(s => rig.legs[s].hip[1])) : rig.pelvis[1];
  const hipBand = legs ? Math.min(...SIDES.map(s => rig.legs[s].knee[1] - rig.legs[s].hip[1])) * .48 : 1;
  const hipWidth = Math.max(1, hipSpan * .55);
  const legMidX = legs ? (rig.legs.left.hip[0] + rig.legs.right.hip[0]) / 2 : rig.pelvis[0];
  const legMidBand = Math.max(8, hipSpan * .32);
  const leftFirst = !legs || rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const spineCenterX = y => mix(rig.chest[0], rig.pelvis[0], smooth(rig.chest[1], rig.pelvis[1], y));
  // Soft-tissue counter-flow for Y- (crouch) and Y+ (lift):
  // Y-: front chest & collarbone press slightly down, outer side-waist & trapezius arch gently up;
  // Y+: front chest & collarbone arch up, outer side-waist drops, trapezius tucks.
  const muscleOffset = (x, y) => {
    if (!muscleDrive) return [0, 0];
    const cx = spineCenterX(y);
    const r = clamp(Math.abs(x - cx) / Math.max(1, width * .85));
    const chestMidBand = smooth(rig.neckBase[1], rig.chest[1], y)
      * (1 - smooth(rig.pelvis[1] - span * .08, rig.pelvis[1] + span * .18, y));
    const chestRollY = span * .028 * muscleDrive * chestMidBand * (.55 - r * r);
    const upperBand = (1 - smooth(mix(rig.neckBase[1], rig.chest[1], .35), rig.chest[1] + span * .1, y))
      * smooth(rig.headPivot[1], rig.neckBase[1], y);
    const collarCenter = 1 - smooth(.12, .45, r);
    const trapeziusBell = Math.exp(-(((r - .56) / .22) ** 2));
    const collarTrapY = span * muscleDrive * upperBand * (.018 * collarCenter - .014 * trapeziusBell);
    const outerShoulder = smooth(.55, .95, r) * (1 - smooth(rig.chest[1], rig.pelvis[1], y));
    const shoulderDropY = span * .014 * Math.abs(muscleDrive) * outerShoulder;
    return [0, chestRollY + collarTrapY + shoulderDropY];
  };
  // Cylindrical pitch perspective arc on the torso so mid-plane clothing/collar/belt
  // curves downward (U-arc) on pitch-down and upward (cap-arc) on pitch-up.
  const pitchArcY = (x, y) => {
    if (!sinTilt) return 0;
    const cx = spineCenterX(y);
    const r = clamp(Math.abs(x - cx) / Math.max(1, width * .85));
    const band = smooth(rig.headPivot[1], rig.neckBase[1], y)
      * (1 - smooth(rig.pelvis[1] + span * .12, rig.pelvis[1] + span * .45, y));
    return span * .09 * sinTilt * (.60 - r * r) * band;
  };
  const shared = p => {
    const right = smooth(rig.pelvis[0] - hipWidth, rig.pelvis[0] + hipWidth, p[0]);
    const legsPoint = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
    return blend(translated(p, drop), legsPoint, smooth(hipStart - hipBand * .35, hipStart + hipBand, p[1]));
  };
  const upperPoint = (p, depth = 'mid') => {
    const radius = span * .48;
    const section = Math.sqrt(1 - clamp(Math.abs(p[0] - rig.chest[0]) / radius) ** 2);
    const z = typeof depth === 'number' ? clamp(depth, -radius, radius) : depth === 'front' ? span * .26 : depth === 'back' ? -span * .26 : 0;
    const [mx, my] = muscleOffset(p[0], p[1]);
    const cx = spineCenterX(p[1]);
    const sx = pitchScaleX(p[1]);
    // Forward pitch (+tilt) moves front layers (+z) downward (+Y) and back layers (-z) upward (-Y).
    const zShift = section * z * sinTilt * depthTaper(p[1]);
    return [cx + (p[0] - cx) * sx + mx, p[1] + drop + shoulderShift * upper(p[1]) + pitchDrop * torsoUpper(p[1]) + zShift + pitchArcY(p[0], p[1]) + my];
  };
  const arms = armLift ? Object.fromEntries(SIDES.map(side => {
    const fallbackSide = (side === 'left') === leftFirst ? -1 : 1;
    const shoulder = shoulders[side] ?? rig.arms?.[side]?.shoulder ?? [rig.chest[0] + fallbackSide * width * .78, rig.chest[1]];
    const [sx, sy] = shoulder;
    const canvasSide = Math.sign(sx - rig.chest[0]) || fallbackSide;
    const angleRad = -canvasSide * armLift;
    const c = Math.cos(angleRad), s = Math.sin(angleRad);
    return [side, (p, depth = 'mid') => {
      const dx = p[0] - sx, dy = p[1] - sy;
      const target = upperPoint(shoulder, depth);
      return [target[0] + dx * c - dy * s, target[1] + dx * s + dy * c];
    }];
  })) : null;
  const map = (binding, p) => {
    const { region, depth = 'mid' } = binding;
    // Keep neck intact on shoulderY while foreground head_mount shifts by hDrop for gentle chin tuck.
    if (region === 'head_mount') return translated(p, shoulderY + hDrop);
    if (region === 'neck') return translated(p, shoulderY);
    if (legs && region === 'legs') {
      const right = smooth(legMidX - legMidBand, legMidX + legMidBand, p[0]);
      const pairPoint = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
      return blend(shared(p), pairPoint, smooth(hipStart, hipStart + hipBand, p[1]));
    }
    if (legs && region.startsWith('leg_')) {
      const seam = smooth(hipStart, hipStart + hipBand, p[1]);
      return blend(shared(p), legs[region.slice(4)].map(p), seam);
    }
    if (region === 'skirt') {
      // Skirt and hanging coat hems drop with pelvis gravity (`skirtDrop`, default 1.0) so the hem
      // slides cleanly down toward the knees while thighs foreshorten underneath.
      const hem = smooth(rig.pelvis[1], rig.pelvis[1] + span * 1.1, p[1]);
      const yDrop = drop * mix(1, skirtDrop, hem);
      const radius = span * .48;
      const z = typeof depth === 'number' ? clamp(depth, -radius, radius) : depth === 'front' ? span * .14 : depth === 'back' ? -span * .14 : 0;
      const zShift = z * sinTilt * (.35 + .65 * hem);
      const x = flare ? rig.pelvis[0] + (p[0] - rig.pelvis[0]) * (1 + flare * hem) : p[0];
      return [x, p[1] + yDrop + zShift];
    }
    if (legs && region === 'pelvis') return shared(p);
    if (arms && region.startsWith('arm_')) return arms[region.slice(4)](p, depth);
    const radius = span * .48;
    const section = Math.sqrt(1 - clamp(Math.abs(p[0] - rig.chest[0]) / radius) ** 2);
    const z = typeof depth === 'number' ? clamp(depth, -radius, radius) : depth === 'front' ? span * .26 : depth === 'back' ? -span * .26 : 0;
    const armSide = region.startsWith('arm_') ? region.slice(4) : null;
    const shoulder = armSide ? (shoulders[armSide] ?? rig.arms?.[armSide]?.shoulder) : null;
    const shiftWeight = upper(shoulder ? shoulder[1] : p[1]);
    const pitchWeight = torsoUpper(shoulder ? shoulder[1] : p[1]);
    const isArm = !!armSide;
    const [mx, my] = isArm ? [0, 0] : muscleOffset(p[0], p[1]);
    const arc = isArm ? 0 : pitchArcY(p[0], p[1]);
    const cx = spineCenterX(shoulder ? shoulder[1] : p[1]);
    const sx = isArm ? 1 : pitchScaleX(p[1]);
    const armShiftX = shoulder ? (cx + (shoulder[0] - cx) * pitchScaleX(shoulder[1]) - shoulder[0]) : 0;
    return [cx + (p[0] - cx) * sx + armShiftX + mx, p[1] + drop + shoulderShift * shiftWeight + pitchDrop * pitchWeight + section * z * sinTilt * depthTaper(p[1]) + arc + my];
  };
  return {
    map, legs, pelvis: translated(rig.pelvis, drop), chest: map({ region: 'upper_body' }, rig.chest),
    neckBase: translated(rig.neckBase, shoulderY), headPivot: translated(rig.headPivot, shoulderY + hDrop),
  };
}

// Orthogonal inward-knee deformation for ParamBodyKneeInward (0..+10).
export function bodyKneeInwardFrame(rig, pose, amount) {
  const inwardPx = (pose.kneeInwardPx ?? 0) * amount;
  if (rig.framing !== 'full-body' || !rig.legs || !inwardPx) {
    const legs = rig.legs && Object.fromEntries(SIDES.map(side => [side, bodyKneeInwardLegPose(rig.legs[side], 0, true, rig.pelvis[0])]));
    return {
      map: (_, p) => [p[0], p[1]], legs,
      pelvis: [...rig.pelvis], chest: [...rig.chest], neckBase: [...rig.neckBase], headPivot: [...rig.headPivot],
    };
  }
  const hipSpan = Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]);
  const hipStart = Math.min(...SIDES.map(s => rig.legs[s].hip[1]));
  const hipBand = Math.min(...SIDES.map(s => rig.legs[s].knee[1] - rig.legs[s].hip[1])) * .48;
  const hipWidth = Math.max(1, hipSpan * .55);
  const legMidX = (rig.legs.left.hip[0] + rig.legs.right.hip[0]) / 2;
  const legMidBand = Math.max(8, hipSpan * .32);
  const leftFirst = rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const thighFollow = pose.thighFollow ?? 0.65;
  const skirtInwardFollow = pose.skirtInwardFollow ?? 0.25;
  const legs = Object.fromEntries(SIDES.map(side => {
    const locked = pose.footLock === 'both' || pose.footLock === side;
    return [side, bodyKneeInwardLegPose(rig.legs[side], inwardPx, locked, rig.pelvis[0])];
  }));
  const shared = p => {
    const right = smooth(rig.pelvis[0] - hipWidth, rig.pelvis[0] + hipWidth, p[0]);
    const legsPoint = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
    const blendStart = hipStart - hipBand * .25 * thighFollow;
    return blend(p, legsPoint, smooth(blendStart, hipStart + hipBand, p[1]));
  };
  const map = (binding, p) => {
    const { region } = binding;
    if (region === 'legs') {
      const right = smooth(legMidX - legMidBand, legMidX + legMidBand, p[0]);
      const pairPoint = blend(legs.left.map(p), legs.right.map(p), leftFirst ? right : 1 - right);
      return blend(shared(p), pairPoint, smooth(hipStart, hipStart + hipBand, p[1]));
    }
    if (region.startsWith('leg_')) {
      const seam = smooth(hipStart, hipStart + hipBand, p[1]);
      return blend(shared(p), legs[region.slice(4)].map(p), seam);
    }
    if (region === 'skirt' && skirtInwardFollow > 0) {
      const target = shared(p);
      return [mix(p[0], target[0], skirtInwardFollow), p[1]];
    }
    if (region === 'pelvis') return shared(p);
    return [p[0], p[1]];
  };
  return {
    map, legs,
    pelvis: [...rig.pelvis], chest: [...rig.chest], neckBase: [...rig.neckBase], headPivot: [...rig.headPivot],
  };
}
