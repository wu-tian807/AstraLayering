import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bodyNodes, checkBodyWarpGeometry, createBodyPointDeformer, evaluateHeadMountPose, lattice,
  resolveBodyHeadCoupling, resolveBodySecondaryCoupling, validateBodyNineAxis,
  type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import {
  BODY_LEAN_KEYS, bodyProportionMetrics, bodyRigBindings, solveBodyLean, suggestBodyLean, validateBodyLeanPose, validateBodyRig,
  type BodyLeanDiagnostics, type BodyLeanInputs, type BodyLeanPoses, type BodyRigBinding, type HeadProportionInput,
} from './solver/index.js';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { taskRootOf, toAgentPath } from '../shared/task-paths.ts';
import {
  axisEndpoints, checkPreservedBodyAxes, isRecord, optionalText, requireBodyAxes, saveBodyAxisFiles, validAxisDiagnostic,
} from './axis-delivery.ts';
import { bindBodyKraDocument, bodyKraCatalog, type BodyBuilt } from './kra-materials.ts';
import { renderLeanPreview, validateLeanPreviewRequest, type LeanPreviewRequest } from './lean-preview.ts';
import { bodyLeanWriteMarker, withBodyModelWrite } from './model-write.ts';
import { parseRigState, readBodyRig } from './rig-tool.ts';
import { parseBodyYState } from './y-tool.ts';
import { readBodyZState } from './z-tool.ts';

type BodyLeanState = {
  version: 1;
  assignments: Record<string, BodyRigBinding>;
  solveLean: BodyLeanPoses;
  diagnostics: BodyLeanDiagnostics;
};

function parseState(text: string): BodyLeanState {
  const state = JSON.parse(text) as BodyLeanState;
  if (state?.version !== 1 || !isRecord(state.assignments) || !isRecord(state.solveLean) || !isRecord(state.diagnostics?.lean)) {
    throw Error('lean.json 缺少 version 1、assignments、solveLean 或 diagnostics.lean');
  }
  for (const side of axisEndpoints) {
    const pose = state.solveLean[side];
    const normalized = validateBodyLeanPose(pose, 'full-body');
    if (!Object.keys(normalized).every(key => Object.hasOwn(pose, key))) {
      throw Error('lean.json 缺少完整的 solveLean.' + side);
    }
    state.solveLean[side] = normalized;
    const diagnostic = state.diagnostics.lean[side];
    if (!validAxisDiagnostic(diagnostic) ||
        !Number.isFinite(diagnostic.headMountScale) || diagnostic.headMountScale < 0.85 || diagnostic.headMountScale > 1.40 ||
        !Number.isFinite(diagnostic.headMountDropPx)) {
      throw Error('lean.json 的身体前倾诊断无效：' + side);
    }
  }
  return state;
}

export async function readBodyLeanState(directory: string) {
  const text = await optionalText(join(directory, 'lean.json'));
  return text === undefined ? undefined : parseState(text);
}

function checkLeanMotion(doc: BodyNineAxis, rig: ReturnType<typeof validateBodyRig>, state: BodyLeanState) {
  const rest = createBodyPointDeformer(doc);
  const visible = doc.parts.filter(part => !part.role && !part.shadow && part.material !== 'transparent');
  const samples = visible.map(part => {
    const points = lattice(part);
    return { part, points, neutral: rest(part, points) };
  });
  const bindings = bodyRigBindings(doc, rig);
  for (const lean of BODY_LEAN_KEYS.filter(key => key !== 0)) {
    const deform = createBodyPointDeformer(doc, 0, 0, 0, lean);
    if (!samples.some(({ part, points, neutral }) =>
      deform(part, points).some((value, i) => Math.abs(value - neutral[i]) > .01))) {
      throw Error('身体前倾=' + lean + ' 缺少有效形变');
    }
    if (lean === 10) {
      const mount = evaluateHeadMountPose(doc, 0, 0, 0, lean);
      if (!mount || mount.scale <= 1.005 || mount.scale > 1.40) {
        throw Error('身体前倾=+10 的 head_mount 等比缩放须大于 1.005 且不超过 1.40');
      }
    }
    if (lean === -10) {
      const mount = evaluateHeadMountPose(doc, 0, 0, 0, lean);
      if (!mount || mount.scale < 0.85 || mount.scale > 1.0) {
        throw Error('身体后仰=-10 的 head_mount 等比缩放须在 0.85 至 1.00 之间');
      }
    }
    const footLock = state.solveLean[lean < 0 ? 'neg' : 'pos'].footLock;
    for (const side of ['left', 'right'] as const) {
      if (!rig.legs || (footLock !== 'both' && footLock !== side)) continue;
      const point = Float32Array.from(rig.legs[side].contact);
      const surfaces = visible.filter(({ id, bbox }) =>
        ['legs', 'leg_' + side].some(region => bindings[id]?.region === region) &&
        point[0] >= bbox[0] && point[0] <= bbox[2] && point[1] >= bbox[1] && point[1] <= bbox[3]);
      if (surfaces.some(part => {
        const a = rest(part, point), b = deform(part, point);
        return Math.hypot(b[0] - a[0], b[1] - a[1]) >= .5;
      })) throw Error('身体前倾=' + lean + ' 的脚底锁地误差超出 0.5px：' + side);
    }
  }
}

export async function verifyBodyLeanDelivery(directory: string) {
  if (await optionalText(bodyLeanWriteMarker(directory)) !== undefined) {
    throw Error('身体前倾模型与记录尚未一起保存，请重新求解');
  }
  const section = dirname(directory);
  const [text, state, calibration, upstream] = await Promise.all([
    optionalText(join(directory, 'deformers.json')), readBodyLeanState(directory),
    readBodyRig(join(section, 'step02_body-y')), readFile(join(section, 'step05_body-z', 'deformers.json'), 'utf8'),
  ]);
  if (text === undefined || !state) throw Error('身体前倾缺少 deformers.json 或 lean.json，请先调用 solve_body_lean');
  if (!calibration) throw Error('缺少 Step02 的 rig.json');
  const upstreamDoc = validateBodyNineAxis(JSON.parse(upstream));
  const doc = validateBodyNineAxis(JSON.parse(text));
  const rig = validateBodyRig({ ...calibration, assignments: state.assignments }, doc);
  if (JSON.stringify(resolveBodyHeadCoupling(doc)) !== JSON.stringify(resolveBodyHeadCoupling(upstreamDoc))) {
    throw Error('身体前倾模型须保留上游 headCoupling');
  }
  if (JSON.stringify(resolveBodySecondaryCoupling(doc)) !== JSON.stringify(resolveBodySecondaryCoupling(upstreamDoc))) {
    throw Error('身体前倾模型须保留上游 secondaryCoupling');
  }
  for (const side of axisEndpoints) {
    if (state.diagnostics.lean[side].factor <= 0) throw Error('身体前倾限幅后没有有效行程：' + side);
  }
  requireBodyAxes(doc, ['y', 'x', 'z', 'lean']);
  checkPreservedBodyAxes(upstreamDoc, doc, ['x', 'y', 'z']);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  checkLeanMotion(doc, rig, state);
}

type WriteArgs = {
  revision?: string;
  assignments?: Record<string, BodyRigBinding>;
  solveLean?: BodyLeanInputs;
  preview?: LeanPreviewRequest;
};

async function readHeadMetrics(taskRoot: string, doc: BodyNineAxis): Promise<HeadProportionInput | undefined> {
  const rel = doc.source?.upstreamHeadModel;
  if (!rel) return undefined;
  const text = await optionalText(join(taskRoot, rel));
  if (!text) return undefined;
  try {
    const headDoc = JSON.parse(text) as { parts?: { id?: string; bbox?: number[] }[] };
    const parts = Array.isArray(headDoc.parts) ? headDoc.parts : [];
    const face = parts.find(p => p.id === 'face/face_base' || p.id === 'face_base')
      ?? parts.find(p => typeof p.id === 'string' && /(?:^|\/)face_base$/.test(p.id));
    if (!face?.bbox || face.bbox.length < 4) return undefined;
    const bangs = parts.find(p => p.id === 'hair/bangs' || p.id === 'bangs');
    const crownTopY = bangs?.bbox && bangs.bbox.length >= 4 ? Math.min(face.bbox[1], bangs.bbox[1]) : face.bbox[1];
    const chinY = face.bbox[3];
    const headHeightPx = chinY - crownTopY;
    return headHeightPx > 8 ? { headHeightPx, crownTopY } : undefined;
  } catch {
    return undefined;
  }
}

export function createBodyLeanTool(
  directory: string,
  upstreamBodyY: string,
  upstreamBodyZ: string,
  options: {
    taskRoot?: string;
    bindKra?: boolean;
    observationDirectory?: string;
    materialize?: (doc: BodyNineAxis, signal: AbortSignal) => Promise<BodyBuilt>;
  } = {},
): FunctionTool {
  const modelFile = join(directory, 'deformers.json'), stateFile = join(directory, 'lean.json');
  const marker = bodyLeanWriteMarker(directory);
  const taskRoot = options.taskRoot ?? dirname(dirname(directory));
  const observationDirectory = options.observationDirectory ?? join(directory, 'observations');
  const paths = [modelFile, stateFile, join(upstreamBodyZ, 'deformers.json'), join(upstreamBodyZ, 'z.json'),
    join(upstreamBodyY, 'rig.json'), join(upstreamBodyY, 'y.json'), marker];
  const load = () => Promise.all(paths.map(optionalText));
  let pending: Promise<unknown> = Promise.resolve();
  const run: FunctionTool['execute'] = async (args, signal, context) => {
    if (!isRecord(args) || Object.keys(args).some(key => !['revision', 'assignments', 'solveLean', 'preview'].includes(key))) {
      throw Error('solve_body_lean 参数须为对象，且仅接受 revision、assignments、solveLean、preview');
    }
    const { revision: supplied, assignments, solveLean, preview: rawPreview } = args as WriteArgs;
    const previewRequest = rawPreview === undefined ? undefined : validateLeanPreviewRequest(rawPreview);
    const before = await load();
    const [model, stateText, upstream, zText, rigText, yText, interruptedWrite] = before;
    if (upstream === undefined || zText === undefined) throw Error('缺少 Step05 的身体模型或 z.json');
    if (rigText === undefined) throw Error('缺少 Step02 的 rig.json');
    const zState = await readBodyZState(upstreamBodyZ);
    if (!zState) throw Error('Step05 的 z.json 无效');
    let saved = stateText === undefined ? undefined : parseState(stateText);
    let doc = validateBodyNineAxis(JSON.parse(model ?? upstream));
    const originalRig = parseRigState(rigText);
    const yState = yText === undefined ? undefined : parseBodyYState(yText);
    const bodyYSolve = yState?.solveY ?? originalRig.solveY;
    const bodyYDiagnostics = yState?.diagnostics ?? originalRig.diagnostics;
    const catalog = options.bindKra !== false && doc.source?.document ? await bodyKraCatalog(taskRoot, doc) : undefined;
    const revisionFor = (texts: (string | undefined)[]) =>
      createHash('sha256').update(JSON.stringify([catalog?.revision, ...texts])).digest('hex');
    let revision = revisionFor(before);
    const writes = assignments !== undefined || solveLean !== undefined;
    if ((writes || supplied !== undefined) && supplied !== revision) {
      throw Error('身体前倾数据或 KRA 已变化，请读取最新 revision');
    }
    if (assignments !== undefined && !isRecord(assignments)) throw Error('assignments 须为图层归属对象');
    if (solveLean !== undefined && (!isRecord(solveLean) || !Object.keys(solveLean).length)) {
      throw Error('solveLean 须为非空参数对象');
    }
    for (const side of axisEndpoints) {
      if (solveLean?.[side] !== undefined && (!isRecord(solveLean[side]) || !Object.keys(solveLean[side]).length)) {
        throw Error('solveLean.' + side + ' 须为非空参数对象');
      }
    }
    let rig = validateBodyRig({
      ...originalRig, assignments: { ...originalRig.assignments, ...yState?.assignments, ...zState.assignments, ...saved?.assignments, ...assignments },
    }, doc);
    const headMetrics = await readHeadMetrics(taskRoot, doc);
    const proportion = bodyProportionMetrics(rig, headMetrics);
    const suggestedLean = suggestBodyLean({ ...rig, solveY: bodyYSolve }, headMetrics);
    const landmarks = {
      crownTopY: headMetrics?.crownTopY ?? Math.round(rig.headPivot[1] - proportion.headHeightPx),
      headPivotY: rig.headPivot[1],
      neckBaseY: rig.neckBase[1],
      chestY: rig.chest[1],
      pelvisY: rig.pelvis[1],
      ...(rig.legs ? {
        hipY: Math.round((rig.legs.left.hip[1] + rig.legs.right.hip[1]) * 5) / 10,
        kneeY: Math.round((rig.legs.left.knee[1] + rig.legs.right.knee[1]) * 5) / 10,
        ankleY: Math.round((rig.legs.left.ankle[1] + rig.legs.right.ankle[1]) * 5) / 10,
        footContactY: Math.round((rig.legs.left.contact[1] + rig.legs.right.contact[1]) * 5) / 10,
      } : {}),
    };
    if (writes) {
      if (catalog) doc = await bindBodyKraDocument(taskRoot, doc);
      let poses = saved?.solveLean, diagnostics = saved?.diagnostics;
      if (!poses || !diagnostics || assignments !== undefined || solveLean !== undefined || interruptedWrite !== undefined || !model) {
        const { neg, pos, forwardMax, forwardBodyYMax, backwardMax, ...common } = solveLean ?? {};
        const mergedNeg = { ...poses?.neg, ...common, ...neg };
        const mergedPos = { ...poses?.pos, ...common, ...pos };
        if (typeof mergedPos.splitY !== 'number' || !Number.isFinite(mergedPos.splitY) ||
            typeof mergedNeg.splitY !== 'number' || !Number.isFinite(mergedNeg.splitY)) {
          throw Error('请先结合角色立绘与骨架坐标明确指定折弯分界线 splitY（腰/臀前后倾分界线的画布 Y 坐标）');
        }
        ({ doc, rig, poses, diagnostics } = solveBodyLean(doc, { ...rig, solveY: bodyYSolve, diagnostics: bodyYDiagnostics }, {
          ...(forwardMax !== undefined ? { forwardMax } : {}),
          ...(forwardBodyYMax !== undefined ? { forwardBodyYMax } : {}),
          ...(backwardMax !== undefined ? { backwardMax } : {}),
          neg: mergedNeg,
          pos: mergedPos,
        }, { attachments: catalog?.attachments, headMetrics }));
      }
      saved = { version: 1, assignments: rig.assignments ?? {}, solveLean: poses, diagnostics };
      signal.throwIfAborted();
      const [modelText, metadata] = await withBodyModelWrite(directory, async () => {
        const latest = await load();
        if (latest.some((value, i) => value !== before[i]) ||
            catalog && (await bodyKraCatalog(taskRoot, doc)).revision !== catalog.revision) {
          throw Error('求解期间身体九轴输入已变化，请重新读取');
        }
        signal.throwIfAborted();
        return saveBodyAxisFiles(marker, modelFile, stateFile, doc, saved);
      });
      revision = revisionFor([modelText, metadata, upstream, zText, rigText, yText, undefined]);
    }
    const bindings = bodyRigBindings(doc, rig, { attachments: catalog?.attachments });
    const payload: Record<string, unknown> = {
      revision, rig, proportion, landmarks, suggestedLean,
      leanDynamics: doc.leanDynamics,
      solveLean: saved?.solveLean, diagnostics: saved?.diagnostics,
      parts: doc.parts.map(({ id, uuid, partId, bbox, role }) => ({ id, uuid, partId, bbox, role, assignment: bindings[id] })),
    };
    if (options.materialize) {
      const effectivePreview: LeanPreviewRequest = previewRequest ?? { mode: writes ? 'keyframes' : 'ruler' };
      if (!saved && effectivePreview.mode !== 'ruler') {
        throw Error('尚未求解身体前倾，请先提交 solveLean 后再预览关键帧、连续帧或联动效果');
      }
      const built = await options.materialize(doc, signal);
      const root = context?.root ?? taskRootOf(directory);
      const destination = context ? join(context.workspace, 'bitmaps') : observationDirectory;
      const rendered = await renderLeanPreview({
        built,
        landmarks,
        framing: rig.framing,
        splitY: saved?.solveLean.pos.splitY ?? null,
        request: effectivePreview,
        destination,
        signal,
      });
      payload.preview = {
        mode: rendered.mode,
        savedPath: await toAgentPath(root, rendered.savedPath),
        labels: rendered.labels,
      };
      return {
        success: true,
        contentItems: [
          { type: 'inputText', text: JSON.stringify(payload) },
          { type: 'inputImage', imageUrl: `data:image/png;base64,${rendered.png.toString('base64')}` },
        ],
      };
    }
    return textResult(payload);
  };
  return {
    ...toolDefinition('solve_body_lean', fileURLToPath(new URL('./tools/', import.meta.url))),
    execute(...args) {
      const result = pending.then(() => run(...args));
      pending = result.catch(() => {});
      return result;
    },
  };
}
