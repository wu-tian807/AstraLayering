import { appendParameters, FACE_PARAM_GROUPS, facialParameterSpecs, FACE_PARAM_IDS as facialParameterIds } from './deformer/parameter-catalog.js';
import { validateSnapshot } from './deformer/validate.js';
import type { ObjectSnapshot } from './deformer/types.js';

/** 五官绑定的独立 section 标识。 */
export const facialRigSection = 'facial-rig' as const;

/** 五官绑定的步骤顺序：画稿补全、隐藏非基础图案、嘴部（step03）、眉毛（step04）、眼部晶体精修（step05）、眼部几何（step06）、眼部物理（step07）、五官面捕映射（step08）、基础表情预设（step09）。 */
export const facialRigSteps = [
  'step01_artwork',
  'step02_clean-overlays',
  'step03_mouth',
  'step04_brows',
  'step05_eye-detail',
  'step06_eyes',
  'step07_eye-physics',
  'step08_facial-vtube',
  'step09_expressions',
] as const;
export type FacialRigStep = typeof facialRigSteps[number];

/** 需要完成的制作阶段；preparation 只写入参数定义。 */
export type FacialRigStage = 'preparation' | 'eyes' | 'brows' | 'mouth' | 'smile' | 'all';

export { facialParameterSpecs, facialParameterIds };

/** 五官绑定使用的 form group；直接写成裸 ID，保存为 forms/<ID>.json。 */
export const facialFormGroups = {
  eyeLeft: 'facial-eye-left',
  eyeRight: 'facial-eye-right',
  eyeBall: 'facial-eye-ball',
  eyePhysics: 'facial-eye-physics',
  browLeft: 'facial-brow-left',
  browRight: 'facial-brow-right',
  mouth: 'facial-mouth',
} as const;

export const facialScopes = {
  mouth: { groups: ['mouth'], forms: [facialFormGroups.mouth] },
  brows: { groups: ['brows'], forms: [facialFormGroups.browLeft, facialFormGroups.browRight] },
  eyes: { groups: ['eyes', 'gaze'], forms: [facialFormGroups.eyeLeft, facialFormGroups.eyeRight, facialFormGroups.eyeBall] },
};

export function facialScope(stage: keyof typeof facialScopes): { forms: string[]; params: string[] } {
  const { groups, forms } = facialScopes[stage];
  return { forms, params: FACE_PARAM_GROUPS.filter(g => groups.includes(g.id)).flatMap(g => g.ids) };
}

// Materialize only the standard parameter definitions. Forms and bindings belong to the artist.
function seedFacial(upstream: ObjectSnapshot, stage: keyof typeof facialScopes): ObjectSnapshot {
  const scope = facialScope(stage);
  const missing = facialParameterSpecs.filter(spec => scope.params.includes(spec.id)
    && !upstream.parameters.parameters.some(p => p.id === spec.id));
  return validateSnapshot({ ...upstream, parameters: appendParameters(upstream.parameters, missing) });
}

export const seedFacialMouth = (base: ObjectSnapshot) => seedFacial(base, 'mouth');
export const seedFacialBrows = (base: ObjectSnapshot) => seedFacial(base, 'brows');
export const seedFacialEyes = (base: ObjectSnapshot) => seedFacial(base, 'eyes');
