import type { ParameterSpec } from './deformer/types.js';

/** 默认动画与有源物理的独立 section 标识。 */
export const defaultMotionSection = 'default-motion' as const;

/** 默认动画与有源物理的步骤顺序：当前开放 step01_plan（部件盘点与需求分类）。 */
export const defaultMotionPlanStep = 'step01_plan' as const;
export const defaultMotionSteps = [defaultMotionPlanStep] as const;
export type DefaultMotionStep = typeof defaultMotionSteps[number];

export const defaultMotionPlanPath = `${defaultMotionSection}/${defaultMotionPlanStep}` as const;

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
