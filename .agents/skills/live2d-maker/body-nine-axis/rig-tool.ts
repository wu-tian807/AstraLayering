import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyKraCatalog, bindBodyKraDocument } from './kra-materials.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { bodyCapabilities, bodyNodes, checkBodyWarpGeometry, validateBodyNineAxis, type BodyNineAxis } from '../shared/body-nine-axis-model.js';
import {
  BODY_Y_KEYS, MIN_BODY_JACOBIAN, bodyRigBindings, guessBodyRig, solveBodyY, suggestBodyY, validateBodyRig, validateBodyYPose,
  type BodyRig, type BodyRigDiagnostics, type BodyYPoses, type HeadProportionInput,
} from './solver/index.js';

type RigState = BodyRig & { version: 1; solveY?: BodyYPoses; diagnostics?: BodyRigDiagnostics; modelHash?: string };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const optionalText = (path: string): Promise<string | undefined> => readFile(path, 'utf8').catch(error => {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  return undefined;
});

async function replaceJSON(path: string, text: string) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, text, { flag: 'wx' });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

const serialize = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const serializeCompact = (value: unknown) => JSON.stringify(value) + '\n';

export function parseRigState(text: string, doc?: BodyNineAxis): RigState {
  const input = JSON.parse(text);
  if (input?.version !== 1) throw Error('rig.json 须为 version 1');
  return { ...validateBodyRig(input, doc), version: 1, solveY: input.solveY, diagnostics: input.diagnostics, modelHash: input.modelHash };
}

export async function readBodyRig(directory: string): Promise<RigState | undefined> {
  const text = await optionalText(join(directory, 'rig.json'));
  if (text !== undefined) return parseRigState(text);
}

export async function verifyBodyYDelivery(directory: string) {
  const [compiled, rigText] = await Promise.all(['deformers.json', 'rig.json']
    .map(file => readFile(join(directory, file), 'utf8')));
  const doc = validateBodyNineAxis(JSON.parse(compiled)), rig = parseRigState(rigText, doc);
  if (rig.modelHash !== hash(compiled)) throw Error('身体模型和 rig.json 尚未一起保存，请重新求解');
  const parameter = doc.parameters?.find(p => p.id === 'ParamBodyAngleY');
  if (!BODY_Y_KEYS.every(key => parameter?.keys?.includes(key) && bodyCapabilities(doc).y.keys.includes(key))) {
    throw Error('Body Y 须交付 -10 / -5 / 0 / +5 / +10');
  }
  for (const direction of ['down', 'up'] as const) {
    validateBodyYPose(rig.solveY?.[direction], rig.framing);
    const d = rig.diagnostics?.y[direction], y = direction === 'down' ? '-10' : '10';
    const changed = doc.parts.some(p => !p.role && !p.shadow && p.keyformsY?.[y]?.some((q, i) =>
      Math.hypot(q[0] - p.keyforms['0'][i][0], q[1] - p.keyforms['0'][i][1]) > .01));
    if (!d || !(d.factor > 0) || !(d.minJacobian >= MIN_BODY_JACOBIAN) || !(d.anchorErrorPx < .5) || !changed) {
      throw Error(`Body Y ${direction} 缺少有效形变，或超出脚底误差与网格安全阈值`);
    }
  }
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
}

export async function readBodyDraft(directory: string, upstream: string): Promise<BodyNineAxis> {
  return validateBodyNineAxis(JSON.parse(await optionalText(join(directory, 'deformers.json')) ??
    await readFile(join(upstream, 'deformers.json'), 'utf8')));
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

export function createBodyRigTool(directory: string, upstream: string, options: { taskRoot?: string; bindKra?: boolean } = {}): FunctionTool {
  const compiledPath = join(directory, 'deformers.json'), rigPath = join(directory, 'rig.json');
  const task = options.taskRoot ?? dirname(dirname(directory));
  let pending: Promise<unknown> = Promise.resolve();
  const run: FunctionTool['execute'] = async (value, signal) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
    const args = value as { revision?: string; rig?: BodyRig; solveY?: BodyYPoses };
    const paths = [compiledPath, rigPath, join(upstream, 'deformers.json')];
    const load = () => Promise.all(paths.map(optionalText));
    const before = await load();
    const source = before[0] ?? before[2];
    if (!source) throw Error('缺少 Step01 的 deformers.json');
    let doc = validateBodyNineAxis(JSON.parse(source));
    const saved = before[1] !== undefined ? parseRigState(before[1], doc) : undefined;
    const catalog = options.bindKra !== false && doc.source?.document ? await bodyKraCatalog(task, doc) : undefined;
    if (catalog) doc = await bindBodyKraDocument(task, doc);
    const revisionFor = (values: (string | undefined)[]) => hash(JSON.stringify([catalog?.revision, ...values]));
    let revision = revisionFor(before);
    const writes = args.rig !== undefined || args.solveY !== undefined;
    if ((writes || args.revision !== undefined) && args.revision !== revision) throw Error('身体九轴或 KRA 已变化，请先读取最新 revision');
    let rig = args.rig !== undefined ? validateBodyRig(args.rig, doc) : saved ?? guessBodyRig(doc);
    let diagnostics = saved?.diagnostics;
    let poses = saved?.solveY;
    let solveInputs: BodyYPoses | undefined = args.rig !== undefined ? poses : undefined;
    if (args.solveY !== undefined) {
      if (!args.solveY || typeof args.solveY !== 'object' || !args.solveY.down && !args.solveY.up) throw Error('solveY 需要 down 或 up');
      solveInputs = args.rig !== undefined ? { ...poses, ...args.solveY } : args.solveY;
      poses = { ...poses, ...args.solveY };
    }
    const bindingOptions = catalog ? { attachments: catalog.attachments } : undefined;
    if (writes) {
      let modelText: string | undefined;
      if (solveInputs) {
        const solved = solveBodyY(doc, rig, solveInputs, bindingOptions);
        doc = solved.doc;
        rig = solved.rig;
        poses = args.rig !== undefined ? solved.poses : { ...saved?.solveY, ...solved.poses };
        diagnostics = args.rig !== undefined ? solved.diagnostics : { y: { ...saved?.diagnostics?.y, ...solved.diagnostics.y } };
        modelText = serializeCompact(doc);
      }
      signal.throwIfAborted();
      if ((await load()).some((text, i) => text !== before[i]) ||
          catalog && (await bodyKraCatalog(task, doc)).revision !== catalog.revision) {
        throw Error('求解期间身体九轴数据或 KRA 已变化，请重新读取');
      }
      const state = serialize({ ...rig, version: 1, solveY: poses, diagnostics, ...(modelText ? { modelHash: hash(modelText) } : {}) });
      await mkdir(directory, { recursive: true });
      if (modelText !== undefined) await replaceJSON(compiledPath, modelText);
      await replaceJSON(rigPath, state);
      revision = revisionFor([modelText ?? before[0], state, before[2]]);
    }
    const headMetrics = await readHeadMetrics(task, doc);
    const suggestedSolveY = suggestBodyY(rig, headMetrics);
    const bindings = bodyRigBindings(doc, rig, bindingOptions);
    const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
    return textResult({
      revision, rig, suggested: !saved && args.rig === undefined, suggestedSolveY, solveY: poses, diagnostics, unassigned,
      parts: doc.parts.map(({ id, uuid, partId, bbox, role }) => ({ id, uuid, partId, bbox, role, assignment: bindings[id] })),
    });
  };
  return {
    ...toolDefinition('solve_body_rig', fileURLToPath(new URL('./tools/', import.meta.url))),
    execute(...args) {
      const result = pending.then(() => run(...args));
      pending = result.catch(() => {});
      return result;
    },
  };
}
