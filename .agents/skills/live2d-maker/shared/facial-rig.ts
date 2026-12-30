import { appendParameters, FACE_PARAM_GROUPS, facialParameterSpecs, FACE_PARAM_IDS as facialParameterIds } from './deformer/parameter-catalog.js';
import { createFormGroup, validateSnapshot } from './deformer/mutate.js';
import type { BindingAxis, ParameterSpec, StepSnapshot } from './deformer/types.js';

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

/** 需要完成的制作阶段；preparation 只写入参数与空绑定。 */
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
  specialOverlays: 'facial-special-overlays',
} as const;

/** 基础五官准备阶段识别并默认隐藏的特殊表情图案类别（不含原画常驻底妆腮红）。 */
export type FacialSpecialKind = 'blush' | 'tear' | 'sweat' | 'anger' | 'gloom' | 'specialEye' | 'tongueOut' | 'symbol';

export type FacialSpecialSpec = {
  kind: FacialSpecialKind;
  parameterId: string;
  name: string;
};

export const facialSpecialSpecs: Readonly<Record<FacialSpecialKind, FacialSpecialSpec>> = {
  blush: { kind: 'blush', parameterId: 'ParamFacialBlush', name: '脸红显隐' },
  tear: { kind: 'tear', parameterId: 'ParamFacialTear', name: '眼泪显隐' },
  sweat: { kind: 'sweat', parameterId: 'ParamFacialSweat', name: '汗滴显隐' },
  anger: { kind: 'anger', parameterId: 'ParamFacialAnger', name: '生气符号显隐' },
  gloom: { kind: 'gloom', parameterId: 'ParamFacialGloom', name: '黑脸阴影显隐' },
  specialEye: { kind: 'specialEye', parameterId: 'ParamFacialSpecialEye', name: '特殊眼符号显隐' },
  tongueOut: { kind: 'tongueOut', parameterId: 'ParamFacialTongueOut', name: '外舌头显隐' },
  symbol: { kind: 'symbol', parameterId: 'ParamFacialSymbol', name: '表情符号显隐' },
};

const openAxis = (parameterId: string): BindingAxis =>
  ({ parameterId, keys: [0, 1], interpolation: 'linear', outOfRange: 'clamp' });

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
function seedFacial(upstream: StepSnapshot, stage: keyof typeof facialScopes): StepSnapshot {
  const scope = facialScope(stage);
  const missing = facialParameterSpecs.filter(spec => scope.params.includes(spec.id)
    && !upstream.parameters.parameters.some(p => p.id === spec.id));
  return validateSnapshot({ ...upstream, parameters: appendParameters(upstream.parameters, missing) });
}

export const seedFacialMouth = (base: StepSnapshot) => seedFacial(base, 'mouth');
export const seedFacialBrows = (base: StepSnapshot) => seedFacial(base, 'brows');
export const seedFacialEyes = (base: StepSnapshot) => seedFacial(base, 'eyes');

/**
 * 为原画中已存在的特殊表情图案（脸红、眼泪、汗滴、生气、黑脸、特殊眼符号等）
 * 建立 0..1 显隐开关参数与默认隐藏（default=0 -> opacity: 0）的普通绑定。
 * 没有特殊表情图案时原样返回快照；重复执行幂等。
 */
export function seedFacialSpecialOverlays(
  snapshot: StepSnapshot,
  overlays: readonly { uuid: string; kind: FacialSpecialKind }[],
): StepSnapshot {
  if (!overlays.length) return snapshot;
  const byKind = new Map<FacialSpecialKind, string[]>();
  for (const overlay of overlays) {
    const list = byKind.get(overlay.kind) ?? [];
    if (!list.includes(overlay.uuid)) list.push(overlay.uuid);
    byKind.set(overlay.kind, list);
  }

  const existingSpecs = new Map(snapshot.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  const doc = snapshot.parameters.version === 1
    ? { ...snapshot.parameters, bindings: [...snapshot.parameters.bindings] }
    : { ...snapshot.parameters, objects: { ...snapshot.parameters.objects } };
  const forms = new Map(snapshot.forms);
  const existingGroup = forms.get(facialFormGroups.specialOverlays);
  const poses = { ...(existingGroup?.poses ?? {}) };

  for (const kind of Object.keys(facialSpecialSpecs) as FacialSpecialKind[]) {
    const uuids = byKind.get(kind);
    if (!uuids?.length) continue;
    const spec = facialSpecialSpecs[kind];
    const existing = existingSpecs.get(spec.parameterId);
    if (existing) {
      if (existing.min !== 0 || existing.max !== 1 || existing.default !== 0) {
        throw Error(`特殊表情开关参数 ${spec.parameterId} 已存在但范围不一致`);
      }
    } else {
      addedSpecs.push({ id: spec.parameterId, name: spec.name, min: 0, max: 1, default: 0 });
    }

    const hiddenPose = `${kind}-hidden`;
    const shownPose = `${kind}-shown`;
    const hiddenEntries = { ...(poses[hiddenPose] ?? {}) };
    const shownEntries = { ...(poses[shownPose] ?? {}) };
    for (const uuid of uuids) {
      hiddenEntries[uuid] = { ...(hiddenEntries[uuid] ?? {}), visible: false, opacity: 0 };
      shownEntries[uuid] = { ...(shownEntries[uuid] ?? {}), visible: true, opacity: 1 };
    }
    poses[hiddenPose] = hiddenEntries;
    poses[shownPose] = shownEntries;

    const grid = { source: facialFormGroups.specialOverlays, axes: [openAxis(spec.parameterId)],
      keyforms: { '0': hiddenPose, '1': shownPose } };
    if (doc.version === 1) {
      const id = `special-${kind}`;
      if (!doc.bindings.some(b => b.id === id)) doc.bindings.push({ id, mode: 'primary', ...grid });
    } else for (const uuid of uuids) {
      const current = doc.objects[uuid];
      if (!current?.grid) doc.objects[uuid] = { ...current, grid: structuredClone(grid) };
      else if (current.grid.source !== grid.source || !current.grid.axes.some(a => a.parameterId === spec.parameterId)) {
        throw Error(`特殊表情图层 ${uuid} 已有其他关键形表`);
      }
    }
  }

  forms.set(facialFormGroups.specialOverlays, createFormGroup(facialFormGroups.specialOverlays, poses));
  return validateSnapshot({
    ...snapshot,
    forms,
    parameters: appendParameters(doc, addedSpecs),
  });
}
