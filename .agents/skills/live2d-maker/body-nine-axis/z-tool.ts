import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bodyNodes, checkBodyWarpGeometry, createBodyPointDeformer, evaluateHeadMountPose, lattice,
  resolveBodyHeadCoupling, resolveBodySecondaryCoupling, validateBodyHeadCoupling, validateBodyNineAxis,
  type BodyHeadCoupling, type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import {
  BODY_Z_KEYS, bodyRigBindings, persistBodyHeadCoupling, solveBodyZ, suggestBodyZ, validateBodyRig, validateBodyZPose,
  type BodyRigBinding, type BodyZDiagnostics, type BodyZInputs, type BodyZPoses,
} from './solver/index.js';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import {
  axisEndpoints, checkPreservedBodyAxes, isRecord, optionalText, requireBodyAxes, saveBodyAxisFiles, validAxisDiagnostic,
} from './axis-delivery.ts';
import { bindBodyKraDocument, bodyKraCatalog } from './kra-materials.ts';
import { bodyZWriteMarker, withBodyModelWrite } from './model-write.ts';
import { readBodyPlan, validateBodyPlan } from './plan-tool.ts';
import { parseRigState, readBodyRig } from './rig-tool.ts';
import { parseBodyXState } from './x-tool.ts';
import { parseBodyYState } from './y-tool.ts';

type BodyPlan = ReturnType<typeof validateBodyPlan>;
type BodyZState = {
  version: 1;
  plan: BodyPlan;
  assignments: Record<string, BodyRigBinding>;
  headCoupling: ReturnType<typeof resolveBodyHeadCoupling>;
  solveZ: BodyZPoses;
  diagnostics: BodyZDiagnostics;
};

function parseState(text: string): BodyZState {
  const state = JSON.parse(text) as BodyZState;
  if (state?.version !== 1 || !isRecord(state.assignments) || !isRecord(state.solveZ) || !isRecord(state.diagnostics?.z)) {
    throw Error('z.json 缺少 version 1、assignments、solveZ 或 diagnostics.z');
  }
  validateBodyPlan(state.plan);
  validateBodyHeadCoupling(state.headCoupling);
  for (const side of axisEndpoints) {
    const pose = state.solveZ[side];
    const normalized = validateBodyZPose(pose, 'full-body');
    if (!Object.keys(normalized).every(key => Object.hasOwn(pose, key))) {
      throw Error('z.json 缺少完整的 solveZ.' + side);
    }
    const diagnostic = state.diagnostics.z[side];
    if (!validAxisDiagnostic(diagnostic) || !Number.isFinite(diagnostic.headMountTiltDeg) ||
        Math.abs(diagnostic.headMountTiltDeg) >= 14) throw Error('z.json 的身体 Z 轴诊断无效：' + side);
  }
  return state;
}

export async function readBodyZState(directory: string) {
  const text = await optionalText(join(directory, 'z.json'));
  return text === undefined ? undefined : parseState(text);
}

function checkZMotion(doc: BodyNineAxis, rig: ReturnType<typeof validateBodyRig>, state: BodyZState, plan: BodyPlan) {
  const rest = createBodyPointDeformer(doc);
  const visible = doc.parts.filter(part => !part.role && !part.shadow && part.material !== 'transparent');
  const samples = visible.map(part => {
    const points = lattice(part);
    return { part, points, neutral: rest(part, points) };
  });
  const bindings = bodyRigBindings(doc, rig);
  const polarity = plan.binding.z === 'forward' ? 1 : -1;
  for (const z of BODY_Z_KEYS.filter(key => key !== 0)) {
    const deform = createBodyPointDeformer(doc, 0, 0, z);
    if (!samples.some(({ part, points, neutral }) =>
      deform(part, points).some((value, i) => Math.abs(value - neutral[i]) > .01))) {
      throw Error('身体 Z=' + z + ' 缺少有效形变');
    }
    if (Math.abs(z) === 10) {
      const tilt = evaluateHeadMountPose(doc, 0, 0, z)?.rotationDeg;
      if (tilt === undefined || tilt * Math.sign(z) * polarity <= 0 || Math.abs(tilt) >= 14) {
        throw Error('身体 Z=' + z + ' 的 head_mount 倾角须符合 plan.binding.z 且绝对值小于 14°');
      }
    }
    const footLock = state.solveZ[z < 0 ? 'neg' : 'pos'].footLock;
    for (const side of ['left', 'right'] as const) {
      if (!rig.legs || (footLock !== 'both' && footLock !== side)) continue;
      const point = Float32Array.from(rig.legs[side].contact);
      const surfaces = visible.filter(({ id, bbox }) =>
        ['legs', 'leg_' + side].some(region => bindings[id]?.region === region) &&
        point[0] >= bbox[0] && point[0] <= bbox[2] && point[1] >= bbox[1] && point[1] <= bbox[3]);
      if (surfaces.some(part => {
        const a = rest(part, point), b = deform(part, point);
        return Math.hypot(b[0] - a[0], b[1] - a[1]) >= .5;
      })) throw Error('身体 Z=' + z + ' 的脚底锁地误差超出 0.5px：' + side);
    }
  }
}

export async function verifyBodyZDelivery(directory: string, planDirectory: string) {
  if (await optionalText(bodyZWriteMarker(directory)) !== undefined) throw Error('身体 Z 轴模型与记录尚未一起保存，请重新求解');
  const section = dirname(directory);
  const [text, state, plan, calibration, upstream] = await Promise.all([
    optionalText(join(directory, 'deformers.json')), readBodyZState(directory), readBodyPlan(planDirectory),
    readBodyRig(join(section, 'step02_body-y')), readFile(join(section, 'step04_body-x', 'deformers.json'), 'utf8'),
  ]);
  if (text === undefined || !state) throw Error('身体 Z 轴缺少 deformers.json 或 z.json，请先调用 solve_body_z');
  if (!plan) throw Error('缺少 Step03 的 plan.json');
  if (!calibration) throw Error('缺少 Step02 的 rig.json');
  if (JSON.stringify(validateBodyPlan(state.plan)) !== JSON.stringify(plan)) throw Error('z.json 的身体方案与 Step03 不一致');
  const doc = validateBodyNineAxis(JSON.parse(text));
  const rig = validateBodyRig({ ...calibration, assignments: state.assignments }, doc);
  if (JSON.stringify(resolveBodyHeadCoupling(doc)) !== JSON.stringify(resolveBodyHeadCoupling({ headCoupling: state.headCoupling }))) {
    throw Error('z.json 的 headCoupling 与模型不一致');
  }
  if (doc.secondaryCoupling?.bodyXToZ?.gain === undefined ||
      doc.secondaryCoupling.bodyXToZ.lagMs === undefined) throw Error('身体 Z 轴模型缺少完整的 secondaryCoupling');
  for (const side of axisEndpoints) if (state.diagnostics.z[side].factor <= 0) throw Error('身体 Z 轴限幅后没有有效行程：' + side);
  requireBodyAxes(doc, ['y', 'x', 'z']);
  checkPreservedBodyAxes(validateBodyNineAxis(JSON.parse(upstream)), doc, ['x', 'y']);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  checkZMotion(doc, rig, state, plan);
}

type WriteArgs = { revision?: string; assignments?: Record<string, BodyRigBinding>;
  headCoupling?: { z?: number; lagMs?: number }; solveZ?: BodyZInputs };

function requestedCoupling(input: WriteArgs['headCoupling']): BodyHeadCoupling | undefined {
  if (input === undefined) return;
  if (!isRecord(input) || !Object.keys(input).length || Object.keys(input).some(key => key !== 'z' && key !== 'lagMs')) {
    throw Error('headCoupling 须包含 z 或 lagMs');
  }
  return validateBodyHeadCoupling({
    ...(input.z === undefined ? {} : { gain: { z: input.z } }),
    ...(input.lagMs === undefined ? {} : { lagMs: input.lagMs }),
  });
}

export function createBodyZTool(directory: string, upstreamBodyY: string, upstreamBodyX: string, upstreamPlan: string,
  options: { taskRoot?: string; bindKra?: boolean } = {}): FunctionTool {
  const modelFile = join(directory, 'deformers.json'), stateFile = join(directory, 'z.json');
  const marker = bodyZWriteMarker(directory);
  const taskRoot = options.taskRoot ?? dirname(dirname(directory));
  const paths = [modelFile, stateFile, join(upstreamBodyX, 'deformers.json'), join(upstreamBodyX, 'x.json'),
    join(upstreamBodyY, 'rig.json'), join(upstreamBodyY, 'y.json'), join(upstreamPlan, 'plan.json'), marker];
  const load = () => Promise.all(paths.map(optionalText));
  let pending: Promise<unknown> = Promise.resolve();
  const run: FunctionTool['execute'] = async (args, signal) => {
    if (!isRecord(args) || Object.keys(args).some(key => !['revision', 'assignments', 'headCoupling', 'solveZ'].includes(key))) {
      throw Error('solve_body_z 参数须为对象，且仅接受 revision、assignments、headCoupling、solveZ');
    }
    const { revision: supplied, assignments, headCoupling, solveZ } = args as WriteArgs;
    const coupling = requestedCoupling(headCoupling);
    const before = await load();
    const [model, stateText, upstream, xText, rigText, yText, planText, interruptedWrite] = before;
    if (upstream === undefined || xText === undefined) throw Error('缺少 Step04 的身体模型或 x.json');
    if (rigText === undefined) throw Error('缺少 Step02 的 rig.json');
    if (planText === undefined) throw Error('缺少 Step03 的 plan.json');
    const plan = validateBodyPlan(JSON.parse(planText));
    const xState = parseBodyXState(xText);
    let saved = stateText === undefined ? undefined : parseState(stateText);
    if (JSON.stringify(validateBodyPlan(xState.plan)) !== JSON.stringify(plan) ||
        saved && JSON.stringify(validateBodyPlan(saved.plan)) !== JSON.stringify(plan)) {
      throw Error('身体方案已变化，请按顺序重新制作身体 X、Z 轴');
    }
    let doc = validateBodyNineAxis(JSON.parse(model ?? upstream));
    const originalRig = parseRigState(rigText);
    const yState = yText === undefined ? undefined : parseBodyYState(yText);
    const bodyYSolve = yState?.solveY ?? originalRig.solveY;
    const catalog = options.bindKra !== false && doc.source?.document ? await bodyKraCatalog(taskRoot, doc) : undefined;
    const revisionFor = (texts: (string | undefined)[]) =>
      createHash('sha256').update(JSON.stringify([catalog?.revision, ...texts])).digest('hex');
    let revision = revisionFor(before);
    const writes = assignments !== undefined || coupling !== undefined || solveZ !== undefined;
    if ((writes || supplied !== undefined) && supplied !== revision) throw Error('身体 Z 轴数据或 KRA 已变化，请读取最新 revision');
    if (assignments !== undefined && !isRecord(assignments)) throw Error('assignments 须为图层归属对象');
    if (solveZ !== undefined && (!isRecord(solveZ) || !Object.keys(solveZ).length)) throw Error('solveZ 须为非空参数对象');
    for (const side of axisEndpoints) {
      if (solveZ?.[side] !== undefined && (!isRecord(solveZ[side]) || !Object.keys(solveZ[side]).length)) {
        throw Error('solveZ.' + side + ' 须为非空参数对象');
      }
    }
    let rig = validateBodyRig({
      ...originalRig, assignments: { ...originalRig.assignments, ...yState?.assignments, ...xState.assignments, ...saved?.assignments, ...assignments },
    }, doc);
    const suggested = suggestBodyZ(rig, plan);
    const suggestedZ = Object.fromEntries(axisEndpoints.map((side, i) => [side, {
      ...suggested, footLock: bodyYSolve?.[i === 0 ? 'down' : 'up']?.footLock ?? suggested.footLock,
    }]));
    if (writes) {
      if (catalog) doc = await bindBodyKraDocument(taskRoot, doc);
      let poses = saved?.solveZ, diagnostics = saved?.diagnostics;
      if (!poses || !diagnostics || assignments !== undefined || solveZ !== undefined || interruptedWrite !== undefined || !model) {
        const { neg, pos, ...common } = solveZ ?? {};
        ({ doc, rig, poses, diagnostics } = solveBodyZ(doc, { ...rig, solveY: bodyYSolve }, plan, {
          neg: { ...poses?.neg, ...common, ...neg }, pos: { ...poses?.pos, ...common, ...pos },
        }, { attachments: catalog?.attachments, headCoupling: coupling }));
      } else if (coupling) {
        persistBodyHeadCoupling(doc, 'z', coupling);
        doc.secondaryCoupling = resolveBodySecondaryCoupling(doc);
      }
      saved = { version: 1, plan, assignments: rig.assignments ?? {}, headCoupling: resolveBodyHeadCoupling(doc), solveZ: poses, diagnostics };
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
      revision = revisionFor([modelText, metadata, upstream, xText, rigText, yText, planText, undefined]);
    }
    const bindings = bodyRigBindings(doc, rig, { attachments: catalog?.attachments });
    return textResult({ revision, plan, rig, headCoupling: resolveBodyHeadCoupling(doc), suggestedZ,
      solveZ: saved?.solveZ, diagnostics: saved?.diagnostics,
      parts: doc.parts.map(({ id, uuid, partId, bbox, role }) => ({ id, uuid, partId, bbox, role, assignment: bindings[id] })),
    });
  };
  return {
    ...toolDefinition('solve_body_z', fileURLToPath(new URL('./tools/', import.meta.url))),
    execute(...args) {
      const result = pending.then(() => run(...args));
      pending = result.catch(() => {});
      return result;
    },
  };
}
