import { createFormGroup, validateSnapshot } from './deformer/mutate.js';
import type { ParameterSpec, StepSnapshot } from './deformer/types.js';

/** 默认动画与有源物理的独立 section 标识。 */
export const defaultMotionSection = 'default-motion' as const;

/** 默认动画与有源物理的步骤顺序：step01 部件盘点与分工规划（medium）、step02 单上下文双 repeat 制作有源物理与默认动画（high）。 */
export const defaultMotionPlanStep = 'step01_plan' as const;
export const defaultMotionActiveIdleStep = 'step02_active-idle' as const;
export const defaultMotionSteps = [defaultMotionPlanStep, defaultMotionActiveIdleStep] as const;
export type DefaultMotionStep = typeof defaultMotionSteps[number];

export const defaultMotionPlanPath = `${defaultMotionSection}/${defaultMotionPlanStep}` as const;
export const defaultMotionStepPath = `${defaultMotionSection}/${defaultMotionActiveIdleStep}` as const;

/** 本步局部新增叠加关键形组名，保存为 forms/default-motion.json。 */
export const defaultMotionBlendForm = 'default-motion' as const;

/** 标准呼吸参数定义。 */
export const defaultMotionBreathSpec: ParameterSpec = {
  id: 'ParamBreath',
  name: '呼吸',
  min: 0,
  max: 1,
  default: 0,
};

export type DefaultMotionActivePart = {
  id: string;
  name: string;
  goal: string;
  passiveLinkage?: string;
};

export type DefaultMotionClipPlan = {
  id: string;
  name: string;
  goal: string;
  linkedActivePartId?: string;
};

export type DefaultMotionSkippedPart = {
  name: string;
  reason: string;
};

export type DefaultMotionPlan = {
  version: 1;
  summary: string;
  activeParts: DefaultMotionActivePart[];
  motionClips: DefaultMotionClipPlan[];
  skippedParts: DefaultMotionSkippedPart[];
};

export type DefaultMotionSource = {
  upstream: string;
  document: string;
  shadows?: string;
};

const itemIdRe = /^[\p{L}\p{N}_-]+$/u;

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw Error(`${field} 必须是非空字符串`);
  return value.trim();
}

function validItemId(value: unknown, field: string): string {
  const text = nonEmptyString(value, field);
  if (!itemIdRe.test(text) || text.length > 64) {
    throw Error(`${field} 只能包含字母、数字、下划线或短横线，且长度不超过 64：${text}`);
  }
  return text;
}

export function validateDefaultMotionPlan(raw: unknown): DefaultMotionPlan {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('规划必须是 JSON 对象');
  const input = raw as Record<string, unknown>;
  const summary = nonEmptyString(input.summary, 'summary');
  if (!Array.isArray(input.activeParts) || !input.activeParts.length) {
    throw Error('activeParts 必须是非空数组，至少包含全身呼吸项');
  }
  if (!Array.isArray(input.motionClips) || !input.motionClips.length) {
    throw Error('motionClips 必须是非空数组，至少包含基础呼吸动画项');
  }

  const seenParts = new Set<string>();
  const activeParts: DefaultMotionActivePart[] = input.activeParts.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(`activeParts[${idx}] 必须是对象`);
    const row = item as Record<string, unknown>;
    const id = validItemId(row.id, `activeParts[${idx}].id`);
    if (seenParts.has(id)) throw Error(`activeParts 包含重复 ID：${id}`);
    seenParts.add(id);
    const name = nonEmptyString(row.name, `activeParts[${idx}].name`);
    const goal = nonEmptyString(row.goal, `activeParts[${idx}].goal`);
    const passiveLinkage = row.passiveLinkage === undefined
      ? undefined
      : nonEmptyString(row.passiveLinkage, `activeParts[${idx}].passiveLinkage`);
    return { id, name, goal, ...(passiveLinkage ? { passiveLinkage } : {}) };
  });

  const seenClips = new Set<string>();
  const motionClips: DefaultMotionClipPlan[] = input.motionClips.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(`motionClips[${idx}] 必须是对象`);
    const row = item as Record<string, unknown>;
    const id = validItemId(row.id, `motionClips[${idx}].id`);
    if (seenClips.has(id)) throw Error(`motionClips 包含重复 ID：${id}`);
    seenClips.add(id);
    const name = nonEmptyString(row.name, `motionClips[${idx}].name`);
    const goal = nonEmptyString(row.goal, `motionClips[${idx}].goal`);
    const linkedActivePartId = row.linkedActivePartId === undefined
      ? undefined
      : validItemId(row.linkedActivePartId, `motionClips[${idx}].linkedActivePartId`);
    if (linkedActivePartId && !seenParts.has(linkedActivePartId)) {
      throw Error(`motionClips[${idx}].linkedActivePartId 引用的有源物理项不存在：${linkedActivePartId}`);
    }
    return { id, name, goal, ...(linkedActivePartId ? { linkedActivePartId } : {}) };
  });

  const rawSkipped = input.skippedParts ?? [];
  if (!Array.isArray(rawSkipped)) throw Error('skippedParts 必须是数组');
  const skippedParts: DefaultMotionSkippedPart[] = rawSkipped.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error(`skippedParts[${idx}] 必须是对象`);
    const row = item as Record<string, unknown>;
    return {
      name: nonEmptyString(row.name, `skippedParts[${idx}].name`),
      reason: nonEmptyString(row.reason, `skippedParts[${idx}].reason`),
    };
  });

  return { version: 1, summary, activeParts, motionClips, skippedParts };
}

/**
 * 幂等初始化 step02_active-idle 快照：
 * 1. 确保标准参数 ParamBreath（0..1，默认 0）存在；
 * 2. 确保局部叠加关键形组 forms/default-motion.json 存在；
 * 3. 确保 motions 清单、animations 映射与 physics 表已初始化（保留上游已有资产）。
 */
export function seedDefaultMotionSnapshot(upstream: StepSnapshot): StepSnapshot {
  const existingBreath = upstream.parameters.parameters.find(spec => spec.id === defaultMotionBreathSpec.id);
  const parameters = existingBreath
    ? upstream.parameters.parameters
    : [...upstream.parameters.parameters, { ...defaultMotionBreathSpec }];
  const forms = new Map(upstream.forms);
  if (!forms.has(defaultMotionBlendForm)) {
    forms.set(defaultMotionBlendForm, createFormGroup(defaultMotionBlendForm, {}));
  }
  const motions = upstream.motions ?? { version: 1 as const, kind: 'motions' as const, motions: [] };
  const animations = new Map(upstream.animations ?? []);
  const physics = upstream.physics ?? { version: 2 as const, kind: 'physics3' as const, fps: 60, groups: [] };
  return validateSnapshot({
    ...upstream,
    forms,
    parameters: { ...upstream.parameters, parameters },
    physics,
    motions,
    animations,
  });
}
