import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bodyKraCatalog, bindBodyKraDocument } from './kra-materials.ts';
import { toolDefinition } from '../shared/codex/tool-config.ts';
import { textResult, type FunctionTool } from '../shared/codex/function-tools.ts';
import { bodyCapabilities, bodyNodes, checkBodyWarpGeometry, validateBodyNineAxis, type BodyNineAxis } from '../shared/body-nine-axis-model.js';
import {
  BODY_Y_KEYS, MIN_BODY_JACOBIAN, bodyRigBindings, guessBodyRig, solveBodyY, validateBodyRig, validateBodyYPose,
  type BodyRig, type BodyRigDiagnostics, type BodyYPoses,
} from '../shared/body-nine-axis-rig.js';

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

function parseRigState(text: string, doc?: BodyNineAxis): RigState {
  const input = JSON.parse(text);
  if (input?.version !== 1) throw Error('rig.json 须为 version 1');
  return { ...validateBodyRig(input, doc), version: 1, solveY: input.solveY, diagnostics: input.diagnostics, modelHash: input.modelHash };
}

export async function readBodyRig(directory: string): Promise<RigState | undefined> {
  const text = await optionalText(join(directory, 'rig.json'));
  if (text !== undefined) return parseRigState(text);
}

export async function verifyBodyYDelivery(directory: string) {
  const [author, compiled, rigText] = await Promise.all(['body.json', 'deformers.json', 'rig.json']
    .map(file => readFile(join(directory, file), 'utf8')));
  const doc = validateBodyNineAxis(JSON.parse(compiled)), rig = parseRigState(rigText, doc);
  if (author !== compiled || rig.modelHash !== hash(compiled)) throw Error('身体模型和 rig.json 尚未一起保存，请重新求解');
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

export function createBodyRigTool(directory: string, upstream: string, options: { taskRoot?: string; bindKra?: boolean } = {}): FunctionTool {
  const authorPath = join(directory, 'body.json'), compiledPath = join(directory, 'deformers.json'), rigPath = join(directory, 'rig.json');
  const task = options.taskRoot ?? dirname(dirname(directory));
  let pending: Promise<unknown> = Promise.resolve();
  const run: FunctionTool['execute'] = async (value, signal) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
    const args = value as { revision?: string; rig?: BodyRig; solveY?: BodyYPoses };
    const paths = [authorPath, compiledPath, rigPath, join(upstream, 'deformers.json')];
    const load = () => Promise.all(paths.map(optionalText));
    const before = await load();
    const source = before[0] ?? before[1] ?? before[3];
    if (!source) throw Error('缺少 Step01 的 deformers.json');
    let doc = validateBodyNineAxis(JSON.parse(source));
    const saved = before[2] !== undefined ? parseRigState(before[2], doc) : undefined;
    const catalog = options.bindKra !== false && doc.source?.document ? await bodyKraCatalog(task, doc) : undefined;
    if (catalog) doc = await bindBodyKraDocument(task, doc);
    const revisionFor = (values: (string | undefined)[]) => hash(JSON.stringify([catalog?.revision, ...values]));
    let revision = revisionFor(before);
    const writes = args.rig !== undefined || args.solveY !== undefined;
    if ((writes || args.revision !== undefined) && args.revision !== revision) throw Error('身体九轴或 KRA 已变化，请先读取最新 revision');
    let rig = args.rig !== undefined ? validateBodyRig(args.rig, doc) : saved ?? guessBodyRig(doc);
    let diagnostics = saved?.diagnostics;
    let poses = saved?.solveY;
    if (args.solveY !== undefined) {
      if (!args.solveY || typeof args.solveY !== 'object' || !args.solveY.down && !args.solveY.up) throw Error('solveY 需要 down 或 up');
      poses = { ...poses, ...args.solveY };
    }
    const bindingOptions = catalog ? { attachments: catalog.attachments } : undefined;
    if (writes) {
      let modelText: string | undefined;
      if (poses) {
        const solved = solveBodyY(doc, rig, poses, bindingOptions);
        ({ doc, rig, diagnostics, poses } = solved);
        modelText = serialize(doc);
      }
      signal.throwIfAborted();
      if ((await load()).some((text, i) => text !== before[i]) ||
          catalog && (await bodyKraCatalog(task, doc)).revision !== catalog.revision) {
        throw Error('求解期间身体九轴数据或 KRA 已变化，请重新读取');
      }
      const state = serialize({ ...rig, version: 1, solveY: poses, diagnostics, ...(modelText ? { modelHash: hash(modelText) } : {}) });
      await mkdir(directory, { recursive: true });
      if (modelText !== undefined) {
        await replaceJSON(authorPath, modelText);
        await replaceJSON(compiledPath, modelText);
      }
      await replaceJSON(rigPath, state);
      revision = revisionFor([modelText ?? before[0], modelText ?? before[1], state, before[3]]);
    }
    const bindings = bodyRigBindings(doc, rig, bindingOptions);
    const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
    return textResult({
      revision, rig, suggested: !saved && args.rig === undefined, solveY: poses, diagnostics, unassigned,
      parts: doc.parts.map(({ id, uuid, partId, bbox, role }) => ({ id, uuid, partId, bbox, role, assignment: bindings[id] })),
    });
  };
  return {
    ...toolDefinition('solve_body_rig'),
    execute(...args) {
      const result = pending.then(() => run(...args));
      pending = result.catch(() => {});
      return result;
    },
  };
}
