import { SIDES, between, blend, legPose, mix, object, rotateAbout, smooth } from './common.js';

export const Z_LIMITS = {
  chestTiltDeg: [0, 18], pelvisTiltDeg: [-12, 12], pelvisShiftX: [-80, 80],
  neckTiltDeg: [-10, 8], armGravity: [0, 1], skirtFollow: [0, 1],
};
export const Z_DEFAULTS = {
  chestTiltDeg: 10.5, pelvisTiltDeg: 5.5, pelvisShiftX: 0, neckTiltDeg: -1.5,
  armGravity: .72, skirtFollow: .82, footLock: 'both',
};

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

// Integrate a tangent whose angle varies linearly along the rest segment.
// The arc retains its rest length, with the exact chord given by sinc.
function spinePoint(from, to, target, startTilt, endTilt, t) {
  const half = (endTilt - startTilt) * t / 2;
  const sinc = Math.abs(half) < 1e-8 ? 1 : Math.sin(half) / half;
  return rotateAbout(blend(from, to, t * sinc), from, target, startTilt + half);
}

export function bodyZFrame(rig, pose, amount, shoulders = {}) {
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
