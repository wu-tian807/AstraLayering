import { SIDES, between, blend, clamp, mix, object, smooth } from './common.js';

export const LEAN_LIMITS = {
  headScale: [0.85, 1.38], headDropPx: [-24, 48], chestScale: [0.88, 1.30], pelvisScale: [0.90, 1.20],
  torsoCompress: [-0.08, 0.08], pelvisDrop: [-20, 40], depthParallax: [0, 1.5],
  armSpreadDeg: [-12, 18], skirtFollow: [0, 1], skirtFlare: [-0.15, 0.25],
};
export const LEAN_DEFAULTS = {
  headScale: 1, headDropPx: 0, chestScale: 1, pelvisScale: 1,
  torsoCompress: 0, pelvisDrop: 0, depthParallax: 0.65,
  armSpreadDeg: 0, skirtFollow: 0.25, skirtFlare: 0, footLock: 'both',
};

export function validateBodyLeanPose(pose, framing, defaults) {
  if (!object(pose) || Object.keys(pose).some(key => key !== 'footLock' && !Object.hasOwn(LEAN_LIMITS, key))) {
    throw Error('solveLean 姿态须为受支持的参数对象');
  }
  const normalized = { ...LEAN_DEFAULTS, ...defaults, ...pose };
  for (const [key, [min, max]] of Object.entries(LEAN_LIMITS)) {
    if (!between(normalized[key], min, max)) throw Error('Body Lean ' + key + ' 须在 ' + min + ' 至 ' + max + ' 之间');
  }
  if (!['both', 'left', 'right', 'none'].includes(normalized.footLock)) throw Error('Body Lean 的 footLock 无效');
  if (framing !== 'full-body') normalized.footLock = 'none';
  return normalized;
}

export function bodyLeanFrame(rig, pose, amount, shoulders = {}) {
  const span = rig.pelvis[1] - rig.neckBase[1];
  const hipSpan = rig.legs ? Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]) : 0;
  const shoulderSpan = Math.max(0, ...SIDES.map(side => Math.abs((rig.arms?.[side]?.shoulder[0] ?? rig.chest[0]) - rig.chest[0])));
  const width = Math.max(1, span * .56, hipSpan * .72, shoulderSpan);
  const hScale = mix(1, pose.headScale, amount);
  const cScale = mix(1, pose.chestScale, amount);
  const pScale = mix(1, pose.pelvisScale, amount);
  const compress = pose.torsoCompress * amount;
  const pDrop = pose.pelvisDrop * amount;
  const hDrop = pose.headDropPx * amount;
  const armSpread = pose.armSpreadDeg * amount * Math.PI / 180;
  const flare = pose.skirtFlare * amount;
  const parallax = pose.depthParallax * amount;
  const leanSign = Math.sign(pose.headScale - 1) || Math.sign(pose.headDropPx) || 1;

  const pelvisTargetY = rig.pelvis[1] + pDrop;
  // Upper-body concentrated perspective bloom pivoted at the waist/pelvis, combined with
  // anatomical soft-tissue counter-flow (front chest vs back/side waist cylindrical roll,
  // collarbone vs trapezius slope, and gentle outer-shoulder relaxation).
  const depthFactor = depth => depth === 'front' ? 1 : depth === 'back' ? -1
    : typeof depth === 'number' ? clamp(depth / Math.max(1, span * .25), -1.5, 1.5) : 0;
  const spineCenterX = y => mix(rig.chest[0], rig.pelvis[0], smooth(rig.chest[1], rig.pelvis[1], y));
  const softGain = clamp(pose.depthParallax / .65, 0, 1.6);
  const leanDrive = clamp((Math.abs(pose.chestScale - 1) + Math.abs(pose.headScale - 1)) * 3.1, .25, 1.2) * amount * leanSign * softGain;
  const torsoScaleX = y => {
    const chestToPelvis = mix(cScale, pScale, smooth(rig.chest[1], rig.pelvis[1], y));
    if (y >= rig.chest[1]) return chestToPelvis;
    return mix(mix(cScale, hScale, .35), cScale, smooth(rig.neckBase[1], rig.chest[1], y));
  };
  const torsoY = y => {
    if (y > rig.pelvis[1]) return pelvisTargetY + (y - rig.pelvis[1]) * mix(pScale, 1, .5);
    const avgScale = .5 * (pScale + torsoScaleX(y));
    return pelvisTargetY + (y - rig.pelvis[1]) * Math.max(.55, avgScale * (1 - compress));
  };
  // Soft-tissue counter-flow across chest/waist and collarbone/trapezius:
  // - Forward lean (+): front chest & collarbone press slightly down, outer side-waist & trapezius
  //   arch gently up; backward lean (-): front chest & collarbone lift up, side-waist drops down.
  // - Outer shoulders relax softly downward in both forward lean and backward rebound.
  const muscleOffset = (x, y) => {
    const cx = spineCenterX(y);
    const r = clamp(Math.abs(x - cx) / Math.max(1, width * .85));
    const chestMidBand = smooth(rig.neckBase[1], rig.chest[1], y)
      * (1 - smooth(rig.pelvis[1] - span * .08, rig.pelvis[1] + span * .18, y));
    const chestRollY = span * .034 * leanDrive * chestMidBand * (.55 - r * r);
    const upperBand = (1 - smooth(mix(rig.neckBase[1], rig.chest[1], .35), rig.chest[1] + span * .1, y))
      * smooth(rig.headPivot[1], rig.neckBase[1], y);
    const collarCenter = 1 - smooth(.12, .45, r);
    const trapeziusBell = Math.exp(-(((r - .56) / .22) ** 2));
    const collarTrapY = span * leanDrive * upperBand * (.022 * collarCenter - .016 * trapeziusBell);
    const outerShoulder = smooth(.55, .95, r) * (1 - smooth(rig.chest[1], rig.pelvis[1], y));
    const shoulderDropY = span * .018 * Math.abs(leanDrive) * outerShoulder;
    const waistSideTuck = -Math.sign(x - cx) * width * .018 * leanDrive * chestMidBand * smooth(.55, 1, r);
    return [waistSideTuck, chestRollY + collarTrapY + shoulderDropY];
  };
  const torso = (p, depth = 'mid') => {
    const d = depthFactor(depth);
    const upperWeight = 1 - smooth(rig.chest[1], rig.pelvis[1] + span * .15, p[1]);
    const extraScale = d * parallax * .022 * leanSign * (.4 + .6 * upperWeight);
    const extraDrop = d * parallax * span * .018 * leanSign * upperWeight;
    const cx = spineCenterX(p[1]);
    const sx = Math.max(.5, torsoScaleX(p[1]) + extraScale);
    const [mx, my] = muscleOffset(p[0], p[1]);
    return [cx + (p[0] - cx) * sx + mx, torsoY(p[1]) + extraDrop + my];
  };
  const pelvisScaleY = mix(1, pScale, .5);
  const pelvisMap = (p, depth = 'mid') => {
    const d = depthFactor(depth);
    const sx = Math.max(.5, pScale + d * parallax * .01 * leanSign);
    const extraDrop = d * parallax * span * .006 * leanSign;
    const cx = rig.pelvis[0];
    const r = clamp(Math.abs(p[0] - cx) / Math.max(1, width * .9));
    const waistBand = 1 - smooth(rig.pelvis[1], rig.pelvis[1] + span * .7, p[1]);
    const waistRollY = span * .012 * leanDrive * waistBand * (.45 - r * r);
    return [cx + (p[0] - cx) * sx, pelvisTargetY + (p[1] - rig.pelvis[1]) * pelvisScaleY + extraDrop + waistRollY];
  };
  const neckBaseTarget = torso(rig.neckBase, 'mid');
  const neckScale = mix(pScale, cScale, .6);
  const neckTopTarget = [
    neckBaseTarget[0] + (rig.headPivot[0] - rig.neckBase[0]) * neckScale,
    neckBaseTarget[1] + (rig.headPivot[1] - rig.neckBase[1]) * neckScale,
  ];
  const neckUpper = p => [
    neckTopTarget[0] + (p[0] - rig.headPivot[0]) * mix(cScale, hScale, .5),
    neckTopTarget[1] + (p[1] - rig.headPivot[1]) * neckScale,
  ];
  // Decouple foreground head occlusion from the neck mesh: the neck stays intact on the
  // torso while head_mount shifts down by hDrop in front of it so the chin covers the neck.
  const headPivotTarget = [neckTopTarget[0], neckTopTarget[1] + hDrop];
  const headMount = p => [
    headPivotTarget[0] + (p[0] - rig.headPivot[0]) * hScale,
    headPivotTarget[1] + (p[1] - rig.headPivot[1]) * hScale,
  ];
  const neckMap = (p, depth = 'mid') => blend(neckUpper(p), torso(p, depth), smooth(rig.headPivot[1], rig.neckBase[1], p[1]));

  // Frontal perspective leg foreshortening (decoupled from Body Y sideways 2-bone IK):
  // keeps full-body legs straight and slender with zero O-leg bowing while anchoring
  // locked feet at exact 0px error and matching pelvisMap seamlessly at the hip.
  const leanLegPose = (leg, hipTarget, locked) => {
    const hipToKneeY = Math.max(1, leg.knee[1] - leg.hip[1]);
    const kneeToAnkleY = Math.max(1, leg.ankle[1] - leg.knee[1]);
    const hipToAnkleY = Math.max(1, leg.ankle[1] - leg.hip[1]);
    const restCenterX = y => y <= leg.knee[1]
      ? mix(leg.hip[0], leg.knee[0], clamp((y - leg.hip[1]) / hipToKneeY))
      : mix(leg.knee[0], leg.ankle[0], clamp((y - leg.knee[1]) / kneeToAnkleY));
    if (!locked) {
      const dx = hipTarget[0] - leg.hip[0], dy = hipTarget[1] - leg.hip[1];
      const map = p => {
        const t = smooth(leg.hip[1], leg.ankle[1], p[1]);
        const sx = mix(pScale, mix(pScale, 1, .5), t);
        const cxRest = restCenterX(p[1]);
        return [cxRest + dx + (p[0] - cxRest) * sx, p[1] + dy];
      };
      return {
        hip: hipTarget, knee: map(leg.knee), ankle: map(leg.ankle), contact: map(leg.contact),
        locked: false, reachable: true, hipDeg: 0, kneeDeg: 0, ankleDeg: 0, map,
      };
    }
    const dyHip = hipTarget[1] - leg.hip[1];
    const dxHip = hipTarget[0] - leg.hip[0];
    const reachable = dyHip <= hipToAnkleY * .38 && dyHip >= -hipToAnkleY * .12;
    const mapY = y => {
      if (y <= leg.hip[1]) return hipTarget[1] + (y - leg.hip[1]) * pelvisScaleY;
      if (y >= leg.ankle[1]) return y;
      const u = clamp((leg.ankle[1] - y) / hipToAnkleY);
      return y + dyHip * mix(u, u * u, .18);
    };
    const mapCenterX = y => {
      const baseX = restCenterX(y);
      if (y <= leg.hip[1]) return hipTarget[0];
      if (y >= leg.ankle[1]) return baseX;
      return baseX + dxHip * smooth(leg.ankle[1], leg.hip[1], y);
    };
    const map = p => {
      const py = mapY(p[1]);
      const cxRest = restCenterX(p[1]);
      const cxPosed = mapCenterX(p[1]);
      const sx = mix(pScale, 1, smooth(leg.hip[1], leg.ankle[1], p[1]));
      return [cxPosed + (p[0] - cxRest) * sx, py];
    };
    return {
      hip: hipTarget, knee: map(leg.knee), ankle: [...leg.ankle], contact: [...leg.contact],
      locked: true, reachable, hipDeg: 0, kneeDeg: 0, ankleDeg: 0, map,
    };
  };
  const legs = rig.legs && Object.fromEntries(SIDES.map(side => {
    const leg = rig.legs[side], hipTarget = pelvisMap(leg.hip, 'mid');
    return [side, leanLegPose(leg, hipTarget, pose.footLock === 'both' || pose.footLock === side)];
  }));
  const leftFirst = !legs || rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const hipStart = legs ? Math.min(...SIDES.map(side => rig.legs[side].hip[1])) : rig.pelvis[1];
  const hipBand = legs ? Math.min(...SIDES.map(side => rig.legs[side].knee[1] - rig.legs[side].hip[1])) * .48 : 1;
  const legMid = legs ? (rig.legs.left.hip[0] + rig.legs.right.hip[0]) / 2 : rig.pelvis[0];
  const hipSpanSafe = Math.max(1, hipSpan);
  const legGap = Math.max(1, hipSpanSafe * .08);
  const legPointFor = (side, p) => legs[side].map(p);
  const pair = (p, blendWidth) => {
    const right = smooth(legMid - blendWidth, legMid + blendWidth, p[0]);
    return blend(legPointFor('left', p), legPointFor('right', p), leftFirst ? right : 1 - right);
  };
  const arms = Object.fromEntries(SIDES.map(side => {
    const fallbackSide = (side === 'left') === leftFirst ? -1 : 1;
    const shoulder = shoulders[side] ?? rig.arms?.[side]?.shoulder ?? [rig.chest[0] + fallbackSide * width * .78, rig.chest[1]];
    const [sx, sy] = shoulder;
    const canvasSide = Math.sign(sx - rig.chest[0]) || fallbackSide;
    const angleRad = -canvasSide * armSpread;
    const c = Math.cos(angleRad), s = Math.sin(angleRad);
    const armScale = mix(pScale, cScale, .85);
    return [side, (p, depth = 'mid') => {
      const dx = p[0] - sx, dy = p[1] - sy;
      const target = torso(shoulder, depth);
      return [target[0] + (dx * c - dy * s) * armScale, target[1] + (dx * s + dy * c) * armScale];
    }];
  }));
  const map = ({ region, depth = 'mid' }, p) => {
    if (region === 'head_mount') return headMount(p);
    if (region === 'neck') return neckMap(p, depth);
    if (region.startsWith('arm_')) return arms[region.slice(4)](p, depth);
    if (region === 'upper_body') return torso(p, depth);
    if (region === 'skirt') {
      const hem = smooth(rig.pelvis[1], rig.pelvis[1] + span * 1.1, p[1]);
      const base = pelvisMap(p, depth);
      const flared = [rig.pelvis[0] + (base[0] - rig.pelvis[0]) * (1 + flare * hem), base[1]];
      if (!legs) return flared;
      const legMix = smooth(hipStart, hipStart + hipBand, p[1]);
      const legsPoint = pair(p, Math.max(1, hipSpanSafe * .55));
      return blend(flared, [flared[0], mix(flared[1], legsPoint[1], .45)], pose.skirtFollow * legMix);
    }
    if (legs && (region === 'legs' || region.startsWith('leg_'))) {
      const seam = smooth(hipStart, hipStart + hipBand, p[1]);
      const legPoint = region === 'legs' ? pair(p, legGap) : legPointFor(region.slice(4), p);
      return blend(pelvisMap(p, depth), legPoint, seam);
    }
    return pelvisMap(p, depth);
  };
  return {
    map, legs,
    pelvis: pelvisMap(rig.pelvis, 'mid'),
    chest: torso(rig.chest, 'mid'),
    neckBase: torso(rig.neckBase, 'mid'),
    headPivot: headPivotTarget,
  };
}
