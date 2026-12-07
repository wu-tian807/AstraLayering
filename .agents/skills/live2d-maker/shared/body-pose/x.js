import { SIDES, between, blend, clamp, legPose, mix, object, smooth } from './common.js';

export const X_LIMITS = {
  chestTurnDeg: [0, 26], pelvisTurnDeg: [-20, 24], torsoShiftX: [-50, 50],
  parallaxScale: [0, 2], perspective: [0, 1], verticalPerspective: [0, 1],
  armSwingDeg: [0, 14], skirtFollow: [0, 1], skirtSweep: [0, 1],
};
export const X_DEFAULTS = {
  chestTurnDeg: 16, pelvisTurnDeg: 8, torsoShiftX: 0, parallaxScale: 1, perspective: .55,
  verticalPerspective: .45, armSwingDeg: 6, skirtFollow: .60, skirtSweep: .60, footLock: 'both',
};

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

export function bodyXFrame(rig, pose, amount, shoulders = {}) {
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
