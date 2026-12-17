import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { shadowBindingsPath } from '../nine-axis/angle-artwork.ts';
import {
  defaultMotionPlanPath,
  validateDefaultMotionPlan,
  type DefaultMotionPlan,
  type DefaultMotionSource,
} from '../shared/default-motion.ts';
import { discoverRigSteps, isOfficialNineAxisStep, resolveStepKraPath } from '../shared/deformer/kra-catalog.ts';
import { loadRigMaterials } from '../shared/deformer/materials.ts';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
import { readStep } from '../shared/step-chain.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import type { PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

export type DefaultMotionPrepareOptions = {
  upstreamStep?: string;
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
};

async function readOptionalJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function readDefaultMotionSource(taskRoot: string, stepDir: string): Promise<DefaultMotionSource | undefined> {
  const raw = await readOptionalJson<Record<string, unknown>>(join(taskRoot, stepDir, 'source.json'));
  if (!raw || typeof raw.upstream !== 'string' || typeof raw.document !== 'string') return undefined;
  return {
    upstream: raw.upstream,
    document: raw.document,
    ...(typeof raw.shadows === 'string' ? { shadows: raw.shadows } : {}),
  };
}

export async function readDefaultMotionPlan(taskRoot: string, planStepDir: string = defaultMotionPlanPath): Promise<DefaultMotionPlan | undefined> {
  const raw = await readOptionalJson<unknown>(join(taskRoot, planStepDir, 'plan.json'));
  return raw === undefined ? undefined : validateDefaultMotionPlan(raw);
}

async function sectionStatus(taskRoot: string): Promise<Record<string, { status?: string } | undefined>> {
  const raw = await readOptionalJson<{ sections?: Record<string, { status?: string } | undefined> }>(join(taskRoot, 'run.json'));
  return raw?.sections ?? {};
}

async function isCompletedUpstream(
  taskRoot: string,
  step: string,
  sections: Record<string, { status?: string } | undefined>,
): Promise<boolean> {
  if (step === '.') return true;
  if (step.startsWith('facial-rig/')) {
    return (await readStep(join(taskRoot, step))).status === 'completed';
  }
  return isOfficialNineAxisStep(taskRoot, step, sections);
}

/**
 * 发现最新已完成的上游原生模型步骤（不含 default-motion 自身）：
 * 优先 facial-rig/step09_expressions -> 最新已完成的 facial-rig/* -> 官方 body-nine-axis / nine-axis。
 * 未完成或处于运行中的上游快照不会被误选。
 */
export async function discoverDefaultMotionUpstream(taskRoot: string, explicitStep?: string): Promise<string> {
  const candidates = (await discoverRigSteps(taskRoot)).filter(step => !step.startsWith('default-motion/'));
  const sections = await sectionStatus(taskRoot);
  if (explicitStep) {
    const normalized = posix.normalize(explicitStep.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '');
    if (!candidates.includes(normalized)) throw Error(`指定的上游步骤不存在或不是有效原生模型：${normalized}`);
    if (!await isCompletedUpstream(taskRoot, normalized, sections)) {
      throw Error(`指定的上游步骤尚未完成，不能作为默认动画规划基准：${normalized}`);
    }
    return normalized;
  }
  const completed: string[] = [];
  for (const step of candidates) {
    if (await isCompletedUpstream(taskRoot, step, sections)) completed.push(step);
  }
  const preferred = completed.find(step => step === 'facial-rig/step09_expressions')
    ?? completed.find(step => step.startsWith('facial-rig/'))
    ?? completed[0];
  if (!preferred) {
    throw Error(`未找到已完成的上游原生模型${candidates.length ? '（未完成：' + candidates.join('、') + '）' : ''}，请先完成九轴或五官绑定。`);
  }
  return preferred;
}

/**
 * 只读准备 step01_plan：解析上游模型与 KRA，记录 source.json，并将预览目录指向本步 workspace。
 */
export async function prepareDefaultMotionPlan(
  taskRoot: string,
  planStepDir: string,
  options: DefaultMotionPrepareOptions = {},
) {
  const existingSource = await readDefaultMotionSource(taskRoot, planStepDir);
  let upstream: string;
  if (options.upstreamStep) {
    upstream = await discoverDefaultMotionUpstream(taskRoot, options.upstreamStep);
    if (existingSource && existingSource.upstream !== upstream) {
      throw Error(`当前步骤草稿对应上游 ${existingSource.upstream}，切换为 ${upstream} 请使用 --retry 重新规划。`);
    }
  } else {
    upstream = existingSource
      ? await discoverDefaultMotionUpstream(taskRoot, existingSource.upstream)
      : await discoverDefaultMotionUpstream(taskRoot);
  }
  const kraPath = toTaskPath(taskRoot, await resolveStepKraPath(taskRoot, upstream));
  const shadows = toTaskPath(taskRoot, shadowBindingsPath(taskRoot, upstream));
  const sourceRecord: DefaultMotionSource = { upstream, document: kraPath, shadows };
  await writeAtomic(join(taskRoot, planStepDir, 'source.json'), JSON.stringify(sourceRecord, null, 2) + '\n');

  const materials = options.injectedAgents && !options.materialBounds
    ? undefined
    : await loadRigMaterials(taskRoot, join(taskRoot, upstream), { kraPath, krita: options.krita });
  const base = await loadStepSnapshot(
    taskRoot,
    upstream,
    materials?.layers ?? [],
    { canvas: materials?.canvas ?? [1024, 1024], includeLocalForms: true },
  );

  // step01_plan 仅只读观察上游快照，不写入任何模型表，预览落盘到本步 workspace。
  const readOnlyContext: PhysicsContext = {
    taskRoot,
    stepDir: upstream,
    previewDir: planStepDir,
    kraPath,
    krita: options.krita,
    base,
    source: '',
    drivers: {},
  };

  return { source: sourceRecord, context: readOnlyContext };
}
