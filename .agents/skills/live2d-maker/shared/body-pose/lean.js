import { SIDES, between, blend, bodyYLegPose, clamp, mix, object, smooth } from './common.js';

export const LEAN_LIMITS = {
  headScale: [0.85, 1.40], headDropPx: [-24, 36], chestScale: [0.85, 1.35], pelvisScale: [0.85, 1.20],
  torsoCompress: [-0.20, 0.28], pelvisDrop: [-28, 56], drapeDropPx: [-24, 48], depthParallax: [0, 1.5],
  armSpreadDeg: [-12, 18], skirtFollow: [0, 1], skirtFlare: [-0.15, 0.25],
};
export const LEAN_DEFAULTS = {
  splitY: null,
  headScale: 1, headDropPx: 0, chestScale: 1, pelvisScale: 1,
  torsoCompress: 0, pelvisDrop: 0, drapeDropPx: 0, depthParallax: 0.65,
  armSpreadDeg: 0, skirtFollow: 0.25, skirtFlare: 0, footLock: 'both',
};

export function validateBodyLeanPose(pose, framing, defaults, options = {}) {
  if (!object(pose) || Object.keys(pose).some(key => key !== 'footLock' && key !== 'splitY' && !Object.hasOwn(LEAN_LIMITS, key))) {
    throw Error('solveLean 姿态须为受支持的参数对象');
  }
  const normalized = { ...LEAN_DEFAULTS, ...defaults, ...pose };
  if (normalized.splitY === undefined) normalized.splitY = null;
  if (normalized.splitY !== null && (typeof normalized.splitY !== 'number' || !Number.isFinite(normalized.splitY))) {
    throw Error('Body Lean splitY 须为有限数字或 null');
  }
  for (const [key, [min, max]] of Object.entries(LEAN_LIMITS)) {
    const upper = options.legacy && key === 'headDropPx' ? Math.max(max, 48) : max;
    if (!between(normalized[key], min, upper)) throw Error('Body Lean ' + key + ' 须在 ' + min + ' 至 ' + upper + ' 之间');
  }
  if (!['both', 'left', 'right', 'none'].includes(normalized.footLock)) throw Error('Body Lean 的 footLock 无效');
  if (framing !== 'full-body') normalized.footLock = 'none';
  return normalized;
}

export function bodyLeanFrame(rig, pose, amount, shoulders = {}) {
  const splitY = Number.isFinite(pose.splitY) ? pose.splitY : rig.pelvis[1];
  const upperSpan = Math.max(12, splitY - rig.neckBase[1]);
  const torsoSpan = Math.max(12, rig.pelvis[1] - rig.neckBase[1]);
  const hipSpan = rig.legs ? Math.abs(rig.legs.left.hip[0] - rig.legs.right.hip[0]) : 0;
  const shoulderSpan = Math.max(0, ...SIDES.map(side => Math.abs((rig.arms?.[side]?.shoulder[0] ?? rig.chest[0]) - rig.chest[0])));
  const width = Math.max(1, torsoSpan * .56, hipSpan * .72, shoulderSpan);

  const hScale = mix(1, pose.headScale, amount);
  const cScale = mix(1, pose.chestScale, amount);
  const pScale = mix(1, pose.pelvisScale, amount);
  const compress = pose.torsoCompress * amount;
  const pDrop = pose.pelvisDrop * amount;
  const drapeDrop = (pose.drapeDropPx ?? 0) * amount;
  const hDrop = pose.headDropPx * amount;
  const armSpread = pose.armSpreadDeg * amount * Math.PI / 180;
  const flare = pose.skirtFlare * amount;
  const parallax = pose.depthParallax * amount;
  const leanSign = Math.sign(pose.headScale - 1) || Math.sign(pose.headDropPx) || 1;

  const ankleY = rig.legs ? Math.min(rig.legs.left.ankle[1], rig.legs.right.ankle[1]) : splitY + upperSpan;
  const lowerSpan = Math.max(24, ankleY - splitY);
  const anyFootLocked = Boolean(rig.legs) && pose.footLock !== 'none';
  const splitTargetY = splitY + pDrop;

  // Inverted-trapezoid upper lean field pivoted at the character's bend/fold boundary `splitY`:
  // - Above `splitY`: horizontal scale widens smoothly from `pelvisScale` -> `chestScale` -> `headScale`
  //   while vertical projection uses `sy = avgScale * (1 - torsoCompress)`.
  // - Below `splitY`: horizontal scale transitions smoothly from `pelvisScale` back to neutral `1.0`
  //   so full-body standing legs stay natural and orthogonal to `Body Y` crouch.
  const depthFactor = depth => depth === 'front' ? 1 : depth === 'back' ? -1
    : typeof depth === 'number' ? clamp(depth / Math.max(1, torsoSpan * .25), -1.5, 1.5) : 0;
  const spineCenterX = y => y <= splitY
    ? mix(rig.chest[0], rig.pelvis[0], smooth(rig.chest[1], splitY, y))
    : rig.pelvis[0];
  const softGain = clamp(pose.depthParallax / .65, 0, 1.6);
  const leanDrive = clamp((Math.abs(pose.chestScale - 1) + Math.abs(pose.headScale - 1)) * 3.1, .25, 1.2) * amount * leanSign * softGain;

  const fieldScaleX = y => {
    if (y <= rig.chest[1]) return mix(mix(cScale, hScale, .38), cScale, smooth(rig.neckBase[1], rig.chest[1], y));
    if (y <= splitY) return mix(cScale, pScale, smooth(rig.chest[1], splitY, y));
    return mix(pScale, 1, smooth(splitY, splitY + lowerSpan * .65, y));
  };

  const fieldYForAnkle = (y, targetAnkleY, locked) => {
    if (y <= splitY) {
      const avgScale = .5 * (pScale + fieldScaleX(y));
      return splitTargetY + (y - splitY) * Math.max(.55, avgScale * (1 - compress));
    }
    if (locked && targetAnkleY > splitY + 12) {
      if (y >= targetAnkleY) return y;
      const u = clamp((y - splitY) / (targetAnkleY - splitY));
      const easeToZero = (1 - u) * (1 - u) * (1 + 2 * u);
      return y + pDrop * easeToZero;
    }
    const lowerScaleY = mix(pScale, 1, .5);
    return splitTargetY + (y - splitY) * lowerScaleY;
  };
  const fieldY = y => fieldYForAnkle(y, ankleY, anyFootLocked);

  // Gentle front-chest depth cushion above `splitY` without lifting outer shoulders (zero shrugging):
  // - Forward lean (+): center chest & collarbone roll softly forward/down (`1 - r^2 >= 0` everywhere),
  //   while outer shoulders stay relaxed at `0` rather than lifting upward.
  // - Backward lean (-): center chest lifts gently upward.
  const muscleOffset = (x, y) => {
    if (y > splitY + upperSpan * .25) return [0, 0];
    const cx = spineCenterX(y);
    const r = clamp(Math.abs(x - cx) / Math.max(1, width * .9));
    const chestBand = smooth(rig.headPivot[1], rig.neckBase[1], y)
      * (1 - smooth(splitY - upperSpan * .1, splitY + upperSpan * .2, y));
    const centerCushion = (1 - r * r) * (1 - r * r);
    const chestRollY = torsoSpan * .032 * leanDrive * chestBand * centerCushion;
    const waistSideTuck = -Math.sign(x - cx) * width * .012 * leanDrive * chestBand * smooth(.55, 1, r);
    return [waistSideTuck, chestRollY];
  };

  const bodyField = (p, depth = 'mid') => {
    const d = depthFactor(depth);
    const upperWeight = 1 - smooth(rig.chest[1], splitY + upperSpan * .12, p[1]);
    const extraScale = d * parallax * .022 * leanSign * (.35 + .65 * upperWeight);
    const extraDrop = d * parallax * torsoSpan * .018 * leanSign * upperWeight;
    const cx = spineCenterX(p[1]);
    const sx = Math.max(.5, fieldScaleX(p[1]) + extraScale);
    const [mx, my] = muscleOffset(p[0], p[1]);
    return [cx + (p[0] - cx) * sx + mx, fieldY(p[1]) + extraDrop + my];
  };

  const neckBaseTarget = bodyField(rig.neckBase, 'mid');
  const neckScaleX = mix(pScale, cScale, .6);
  const neckScaleY = Math.max(.65, neckScaleX * (1 - compress * .45));
  const neckTopTarget = [
    neckBaseTarget[0] + (rig.headPivot[0] - rig.neckBase[0]) * neckScaleX,
    neckBaseTarget[1] + (rig.headPivot[1] - rig.neckBase[1]) * neckScaleY,
  ];
  const neckUpper = p => [
    neckTopTarget[0] + (p[0] - rig.headPivot[0]) * mix(cScale, hScale, .5),
    neckTopTarget[1] + (p[1] - rig.headPivot[1]) * neckScaleY,
  ];
  // Foreground head_mount shifts down by hDrop relative to the intact neck top so the chin
  // naturally covers the mid/upper neck without crushing the neck mesh.
  const headPivotTarget = [neckTopTarget[0], neckTopTarget[1] + hDrop];
  const headMount = p => [
    headPivotTarget[0] + (p[0] - rig.headPivot[0]) * hScale,
    headPivotTarget[1] + (p[1] - rig.headPivot[1]) * hScale,
  ];
  const neckMap = (p, depth = 'mid') => blend(neckUpper(p), bodyField(p, depth), smooth(rig.headPivot[1], rig.neckBase[1], p[1]));

  // Reuse native Body Y leg kinematics (`bodyYLegPose` with `inward` knee tuck on crouch
  // and straight extension on lift) combined with smooth lower-trapezoid width tapering,
  // keeping locked foot contacts at exact 0px error with zero outward O-leg bowing.
  const leanLegPose = (leg, hipTarget, locked) => {
    const hipToKneeY = Math.max(1, leg.knee[1] - leg.hip[1]);
    const kneeToAnkleY = Math.max(1, leg.ankle[1] - leg.knee[1]);
    const restCenterX = y => y <= leg.knee[1]
      ? mix(leg.hip[0], leg.knee[0], clamp((y - leg.hip[1]) / hipToKneeY))
      : mix(leg.knee[0], leg.ankle[0], clamp((y - leg.knee[1]) / kneeToAnkleY));
    const bodyCx = rig.pelvis[0];
    const dyLeg = Math.abs(pDrop) < 1e-4 ? 0 : hipTarget[1] - leg.hip[1];
    const baseLeg = bodyYLegPose(leg, dyLeg, locked, 'inward', .65, bodyCx);
    const hipFieldX = bodyCx + (leg.hip[0] - bodyCx) * fieldScaleX(leg.hip[1]);
    const hipOffsetX = hipTarget[0] - hipFieldX;

    if (!locked) {
      const map = p => {
        const [bx, by] = baseLeg.map(p);
        const cxRest = restCenterX(p[1]);
        const sx = fieldScaleX(p[1]);
        const cxPosed = bodyCx + (cxRest - bodyCx) * sx + hipOffsetX + (bx - p[0]);
        return [cxPosed + (p[0] - cxRest) * sx, by];
      };
      return {
        ...baseLeg,
        hip: map(leg.hip), knee: map(leg.knee), ankle: map(leg.ankle), contact: map(leg.contact),
        map,
      };
    }

    const map = p => {
      if (p[1] >= leg.ankle[1]) return [p[0], p[1]];
      const cxRest = restCenterX(p[1]);
      const [centerX, by] = baseLeg.map([cxRest, p[1]]);
      const lockEase = 1 - smooth(mix(leg.knee[1], leg.ankle[1], .35), leg.ankle[1], p[1]);
      const hipFade = 1 - smooth(leg.hip[1], leg.ankle[1], p[1]);
      const kneeInwardDx = centerX - cxRest;
      const targetCx = bodyCx + (cxRest - bodyCx) * fieldScaleX(p[1]) + hipOffsetX * hipFade;
      const cxPosed = mix(cxRest, targetCx, lockEase) + kneeInwardDx;
      const ankleEase = smooth(mix(leg.knee[1], leg.ankle[1], .45), leg.ankle[1], p[1]);
      const sx = mix(fieldScaleX(p[1]), 1, ankleEase);
      return [cxPosed + (p[0] - cxRest) * sx, by];
    };
    return {
      ...baseLeg,
      hip: [hipTarget[0], baseLeg.hip[1]],
      knee: map(leg.knee),
      ankle: [...leg.ankle],
      contact: [...leg.contact],
      map,
    };
  };

  const legs = rig.legs && Object.fromEntries(SIDES.map(side => {
    const leg = rig.legs[side], hipTarget = bodyField(leg.hip, 'mid');
    return [side, leanLegPose(leg, hipTarget, pose.footLock === 'both' || pose.footLock === side)];
  }));
  const leftFirst = !legs || rig.legs.left.hip[0] <= rig.legs.right.hip[0];
  const hipStart = legs ? Math.min(...SIDES.map(side => rig.legs[side].hip[1])) : splitY;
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
    // Keep each arm strictly isotropic so forearms and palms never shear, while scaling
    // smoothly between split-line and chest so the silhouette follows the upper trapezoid.
    const armScale = mix(pScale, cScale, .62);
    return [side, (p, depth = 'mid') => {
      const dx = p[0] - sx, dy = p[1] - sy;
      const target = bodyField(shoulder, depth);
      return [target[0] + (dx * c - dy * s) * armScale, target[1] + (dx * s + dy * c) * armScale];
    }];
  }));
  // Unified upper-body hanging drape below `splitY`: applies identically to ANY garment
  // belonging to the upper-body system (long coats, cardigans, capes, hoodies assigned to
  // `upper_body`, as well as loose dresses/skirts via `1 - skirtFollow`), so garments drape
  // smoothly downward & slightly fuller in front of the legs even when Body Y is 0 or -10.
  const upperDrape = (p, depth = 'mid') => {
    const base = bodyField(p, depth);
    if (p[1] <= splitY) return base;
    const hem = smooth(splitY, splitY + lowerSpan * .65, p[1]);
    const cx = spineCenterX(p[1]);
    const drapeScaleX = Math.max(.5, pScale * (1 + flare * hem));
    const baseScaleX = Math.max(.5, fieldScaleX(p[1]));
    const drapeX = cx + (base[0] - cx) * mix(1, drapeScaleX / baseScaleX, hem);
    const drapeY = splitTargetY + (p[1] - splitY) * mix(pScale, 1 + Math.max(0, flare), .55) + drapeDrop * hem;
    return [drapeX, mix(base[1], drapeY, hem)];
  };

  const map = ({ region, depth = 'mid' }, p) => {
    if (region === 'head_mount') return headMount(p);
    if (region === 'neck') return neckMap(p, depth);
    if (region.startsWith('arm_')) return arms[region.slice(4)](p, depth);
    if (region === 'upper_body') return upperDrape(p, depth);
    if (region === 'pelvis') return bodyField(p, depth);
    if (region === 'skirt') {
      const base = bodyField(p, depth);
      if (p[1] <= splitY) return base;
      const hem = smooth(splitY, splitY + lowerSpan * .65, p[1]);
      const drapePoint = upperDrape(p, depth);
      if (!legs) return blend(drapePoint, base, pose.skirtFollow * hem);
      const legMix = smooth(Math.min(splitY, hipStart), Math.max(splitY, hipStart) + hipBand, p[1]);
      const legsPoint = pair(p, Math.max(1, hipSpanSafe * .55));
      const followTarget = [mix(drapePoint[0], base[0], .6), mix(base[1], legsPoint[1], .5)];
      return blend(drapePoint, followTarget, pose.skirtFollow * legMix);
    }
    if (legs && (region === 'legs' || region.startsWith('leg_'))) {
      const seam = smooth(hipStart, hipStart + hipBand, p[1]);
      const legPoint = region === 'legs' ? pair(p, legGap) : legPointFor(region.slice(4), p);
      return blend(bodyField(p, depth), legPoint, seam);
    }
    return bodyField(p, depth);
  };
  return {
    map, legs, splitY,
    pelvis: bodyField(rig.pelvis, 'mid'),
    chest: bodyField(rig.chest, 'mid'),
    neckBase: neckBaseTarget,
    headPivot: headPivotTarget,
  };
}
