import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { shadowBindingsPath } from '../nine-axis/angle-artwork.ts';
import {
  defaultMotionBlendForm,
  defaultMotionBreathSpec,
  defaultMotionPlanPath,
  seedDefaultMotionSnapshot,
  validateDefaultMotionPlan,
  type DefaultMotionPlan,
  type DefaultMotionSource,
} from '../shared/default-motion.ts';
import { discoverRigSteps, isOfficialNineAxisStep, resolveStepKraPath } from '../shared/deformer/kra-catalog.ts';
import { loadRigMaterials, parseKraCatalog } from '../shared/deformer/materials.ts';
import { equalExpressions, equalJson } from '../shared/deformer/mutate.js';
import { FACE_PARAM_IDS, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { inheritStepSnapshot, loadStepSnapshot, readStepTable, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import type { PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

/** 面捕主轴参数集合：默认待机（role=idle）动画禁止覆盖这些参数，防止与实时面捕打架。 */
export const TRACKING_MAIN_PARAM_IDS: ReadonlySet<string> = new Set([
  ...FACE_PARAM_IDS,
  ...Object.values(POSE_AXES).flatMap(group => Object.values(group).flatMap(axis => [axis.id, axis.driver])),
]);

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

/** 校验图层新父级是否挂在原上游父变形器下，且中间新增链路不包含其他已有上游变形器。 */
function isInsertedUnderUpstream(
  deformers: ReadonlyMap<string, { parent: string | null }>,
  upstreamDeformerIds: ReadonlySet<string>,
  oldParent: string,
  newParent: string | null | undefined,
): boolean {
  if (!newParent) return false;
  if (newParent === oldParent) return true;
  let cursor: string | null = newParent;
  const visited = new Set<string>();
  while (cursor) {
    if (cursor === oldParent) return true;
    if (upstreamDeformerIds.has(cursor) || visited.has(cursor)) return false;
    visited.add(cursor);
    cursor = deformers.get(cursor)?.parent ?? null;
  }
  return false;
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
  const catalog = materials ?? parseKraCatalog(await readFile(fromTaskPath(taskRoot, kraPath)));
  const base = await loadStepSnapshot(
    taskRoot,
    upstream,
    catalog.layers,
    { canvas: catalog.canvas, includeLocalForms: true },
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

/**
 * 准备 step02_active-idle：
 * - 读取 step01_plan 的 plan.json 与 source.json，核验上游已完成；
 * - 继承上游完整快照，幂等 seed ParamBreath、局部 blend 关键形组 default-motion 与 motions 清单；
 * - 注册增量保护 assertEdit（保护上游资产，允许插入局部子变形器、参数、有源物理与默认动画）。
 */
export async function prepareDefaultMotionActiveIdle(
  taskRoot: string,
  stepDir: string,
  planStepDir: string = defaultMotionPlanPath,
  options: DefaultMotionPrepareOptions = {},
) {
  const plan = await readDefaultMotionPlan(taskRoot, planStepDir);
  if (!plan) throw Error(`缺少规划清单 ${planStepDir}/plan.json，请先完成 step01_plan。`);
  const planSource = await readDefaultMotionSource(taskRoot, planStepDir);
  const existingSource = await readDefaultMotionSource(taskRoot, stepDir);

  let upstream: string;
  if (options.upstreamStep) {
    upstream = await discoverDefaultMotionUpstream(taskRoot, options.upstreamStep);
    if (planSource && planSource.upstream !== upstream) {
      throw Error(`规划清单 ${planStepDir} 基于上游 ${planSource.upstream}，与指定上游 ${upstream} 不一致，请先重跑 step01_plan。`);
    }
    if (existingSource && existingSource.upstream !== upstream) {
      throw Error(`当前步骤草稿对应上游 ${existingSource.upstream}，切换为 ${upstream} 请使用 --retry 重做。`);
    }
  } else if (existingSource) {
    upstream = await discoverDefaultMotionUpstream(taskRoot, existingSource.upstream);
    if (planSource && planSource.upstream !== existingSource.upstream) {
      throw Error(`当前步骤草稿对应上游 ${existingSource.upstream}，与规划上游 ${planSource.upstream} 不一致，请加 --retry 重做。`);
    }
  } else if (planSource) {
    upstream = await discoverDefaultMotionUpstream(taskRoot, planSource.upstream);
  } else {
    upstream = await discoverDefaultMotionUpstream(taskRoot);
  }

  const kraPath = toTaskPath(taskRoot, await resolveStepKraPath(taskRoot, upstream));
  const shadows = toTaskPath(taskRoot, shadowBindingsPath(taskRoot, upstream));
  const sourceRecord: DefaultMotionSource = { upstream, document: kraPath, shadows };
  await writeAtomic(join(taskRoot, stepDir, 'source.json'), JSON.stringify(sourceRecord, null, 2) + '\n');

  const materials = options.injectedAgents && !options.materialBounds
    ? undefined
    : await loadRigMaterials(taskRoot, join(taskRoot, stepDir), { kraPath, krita: options.krita });
  const catalog = materials ?? parseKraCatalog(await readFile(fromTaskPath(taskRoot, kraPath)));
  const rawUpstream = await loadStepSnapshot(
    taskRoot,
    upstream,
    catalog.layers,
    { canvas: catalog.canvas, includeLocalForms: true },
  );
  const inherited = await inheritStepSnapshot(taskRoot, upstream, rawUpstream);
  const base = seedDefaultMotionSnapshot(inherited);

  const localFormSource = defaultMotionBlendForm;
  const localFormFile = `forms/${localFormSource}.json`;
  const isLocalForm = (source: string) => source === localFormSource || source === localFormFile;
  const baseDeformers = new Map(base.deformers.deformers.map(d => [d.id, d]));
  const baseDeformerIds = new Set(baseDeformers.keys());
  const baseParams = new Map(base.parameters.parameters.map(p => [p.id, p]));
  const baseBindings = new Map(base.parameters.bindings.map(b => [b.id, b]));
  const basePhysicsGroups = new Map((base.physics?.groups ?? []).map(g => [g.id, g]));
  const baseIdleMotionSources = new Map(
    (base.motions?.motions ?? []).filter(m => m.role === 'idle').map(m => [m.id, m.source]),
  );

  function assertEdit(next: StepSnapshot, phase: 'edit' | 'physics' | 'final' = 'edit') {
    if (!equalJson(next.vtube, base.vtube)) {
      throw Error('默认动画与有源物理步骤不能修改上游面捕映射表 vtube.json');
    }
    if (!equalExpressions(base, next)) {
      throw Error('默认动画与有源物理步骤不能修改上游表情预设 expressions.json');
    }
    if (next.deformers.axis !== base.deformers.axis) {
      throw Error('不能修改上游中轴 axis');
    }
    if (!equalJson(next.deformers.glues ?? [], base.deformers.glues ?? [])) {
      throw Error('不能修改上游胶水 glues');
    }
    if (!equalJson(next.deformers.layerOverrides ?? {}, base.deformers.layerOverrides ?? {})) {
      throw Error('不能修改上游图层覆写 layerOverrides');
    }

    const nextDeformers = new Map(next.deformers.deformers.map(d => [d.id, d]));
    for (const [id, upstreamDef] of baseDeformers) {
      const currentDef = nextDeformers.get(id);
      if (!currentDef || !equalJson(currentDef, upstreamDef)) {
        throw Error('上游变形器受保护，不能修改或删除：' + id);
      }
    }
    const baseParents = base.deformers.parents ?? {};
    const nextParents = next.deformers.parents ?? {};
    for (const [layerId, oldParent] of Object.entries(baseParents)) {
      const newParent = nextParents[layerId];
      if (!isInsertedUnderUpstream(nextDeformers, baseDeformerIds, oldParent, newParent)) {
        throw Error(`图层 ${layerId} 只能挂在原上游父变形器 ${oldParent} 或其下本步新建的子变形器下，不能脱离或改挂到其他上游变形器`);
      }
    }

    const nextParams = new Map(next.parameters.parameters.map(p => [p.id, p]));
    for (const [id, upstreamParam] of baseParams) {
      if (!equalJson(upstreamParam, nextParams.get(id))) {
        throw Error('上游参数受保护，不能修改或删除：' + id);
      }
    }

    const nextBindings = new Map(next.parameters.bindings.map(b => [b.id, b]));
    for (const [id, upstreamBinding] of baseBindings) {
      if (!equalJson(upstreamBinding, nextBindings.get(id))) {
        throw Error('上游绑定受保护，不能修改或删除：' + id);
      }
    }
    for (const binding of next.parameters.bindings) {
      if (baseBindings.has(binding.id)) continue;
      if (!isLocalForm(binding.source)) {
        throw Error(`本步骤新增绑定 ${binding.id} 必须写入局部关键形组 ${localFormSource}`);
      }
      if (binding.mode !== 'blend') {
        throw Error(`本步骤新增绑定 ${binding.id} 必须使用 mode: "blend"，避免覆盖上游几何`);
      }
    }

    for (const [formSource, baseGroup] of base.forms) {
      if (isLocalForm(formSource)) continue;
      if (!equalJson(baseGroup, next.forms.get(formSource))) {
        throw Error('上游关键形组受保护，不能修改：' + formSource);
      }
    }

    const nextPhysicsGroups = new Map((next.physics?.groups ?? []).map(g => [g.id, g]));
    for (const [groupId, baseGroup] of basePhysicsGroups) {
      const nextGroup = nextPhysicsGroups.get(groupId);
      if (!nextGroup) {
        throw Error('必须保留上游物理组：' + groupId);
      }
      if (!equalJson(nextGroup.outputs, baseGroup.outputs)
        || !equalJson(nextGroup.vertices, baseGroup.vertices)
        || !equalJson(nextGroup.normalization, baseGroup.normalization)) {
        throw Error('上游物理组的输出通道、摆链节点与归一化配置受保护，不能修改：' + groupId);
      }
      for (const baseInput of baseGroup.inputs) {
        const preserved = nextGroup.inputs.some(input =>
          input.param === baseInput.param && input.type === baseInput.type && input.weight > 0);
        if (!preserved) {
          throw Error(`上游物理组 ${groupId} 必须保留原有输入驱动 ${baseInput.param} (${baseInput.type})`);
        }
      }
    }

    for (const ref of next.motions?.motions ?? []) {
      if (ref.role !== 'idle') continue;
      const doc = next.animations?.get(ref.source);
      if (!doc) continue;
      if (baseIdleMotionSources.get(ref.id) === ref.source && equalJson(doc, base.animations?.get(ref.source))) continue;
      for (const curve of doc.Curves) {
        if (curve.Target === 'Parameter' && TRACKING_MAIN_PARAM_IDS.has(curve.Id)) {
          throw Error(`默认待机动画 ${ref.id} 不能覆盖面捕主轴参数 ${curve.Id}，请改用 ParamBreath 或独立局部参数`);
        }
      }
    }

    if (phase === 'edit') return;

    const localGroup = next.forms.get(localFormSource) ?? next.forms.get(localFormFile);
    const hasLocalPose = Object.values(localGroup?.poses ?? {}).some(pose => Object.keys(pose).length > 0);
    const physicsChanged = !equalJson(next.physics, base.physics);
    if (!hasLocalPose && !physicsChanged) {
      throw Error('尚未写入任何有源物理或呼吸关键形改动，请先完成有源物理轮次');
    }

    if (phase === 'physics') return;

    const idleRefs = (next.motions?.motions ?? []).filter(ref => ref.role === 'idle');
    if (!idleRefs.length) {
      throw Error('尚未创建任何 role="idle" 默认动画');
    }
    const hasBreathCurve = idleRefs.some(ref =>
      next.animations?.get(ref.source)?.Curves.some(curve =>
        curve.Target === 'Parameter' && curve.Id === defaultMotionBreathSpec.id));
    if (!hasBreathCurve) {
      throw Error('默认待机动画中尚未包含 ParamBreath 呼吸曲线');
    }
  }

  const writeExpressions = await readStepTable(taskRoot, upstream, 'expressions') !== undefined;
  const context: PhysicsContext = {
    taskRoot,
    stepDir,
    kraPath,
    krita: options.krita,
    base,
    source: localFormSource,
    allowOpacity: true,
    writableForms: [localFormSource],
    writableAnimations: undefined,
    writableExpressions: [],
    assertEdit: snapshot => assertEdit(snapshot, 'edit'),
    drivers: {
      x: [defaultMotionBreathSpec.id, POSE_AXES.head.X.id, POSE_AXES.body.X.id],
      y: [defaultMotionBreathSpec.id, POSE_AXES.head.Y.id, POSE_AXES.body.Y.id],
      angle: [defaultMotionBreathSpec.id, POSE_AXES.head.Z.id, POSE_AXES.body.Z.id],
    },
  };

  const loadCurrent = () => loadStepSnapshot(taskRoot, stepDir, base.layers, { canvas: base.canvas, includeLocalForms: true });
  const hasDeformers = await hasFile(join(taskRoot, stepDir, 'deformers.json'));
  const hasParameters = await hasFile(join(taskRoot, stepDir, 'parameters.json'));
  const hasSnapshot = hasDeformers && hasParameters;

  if (!hasSnapshot) {
    const partialFiles = await Promise.all(
      ['deformers.json', 'parameters.json', 'physics.json', 'motions.json', 'rounds.json', 'notes.md']
        .map(async file => (await hasFile(join(taskRoot, stepDir, file)) ? file : undefined)),
    );
    const existing = partialFiles.filter((file): file is string => Boolean(file));
    if (existing.length > 0) {
      throw Error(`步骤目录 ${stepDir} 存在残缺草稿（缺少 deformers.json/parameters.json，但已有 ${existing.join('、')}），请使用 --retry 清理后重做，避免覆盖已有成果`);
    }
    await saveStepSnapshot(taskRoot, stepDir, base, {
      writableForms: [localFormSource],
      writeMotions: true,
      writableAnimations: [],
      writeExpressions,
      writableExpressions: [],
    });
  } else {
    const current = await loadCurrent();
    const missingMotions = await readStepTable(taskRoot, stepDir, 'motions') === undefined;
    const missingExpressions = writeExpressions && await readStepTable(taskRoot, stepDir, 'expressions') === undefined;
    const missingBreath = !current.parameters.parameters.some(p => p.id === defaultMotionBreathSpec.id);
    if (missingMotions || missingExpressions || missingBreath) {
      const recovered = seedDefaultMotionSnapshot({
        ...current,
        ...(missingMotions ? { motions: base.motions, animations: base.animations } : {}),
        ...(missingExpressions ? { expressions: base.expressions, expressionDocs: base.expressionDocs } : {}),
      });
      await saveStepSnapshot(taskRoot, stepDir, recovered, {
        writableForms: [localFormSource],
        writeMotions: true,
        writableAnimations: [],
        writeExpressions,
        writableExpressions: [],
      });
    }
  }

  assertEdit(await loadCurrent(), 'edit');

  return {
    plan,
    source: sourceRecord,
    context,
    verifyPhysicsRound: async () => assertEdit(await loadCurrent(), 'physics'),
    verifyFinal: async () => assertEdit(await loadCurrent(), 'final'),
  };
}
