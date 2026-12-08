import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyNodes, checkBodyWarpGeometry, createBodyPointDeformer, lattice,
  resolveBodyHeadCoupling, validateBodyHeadCoupling, validateBodyNineAxis, type BodyHeadCoupling, type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import { BODY_X_KEYS, bodyRigBindings, persistBodyHeadCoupling, solveBodyX, suggestBodyX, validateBodyRig, validateBodyXPose,
  type BodyRig, type BodyRigBinding, type BodyXDiagnostics, type BodyXInputs, type BodyXPoses, type BodyXPose,
} from './solver/index.js';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { bindBodyKraDocument, bodyKraCatalog } from './kra-materials.ts';
import { bodyXWriteMarker, withBodyModelWrite } from './model-write.ts';
import { readBodyPlan, validateBodyPlan } from './plan-tool.ts';
import { parseRigState, readBodyRig } from './rig-tool.ts';
import { parseBodyYState } from './y-tool.ts';

import { axisEndpoints as endpoints, isRecord as object, optionalText, validAxisDiagnostic,
  requireBodyAxes, checkPreservedBodyAxes, saveBodyAxisFiles } from './axis-delivery.ts';

// Earlier X bakes did not have these controls. Keep their saved pose neutral
// on the added channels until the operator requests another solve.
const legacyXControls = { verticalPerspective: 0, armSwingDeg: 0, skirtSweep: 0 };
type BodyPlan = ReturnType<typeof validateBodyPlan>;

type BodyXState = {
  version: 1;
  plan: BodyPlan;
  assignments: Record<string, BodyRigBinding>;
  headCoupling: ReturnType<typeof resolveBodyHeadCoupling>;
  solveX: BodyXPoses;
  diagnostics: BodyXDiagnostics;
};

export function parseBodyXState(text: string): BodyXState {
  const state = JSON.parse(text) as BodyXState;
  if (state?.version !== 1 || !object(state.assignments) || !object(state.solveX) || !object(state.diagnostics?.x)) {
    throw Error('x.json 缺少 version 1、assignments、solveX 或 diagnostics.x');
  }
  validateBodyPlan(state.plan);
  validateBodyHeadCoupling(state.headCoupling);
  for (const side of endpoints) {
    const pose = state.solveX[side];
    const normalized = validateBodyXPose(pose, 'full-body', legacyXControls);
    if (!Object.keys(normalized).every(key => Object.hasOwn(pose, key) || Object.hasOwn(legacyXControls, key))) {
      throw Error('x.json 缺少完整的 solveX.' + side);
    }
    state.solveX[side] = normalized;
    const d = state.diagnostics.x[side];
    if (!validAxisDiagnostic(d)) {
      throw Error('x.json 的身体 X 轴诊断无效：' + side);
    }
  }
  return state;
}

export async function readBodyXState(directory: string) {
  const text = await optionalText(join(directory, 'x.json'));
  return text === undefined ? undefined : parseBodyXState(text);
}

function checkXMotion(doc: BodyNineAxis, rig: BodyRig, plan: BodyPlan, state: BodyXState) {
  const bindings = bodyRigBindings(doc, rig);
  const visible = doc.parts.filter(part => !part.role && !part.shadow && part.material !== 'transparent');
  const upper = visible.filter(part => bindings[part.id]?.region === 'upper_body');
  const front = upper.filter(part => {
    const depth = bindings[part.id]?.depth;
    return depth === 'front' || (typeof depth === 'number' && depth > 0);
  });
  const torso = front.length ? front : upper;
  if (!torso.length) throw Error('缺少可验证转体方向的上身部件，请设置 assignments');
  const neutral = createBodyPointDeformer(doc);
  const samples = visible.map(part => {
    const points = lattice(part);
    return { part, points, rest: neutral(part, points) };
  });
  const torsoCenters = torso.map(part => {
    const [left, top, right, bottom] = part.bbox;
    const points = Float32Array.of((left + right) / 2, (top + bottom) / 2);
    return { part, points, rest: neutral(part, points)[0] };
  });
  const polarity = plan.binding.x === 'forward' ? 1 : -1;
  for (const x of BODY_X_KEYS.filter(key => key !== 0)) {
    const deform = createBodyPointDeformer(doc, x);
    if (!samples.some(({ part, points, rest }) => deform(part, points).some((value, i) => Math.abs(value - rest[i]) > .01))) {
      throw Error('身体 X=' + x + ' 缺少有效形变');
    }
    const direction = x < 0 ? 'neg' : 'pos';
    if (Math.abs(x) === 10) {
      const mean = torsoCenters.reduce((sum, { part, points, rest }) => sum + deform(part, points)[0] - rest, 0) / torsoCenters.length;
      if (mean * Math.sign(x) * polarity <= .01) throw Error('身体 X=' + x + ' 的上身转体方向不符合 plan.binding.x');
    }
    const footLock = state.solveX[direction].footLock;
    for (const side of ['left', 'right'] as const) {
      if (!rig.legs || (footLock !== 'both' && footLock !== side)) continue;
      const point = Float32Array.from(rig.legs[side].contact);
      const surfaces = visible.filter(({id, bbox}) => ['legs', 'leg_' + side].some(region => bindings[id]?.region === region) &&
        point[0] >= bbox[0] && point[0] <= bbox[2] && point[1] >= bbox[1] && point[1] <= bbox[3]);
      // KRA alpha-inherit bindings may participate in solving without an
      // explicit assignment; the solver diagnostics retain those checks.
      if (surfaces.some(part => {
        const a = neutral(part, point), b = deform(part, point);
        return Math.hypot(b[0] - a[0], b[1] - a[1]) >= .5;
      })) throw Error('身体 X=' + x + ' 的脚底锁地误差超出 0.5px：' + side);
    }
  }
}

async function requiredPlan(directory: string) {
  const plan = await readBodyPlan(directory);
  if (!plan) throw Error('缺少 Step03 的 plan.json');
  return plan;
}

export async function verifyBodyXDelivery(directory: string, planDirectory: string) {
  if (await optionalText(bodyXWriteMarker(directory)) !== undefined) throw Error('身体 X 轴模型与记录尚未一起保存，请重新求解');
  const bodyY = join(dirname(directory), 'step02_body-y');
  const [text, state, plan, calibration, original] = await Promise.all([
    optionalText(join(directory, 'deformers.json')), readBodyXState(directory), requiredPlan(planDirectory),
    readBodyRig(bodyY), readFile(join(bodyY, 'deformers.json'), 'utf8'),
  ]);
  if (text === undefined || !state) throw Error('身体 X 轴缺少 deformers.json 或 x.json，请先调用 solve_body_x');
  if (!calibration) throw Error('缺少 Step02 的 rig.json');
  if (JSON.stringify(validateBodyPlan(state.plan)) !== JSON.stringify(plan)) throw Error('x.json 的身体方案与 Step03 不一致');
  const doc = validateBodyNineAxis(JSON.parse(text));
  const rig = validateBodyRig({ ...calibration, assignments: state.assignments }, doc);
  if (JSON.stringify(resolveBodyHeadCoupling(doc)) !== JSON.stringify(resolveBodyHeadCoupling({ headCoupling: state.headCoupling }))) {
    throw Error('x.json 的 headCoupling 与模型不一致');
  }
  for (const side of endpoints) if (state.diagnostics.x[side].factor <= 0) throw Error('身体 X 轴限幅后没有有效行程：' + side);
  requireBodyAxes(doc, ['y', 'x']);
  checkPreservedBodyAxes(validateBodyNineAxis(JSON.parse(original)), doc, ['y']);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  checkXMotion(doc, rig, plan, state);
}

type WriteArgs = { revision?: string; assignments?: Record<string, BodyRigBinding>;
  headCoupling?: { x?: number; lagMs?: number }; solveX?: BodyXInputs };

function requestedCoupling(input: WriteArgs['headCoupling']): BodyHeadCoupling | undefined {
  if (input === undefined) return;
  if (!object(input) || !Object.keys(input).length || Object.keys(input).some(key => key !== 'x' && key !== 'lagMs')) {
    throw Error('headCoupling 须包含 x 或 lagMs');
  }
  return validateBodyHeadCoupling({
    ...(input.x === undefined ? {} : { gain: { x: input.x } }),
    ...(input.lagMs === undefined ? {} : { lagMs: input.lagMs }),
  });
}

export function createBodyXTool(directory: string, upstreamBodyY: string, upstreamPlan: string,
  options: { taskRoot?: string; bindKra?: boolean } = {}): FunctionTool {
  const modelFile = join(directory, 'deformers.json'), stateFile = join(directory, 'x.json');
  const marker = bodyXWriteMarker(directory);
  const taskRoot = options.taskRoot ?? dirname(dirname(directory));
  const paths = [modelFile, stateFile, join(upstreamBodyY, 'deformers.json'), join(upstreamBodyY, 'rig.json'),
    join(upstreamBodyY, 'y.json'), join(upstreamPlan, 'plan.json'), marker];
  const load = () => Promise.all(paths.map(optionalText));
  let pending: Promise<unknown> = Promise.resolve();
  const run: FunctionTool['execute'] = async (args, signal) => {
    if (!object(args) || Object.keys(args).some(key => !['revision', 'assignments', 'headCoupling', 'solveX'].includes(key))) {
      throw Error('solve_body_x 参数须为对象，且仅接受 revision、assignments、headCoupling、solveX');
    }
    const { revision: supplied, assignments, headCoupling, solveX } = args as WriteArgs;
    const coupling = requestedCoupling(headCoupling);
    const before = await load();
    const [model, stateText, upstream, rigText, yText, planText, interruptedWrite] = before;
    if (upstream === undefined || rigText === undefined) throw Error('缺少 Step02 的身体模型或 rig.json');
    if (planText === undefined) throw Error('缺少 Step03 的 plan.json');
    const plan = validateBodyPlan(JSON.parse(planText));
    let saved = stateText === undefined ? undefined : parseBodyXState(stateText);
    if (saved && JSON.stringify(validateBodyPlan(saved.plan)) !== JSON.stringify(plan)) {
      throw Error('身体方案已变化，请从 Step03 之后重新制作身体 X 轴');
    }
    let doc = validateBodyNineAxis(JSON.parse(model ?? upstream));
    const originalRig = parseRigState(rigText);
    const yState = yText === undefined ? undefined : parseBodyYState(yText);
    const bodyYSolve = yState?.solveY ?? originalRig.solveY;
    const catalog = options.bindKra !== false && doc.source?.document ? await bodyKraCatalog(taskRoot, doc) : undefined;
    const revisionFor = (texts: (string | undefined)[]) => createHash('sha256').update(JSON.stringify([catalog?.revision, ...texts])).digest('hex');
    let revision = revisionFor(before);
    const writes = assignments !== undefined || coupling !== undefined || solveX !== undefined;
    if ((writes || supplied !== undefined) && supplied !== revision) throw Error('身体 X 轴数据或 KRA 已变化，请读取最新 revision');
    if (assignments !== undefined && !object(assignments)) throw Error('assignments 须为图层归属对象');
    if (solveX !== undefined && (!object(solveX) || !Object.keys(solveX).length)) throw Error('solveX 须为非空参数对象');
    for (const side of endpoints) {
      if (solveX?.[side] !== undefined && (!object(solveX[side]) || !Object.keys(solveX[side]).length)) {
        throw Error('solveX.' + side + ' 须为非空参数对象');
      }
    }
    let rig = validateBodyRig({ ...originalRig, assignments: { ...originalRig.assignments, ...yState?.assignments, ...saved?.assignments, ...assignments } }, doc);
    const suggested = suggestBodyX(rig, plan);
    const suggestedX = Object.fromEntries(endpoints.map((side, i) => [side, {
      ...suggested, footLock: bodyYSolve?.[i === 0 ? 'down' : 'up']?.footLock ?? suggested.footLock,
    }]));
    if (writes) {
      if (catalog) doc = await bindBodyKraDocument(taskRoot, doc);
      let poses = saved?.solveX, diagnostics = saved?.diagnostics;
      if (!poses || !diagnostics || assignments !== undefined || solveX !== undefined || interruptedWrite !== undefined || !model) {
        const { neg, pos, ...common } = solveX ?? {};
        const input = {
          neg: { ...poses?.neg, ...common, ...neg },
          pos: { ...poses?.pos, ...common, ...pos },
        };
        ({ doc, rig, poses, diagnostics } = solveBodyX(doc, { ...rig, solveY: bodyYSolve }, plan, input, { attachments: catalog?.attachments, headCoupling: coupling }));
      } else if (coupling) {
        persistBodyHeadCoupling(doc, 'x', coupling);
      }
      saved = { version: 1, plan, assignments: rig.assignments ?? {}, headCoupling: resolveBodyHeadCoupling(doc), solveX: poses, diagnostics };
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
      revision = revisionFor([modelText, metadata, upstream, rigText, yText, planText, undefined]);
    }
    const bindings = bodyRigBindings(doc, rig, { attachments: catalog?.attachments });
    return textResult({ revision, plan, rig, headCoupling: resolveBodyHeadCoupling(doc), suggestedX,
      solveX: saved?.solveX, diagnostics: saved?.diagnostics,
      parts: doc.parts.map(({ id, uuid, partId, bbox, role }) => ({ id, uuid, partId, bbox, role, assignment: bindings[id] })),
    });
  };
  return {
    ...toolDefinition('solve_body_x', fileURLToPath(new URL('./tools/', import.meta.url))),
    execute(...args) {
      const result = pending.then(() => run(...args));
      pending = result.catch(() => {});
      return result;
    },
  };
}
