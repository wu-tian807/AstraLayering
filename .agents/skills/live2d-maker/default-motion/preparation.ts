import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
defaultMotionBlendForm,
defaultMotionBreathSpec,
defaultMotionPlanPath,
seedDefaultMotionSnapshot,
validateDefaultMotionPlan,
type DefaultMotionPlan,
type DefaultMotionSource,
} from '../shared/default-motion.ts';
import { loadRigMaterials, parseKraCatalog } from '../shared/deformer/materials.ts';
import { FACE_PARAM_IDS, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { safeTaskPath } from '../shared/task-paths.ts';
import type { PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { isWritableForm } from '../shared/tools/rig-scope.ts';
import { modelSteps, modelVersion } from '../workflow/model-files.ts';
import { readExecution } from '../workflow/executions.ts';
import { requireCurrentLayout } from '../workflow/layout.ts';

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

export async function readDefaultMotionSource(taskRoot: string, _step?: string): Promise<DefaultMotionSource | undefined> {
  const id = (await requireCurrentLayout(taskRoot))?.executions?.[defaultMotionPlanPath];
  if (!id) return;
  const execution = await readExecution(taskRoot, id);
  if (execution.state === 'pending') return;
  const upstream = Object.keys(execution.sources ?? {})[0];
  if (upstream) return { upstream, document: 'character.kra', shadows: 'shadows.json' };
}

export async function readDefaultMotionPlan(taskRoot: string, _dir?: string): Promise<DefaultMotionPlan | undefined> {
  const raw = await readOptionalJson<unknown>(join(taskRoot, 'motion-plan.json'));
  return raw === undefined ? undefined : validateDefaultMotionPlan(raw);
}

export async function discoverDefaultMotionUpstream(root: string, explicit?: string) {
  const models = (await modelSteps(root)).filter(model => !model.step.startsWith('default-motion/'));
  const selected = explicit ? models.find(model => model.step === explicit) : models.find(model => model.state === 'completed');
  if (!selected) throw Error('未找到有效的上游原生模型：' + (explicit ?? '请先完成九轴或五官绑定'));
  if (selected.state !== 'completed') throw Error('指定的上游步骤尚未完成：' + explicit);
  return selected.step;
}

async function currentModel(root: string, options: DefaultMotionPrepareOptions) {
  const path = await safeTaskPath(root, 'character.kra');
  const catalog = options.injectedAgents && !options.materialBounds ? parseKraCatalog(await readFile(path))
    : await loadRigMaterials(root, '.', { kraPath: path, krita: options.krita });
  return loadStepSnapshot(root, '.', catalog.layers, { canvas: catalog.canvas, includeLocalForms: true });
}

export async function prepareDefaultMotionPlan(taskRoot: string, planStepDir: string, options: DefaultMotionPrepareOptions = {}) {
  const upstream = await discoverDefaultMotionUpstream(taskRoot, options.upstreamStep);
  const source = { upstream, document: 'character.kra', shadows: 'shadows.json' };
  const root = await modelVersion(taskRoot, upstream);
  const context: PhysicsContext = { taskRoot, stepDir: root, previewDir: planStepDir, kraPath: join(root, source.document),
    krita: options.krita, base: await currentModel(root, options), source: '', drivers: {} };
  return { source, context };
}

export async function prepareDefaultMotionActiveIdle(taskRoot: string, _stepDir: string, _planStepDir = defaultMotionPlanPath as string,
  options: DefaultMotionPrepareOptions = {}) {
  const plan = await readDefaultMotionPlan(taskRoot);
  if (!plan) throw Error('缺少规划清单 motion-plan.json，请先完成 step01_plan。');
  const sourceRecord = await readDefaultMotionSource(taskRoot);
  if (!sourceRecord || options.upstreamStep && sourceRecord.upstream !== options.upstreamStep) throw Error('请按所选的上游重新规划默认动画。');
  const base = seedDefaultMotionSnapshot(await currentModel(taskRoot, options));

  const localFormSource = defaultMotionBlendForm;
  const localFormFile = `forms/${localFormSource}.json`;
  const writableForms = [localFormSource];

  function assertEdit(next: StepSnapshot, phase: 'edit' | 'physics' | 'final' = 'edit') {
    for (const binding of next.parameters.bindings) {
      if (!isWritableForm(writableForms, binding.source)) continue;
      if (binding.mode !== 'blend') {
        throw Error(`本步骤新增绑定 ${binding.id} 必须使用 mode: "blend"，避免覆盖既有几何`);
      }
    }

    for (const ref of next.motions?.motions ?? []) {
      if (ref.role !== 'idle') continue;
      const doc = next.animations?.get(ref.source);
      if (!doc) continue;
      for (const curve of doc.Curves) {
        if (curve.Target === 'Parameter' && TRACKING_MAIN_PARAM_IDS.has(curve.Id)) {
          throw Error(`默认待机动画 ${ref.id} 不能覆盖面捕主轴参数 ${curve.Id}，请改用 ParamBreath 或独立局部参数`);
        }
      }
    }

    if (phase === 'edit') return;

    const localGroup = next.forms.get(localFormSource) ?? next.forms.get(localFormFile);
    const hasLocalPose = Object.values(localGroup?.poses ?? {}).some(pose => Object.keys(pose).length > 0);
    const hasBreathPhysics = (next.physics?.groups ?? []).some(group =>
      group.inputs.some(input => input.param === defaultMotionBreathSpec.id && input.weight > 0));
    if (!hasLocalPose && !hasBreathPhysics) {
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

  const context: PhysicsContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath: sourceRecord.document,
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

  const loadCurrent = () => loadStepSnapshot(taskRoot, '.', base.layers, { canvas: base.canvas, includeLocalForms: true });
  await saveStepSnapshot(taskRoot, '.', base, { writableForms, writeMotions: true, writableAnimations: [], writableExpressions: [] });
  assertEdit(await loadCurrent(), 'edit');

  return {
    plan,
    source: sourceRecord,
    context,
    verifyPhysicsRound: async () => assertEdit(await loadCurrent(), 'physics'),
    verifyFinal: async () => assertEdit(await loadCurrent(), 'final'),
  };
}
