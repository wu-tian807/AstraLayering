import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bodyCapabilities, bodyNodes, checkBodyWarpGeometry, resolveBodyYDynamics, validateBodyNineAxis, validateBodyYDynamics,
  type BodyNineAxis, type BodyYDynamics, type ResolvedBodyYDynamics,
} from '../shared/body-nine-axis-model.js';
import {
  BODY_KNEE_INWARD_KEYS, BODY_Y_KEYS, MIN_BODY_JACOBIAN,
  bodyProportionMetrics, bodyRigBindings, solveBodyY, suggestBodyY, validateBodyKneeInwardPose, validateBodyRig, validateBodyYPose,
  type BodyKneeInwardPose, type BodyRigBinding, type BodyRigDiagnostics, type BodyYPoses, type BodyYSolveInputs, type HeadProportionInput,
} from './solver/index.js';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { fromTaskPath, taskRootOf, toAgentPath } from '../shared/task-paths.ts';
import { isRecord, optionalText, requireBodyAxes, saveBodyAxisFiles, validAxisDiagnostic } from './axis-delivery.ts';
import { bindBodyKraDocument, bodyKraCatalog, type BodyBuilt } from './kra-materials.ts';
import { bodyYWriteMarker, withBodyModelWrite } from './model-write.ts';
import { parseRigState, readBodyRig } from './rig-tool.ts';
import { renderBodyYPreview, validateBodyYPreviewRequest, type BodyYPreviewRequest } from './y-preview.ts';

export type BodyYState = {
  version: 1;
  rigHash?: string;
  assignments: Record<string, BodyRigBinding>;
  solveY: BodyYPoses;
  kneeInward?: Required<BodyKneeInwardPose>;
  yDynamics: ResolvedBodyYDynamics;
  diagnostics: BodyRigDiagnostics;
};

function rigGeometryHash(rig: {
  framing: string; pelvis: number[]; chest: number[]; neckBase: number[]; headPivot: number[];
  legs?: unknown; arms?: unknown; assignments?: Record<string, BodyRigBinding>;
}) {
  const assignments = rig.assignments
    ? Object.fromEntries(Object.keys(rig.assignments).sort().map(key => [key, rig.assignments![key]]))
    : null;
  return createHash('sha256').update(JSON.stringify({
    framing: rig.framing, pelvis: rig.pelvis, chest: rig.chest, neckBase: rig.neckBase, headPivot: rig.headPivot,
    legs: rig.legs ?? null, arms: rig.arms ?? null, assignments,
  })).digest('hex');
}

export function parseBodyYState(text: string): BodyYState {
  const state = JSON.parse(text) as BodyYState;
  if (state?.version !== 1 || !isRecord(state.assignments) || !isRecord(state.solveY) || !isRecord(state.diagnostics?.y)) {
    throw Error('y.json 缺少 version 1、assignments、solveY 或 diagnostics.y');
  }
  const yDynamics = { ...resolveBodyYDynamics(undefined), ...validateBodyYDynamics(state.yDynamics ?? {}) };
  return {
    version: 1,
    ...(typeof state.rigHash === 'string' ? { rigHash: state.rigHash } : {}),
    assignments: state.assignments,
    solveY: state.solveY,
    ...(state.kneeInward !== undefined ? { kneeInward: state.kneeInward } : {}),
    yDynamics,
    diagnostics: state.diagnostics,
  };
}

export async function readBodyYState(directory: string): Promise<BodyYState | undefined> {
  const text = await optionalText(join(directory, 'y.json'));
  return text === undefined ? undefined : parseBodyYState(text);
}

export async function verifyBodyYDelivery(directory: string, options: { allowLegacy?: boolean } = {}) {
  if (await optionalText(bodyYWriteMarker(directory)) !== undefined) {
    throw Error('身体 Y 轴模型与记录尚未一起保存，请重新求解');
  }
  const [compiled, rig, state] = await Promise.all([
    optionalText(join(directory, 'deformers.json')),
    readBodyRig(directory),
    readBodyYState(directory),
  ]);
  if (compiled === undefined || !rig) {
    throw Error('身体 Y 轴缺少 deformers.json 或 rig.json，请先调用 solve_body_rig 与 solve_body_y');
  }
  const doc = validateBodyNineAxis(JSON.parse(compiled));
  if (!state) {
    if (!options.allowLegacy || !rig.solveY || !rig.modelHash) {
      throw Error('身体 Y 轴缺少 y.json，请先调用 solve_body_y');
    }
    if (rig.modelHash !== createHash('sha256').update(compiled).digest('hex')) {
      throw Error('身体模型和 rig.json 尚未一起保存，请重新求解');
    }
    requireBodyAxes(doc, ['y']);
    for (const direction of ['down', 'up'] as const) {
      const d = rig.diagnostics?.y?.[direction], y = direction === 'down' ? '-10' : '10';
      const changed = doc.parts.some(p => !p.role && !p.shadow && p.keyformsY?.[y]?.some((q, i) =>
        Math.hypot(q[0] - p.keyforms['0'][i][0], q[1] - p.keyforms['0'][i][1]) > .01));
      if (!validAxisDiagnostic(d) || !(d.factor > 0) || !(d.minJacobian >= MIN_BODY_JACOBIAN) || !(d.anchorErrorPx < .5) || !changed) {
        throw Error(`Body Y ${direction} 缺少有效形变，或超出脚底误差与网格安全阈值`);
      }
    }
    for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
    return;
  }
  const currentRigHash = rigGeometryHash(rig);
  if (state.rigHash && state.rigHash !== currentRigHash) {
    throw Error('身体骨架 rig.json 已更新，请重新调用 solve_body_y 求解以同步最新骨架');
  }
  validateBodyRig({ ...rig, assignments: { ...rig.assignments, ...state.assignments } }, doc);
  requireBodyAxes(doc, ['y']);
  for (const direction of ['down', 'up'] as const) {
    validateBodyYPose(state.solveY?.[direction], rig.framing);
    const d = state.diagnostics?.y[direction], y = direction === 'down' ? '-10' : '10';
    const changed = doc.parts.some(p => !p.role && !p.shadow && p.keyformsY?.[y]?.some((q, i) =>
      Math.hypot(q[0] - p.keyforms['0'][i][0], q[1] - p.keyforms['0'][i][1]) > .01));
    if (!validAxisDiagnostic(d) || !(d.factor > 0) || !(d.minJacobian >= MIN_BODY_JACOBIAN) || !(d.anchorErrorPx < .5) || !changed) {
      throw Error(`Body Y ${direction} 缺少有效形变，或超出脚底误差与网格安全阈值`);
    }
  }
  if (rig.framing === 'full-body') {
    requireBodyAxes(doc, ['kneeInward']);
    const ki = validateBodyKneeInwardPose(state.kneeInward, rig.framing);
    const d = state.diagnostics?.kneeInward;
    const changed = doc.parts.some(p => !p.role && !p.shadow && p.keyformsKneeInward?.['10']?.some((q, i) =>
      Math.hypot(q[0] - p.keyforms['0'][i][0], q[1] - p.keyforms['0'][i][1]) > .01));
    if (!validAxisDiagnostic(d) || !(d.factor > 0) || !(ki.kneeInwardPx > 0) || !changed) {
      throw Error('全身模型的腿部内扣通道（ParamBodyKneeInward）须先设定有效极限');
    }
  } else {
    if (bodyCapabilities(doc).kneeInward.max > 0) {
      throw Error('非全身模型不应包含腿部内扣通道');
    }
  }
  if (JSON.stringify(resolveBodyYDynamics(doc)) !== JSON.stringify(state.yDynamics)) {
    throw Error('deformers.json 与 y.json 的 yDynamics 不一致，请重新求解');
  }
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
}

async function readHeadMetrics(taskRoot: string, doc: BodyNineAxis): Promise<HeadProportionInput | undefined> {
  const rel = doc.source?.upstreamHeadModel;
  if (!rel) return undefined;
  const text = await optionalText(fromTaskPath(taskRoot, rel));
  if (!text) return undefined;
  try {
    const headDoc = JSON.parse(text) as { parts?: { id?: string; bbox?: number[] }[] };
    const parts = Array.isArray(headDoc.parts) ? headDoc.parts : [];
    const face = parts.find(p => p.id === 'face/face_base' || p.id === 'face_base')
      ?? parts.find(p => typeof p.id === 'string' && /(?:^|\/)face_base$/.test(p.id));
    if (!face?.bbox || face.bbox.length < 4) return undefined;
    const bangs = parts.find(p => p.id === 'hair/bangs' || p.id === 'bangs');
    const crownTopY = bangs?.bbox && bangs.bbox.length >= 4 ? Math.min(face.bbox[1], bangs.bbox[1]) : face.bbox[1];
    const headHeightPx = face.bbox[3] - crownTopY;
    return headHeightPx > 8 ? { headHeightPx, crownTopY } : undefined;
  } catch {
    return undefined;
  }
}

type WriteArgs = {
  revision?: string;
  assignments?: Record<string, BodyRigBinding>;
  solveY?: BodyYSolveInputs;
  preview?: BodyYPreviewRequest;
};

export function createBodyYTool(
  directory: string,
  upstream: string,
  options: {
    taskRoot?: string;
    bindKra?: boolean;
    observationDirectory?: string;
    materialize?: (doc: BodyNineAxis, signal: AbortSignal) => Promise<BodyBuilt>;
  } = {},
): FunctionTool {
  const modelFile = join(directory, 'deformers.json');
  const stateFile = join(directory, 'y.json');
  const rigFile = join(directory, 'rig.json');
  const marker = bodyYWriteMarker(directory);
  const taskRoot = options.taskRoot ?? dirname(dirname(directory));
  const observationDirectory = options.observationDirectory ?? join(directory, 'observations');
  const paths = [modelFile, stateFile, rigFile, join(upstream, 'deformers.json'), marker];
  const load = () => Promise.all(paths.map(optionalText));
  let pending: Promise<unknown> = Promise.resolve();

  const run: FunctionTool['execute'] = async (args, signal, context) => {
    if (!isRecord(args) || Object.keys(args).some(key => !['revision', 'assignments', 'solveY', 'preview'].includes(key))) {
      throw Error('solve_body_y 参数须为对象，且仅接受 revision、assignments、solveY、preview');
    }
    const { revision: supplied, assignments, solveY: rawSolveY, preview: rawPreview } = args as WriteArgs;
    const previewRequest = rawPreview === undefined ? undefined : validateBodyYPreviewRequest(rawPreview);
    const before = await load();
    const [model, stateText, rigText, upstreamText, interruptedWrite] = before;
    if (upstreamText === undefined) throw Error('缺少 Step01 的 deformers.json');
    if (rigText === undefined) throw Error('缺少身体骨架 rig.json，请先调用 solve_body_rig 标定骨架');
    let saved = stateText === undefined ? undefined : parseBodyYState(stateText);
    let doc = validateBodyNineAxis(JSON.parse(model ?? upstreamText));
    const originalRig = parseRigState(rigText, doc);
    const catalog = options.bindKra !== false && doc.source?.document ? await bodyKraCatalog(taskRoot, doc) : undefined;
    const revisionFor = (texts: (string | undefined)[]) =>
      createHash('sha256').update(JSON.stringify([catalog?.revision, ...texts])).digest('hex');
    let revision = revisionFor(before);
    const writes = assignments !== undefined || rawSolveY !== undefined;
    if ((writes || supplied !== undefined) && supplied !== revision) {
      throw Error('身体 Y 轴数据或 KRA 已变化，请先读取最新 revision');
    }
    if (assignments !== undefined && !isRecord(assignments)) throw Error('assignments 须为图层归属对象');
    if (rawSolveY !== undefined && (!isRecord(rawSolveY) || !Object.keys(rawSolveY).length)) {
      throw Error('solveY 须为非空参数对象');
    }
    const explicitAssignments = assignments !== undefined
      ? { ...saved?.assignments, ...assignments }
      : (saved?.assignments ?? {});
    let rig = validateBodyRig({
      ...originalRig,
      assignments: { ...originalRig.assignments, ...explicitAssignments },
    }, doc);
    const headMetrics = await readHeadMetrics(taskRoot, doc);
    const proportion = bodyProportionMetrics(rig, headMetrics);
    const suggestedSolveY = suggestBodyY(rig, headMetrics);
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
      const nextInputs: BodyYSolveInputs = {};
      const currentRigHash = rigGeometryHash(originalRig);
      const rigChanged = saved?.rigHash !== undefined && saved.rigHash !== currentRigHash;
      const resolveAll = assignments !== undefined || rigChanged || interruptedWrite !== undefined || !model;
      const mergedDown = rawSolveY?.down ?? (resolveAll ? saved?.solveY.down : undefined);
      const mergedUp = rawSolveY?.up ?? (resolveAll ? saved?.solveY.up : undefined);
      const mergedKneeInward = rawSolveY?.kneeInward ?? (resolveAll ? saved?.kneeInward : undefined);
      const mergedDynamics: BodyYDynamics | undefined = rawSolveY?.yDynamics
        ? { ...resolveBodyYDynamics(doc), ...saved?.yDynamics, ...rawSolveY.yDynamics }
        : (resolveAll ? saved?.yDynamics : undefined);
      if (mergedDown !== undefined) nextInputs.down = mergedDown;
      if (mergedUp !== undefined) nextInputs.up = mergedUp;
      if (mergedKneeInward !== undefined) nextInputs.kneeInward = mergedKneeInward;
      if (mergedDynamics !== undefined) nextInputs.yDynamics = mergedDynamics;
      if (!Object.keys(nextInputs).length) {
        throw Error('请提供 solveY.down、solveY.up、solveY.kneeInward 或 solveY.yDynamics');
      }
      const solved = solveBodyY(doc, rig, nextInputs, { attachments: catalog?.attachments });
      doc = solved.doc;
      rig = solved.rig;
      if (options.materialize && previewRequest) {
        const nextCaps = bodyCapabilities(doc);
        const nextHasY = BODY_Y_KEYS.every(k => nextCaps.y.keys.includes(k));
        if (!nextHasY && previewRequest.mode !== 'ruler' && previewRequest.mode !== 'custom') {
          throw Error('尚未完成身体 Y 轴 -10/+10 求解，请先提交 solveY.down 与 solveY.up 后再预览关键帧或连续帧');
        }
        if (previewRequest.mode === 'knee_inward' && rig.framing === 'full-body' && !BODY_KNEE_INWARD_KEYS.every(k => nextCaps.kneeInward.keys.includes(k))) {
          throw Error('尚未求解腿部内扣通道，请先提交 solveY.kneeInward 后再预览 knee_inward');
        }
      }
      const nextPoses: BodyYPoses = { ...saved?.solveY, ...solved.poses };
      const nextKneeInward = rig.framing === 'full-body' ? (solved.kneeInward ?? saved?.kneeInward) : undefined;
      const nextDiagnostics: BodyRigDiagnostics = {
        y: { ...saved?.diagnostics?.y, ...solved.diagnostics.y },
        ...(rig.framing === 'full-body' && (solved.diagnostics.kneeInward ?? saved?.diagnostics?.kneeInward)
          ? { kneeInward: solved.diagnostics.kneeInward ?? saved?.diagnostics?.kneeInward }
          : {}),
      };
      saved = {
        version: 1,
        rigHash: currentRigHash,
        assignments: explicitAssignments,
        solveY: nextPoses,
        ...(nextKneeInward ? { kneeInward: nextKneeInward } : {}),
        yDynamics: solved.yDynamics,
        diagnostics: nextDiagnostics,
      };
      signal.throwIfAborted();
      const [modelText, metadata] = await withBodyModelWrite(directory, async () => {
        const latest = await load();
        if (latest.some((value, i) => value !== before[i]) ||
            catalog && (await bodyKraCatalog(taskRoot, doc)).revision !== catalog.revision) {
          throw Error('求解期间身体 Y 轴输入已变化，请重新读取');
        }
        signal.throwIfAborted();
        return saveBodyAxisFiles(marker, modelFile, stateFile, doc, saved);
      });
      revision = revisionFor([modelText, metadata, rigText, upstreamText, undefined]);
    }

    const bindings = bodyRigBindings(doc, rig, { attachments: catalog?.attachments });
    const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
    const payload: Record<string, unknown> = {
      revision, rig, proportion, landmarks, suggestedSolveY,
      yDynamics: resolveBodyYDynamics(doc),
      solveY: saved?.solveY,
      kneeInward: saved?.kneeInward,
      diagnostics: saved?.diagnostics,
      unassigned,
      parts: doc.parts.map(({ id, uuid, partId, bbox, role }) => ({ id, uuid, partId, bbox, role, assignment: bindings[id] })),
    };

    if (options.materialize) {
      const caps = bodyCapabilities(doc);
      const hasY = BODY_Y_KEYS.every(k => caps.y.keys.includes(k));
      let effectivePreview: BodyYPreviewRequest = previewRequest ?? { mode: writes ? 'keyframes' : 'ruler' };
      if (!previewRequest && writes && !hasY) {
        const partialFrames: { y: number; kneeInward?: number }[] = [{ y: 0, kneeInward: 0 }];
        if (caps.y.min < 0) partialFrames.push({ y: caps.y.min });
        if (caps.y.max > 0) partialFrames.push({ y: caps.y.max });
        effectivePreview = { mode: 'custom', frames: partialFrames };
      }
      if (!hasY && effectivePreview.mode !== 'ruler' && effectivePreview.mode !== 'custom') {
        throw Error('尚未完成身体 Y 轴 -10/+10 求解，请先提交 solveY.down 与 solveY.up 后再预览关键帧或连续帧');
      }
      if (effectivePreview.mode === 'knee_inward' && rig.framing === 'full-body' && !BODY_KNEE_INWARD_KEYS.every(k => caps.kneeInward.keys.includes(k))) {
        throw Error('尚未求解腿部内扣通道，请先提交 solveY.kneeInward 后再预览 knee_inward');
      }
      const built = await options.materialize(doc, signal);
      const root = context?.root ?? taskRootOf(directory);
      const destination = context ? join(context.workspace, 'bitmaps') : observationDirectory;
      const rendered = await renderBodyYPreview({
        built,
        landmarks,
        framing: rig.framing,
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
    ...toolDefinition('solve_body_y', fileURLToPath(new URL('./tools/', import.meta.url))),
    execute(...args) {
      const result = pending.then(() => run(...args));
      pending = result.catch(() => {});
      return result;
    },
  };
}
