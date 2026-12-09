import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyKraCatalog, bindBodyKraDocument } from './kra-materials.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { validateBodyNineAxis, type BodyNineAxis } from '../shared/body-nine-axis-model.js';
import {
  bodyRigBindings, guessBodyRig, validateBodyRig,
  type BodyRig, type BodyRigDiagnostics, type BodyYPoses,
} from './solver/index.js';

export type RigState = BodyRig & { version: 1; solveY?: BodyYPoses; diagnostics?: BodyRigDiagnostics; modelHash?: string };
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

export function parseRigState(text: string, doc?: BodyNineAxis): RigState {
  const input = JSON.parse(text);
  if (input?.version !== 1) throw Error('rig.json 须为 version 1');
  return { ...validateBodyRig(input, doc), version: 1, solveY: input.solveY, diagnostics: input.diagnostics, modelHash: input.modelHash };
}

export async function readBodyRig(directory: string): Promise<RigState | undefined> {
  const text = await optionalText(join(directory, 'rig.json'));
  if (text !== undefined) return parseRigState(text);
}

export async function readBodyDraft(directory: string, upstream: string): Promise<BodyNineAxis> {
  return validateBodyNineAxis(JSON.parse(await optionalText(join(directory, 'deformers.json')) ??
    await readFile(join(upstream, 'deformers.json'), 'utf8')));
}

export function createBodyRigTool(directory: string, upstream: string, options: { taskRoot?: string; bindKra?: boolean } = {}): FunctionTool {
  const compiledPath = join(directory, 'deformers.json'), rigPath = join(directory, 'rig.json');
  const task = options.taskRoot ?? dirname(dirname(directory));
  let pending: Promise<unknown> = Promise.resolve();
  const run: FunctionTool['execute'] = async (value, signal) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.some(key => !['revision', 'rig'].includes(key))) {
      throw Error('solve_body_rig 仅接受 revision 与 rig；身体 Y 轴求解请调用 solve_body_y');
    }
    const args = value as { revision?: string; rig?: BodyRig };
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
    const writes = args.rig !== undefined;
    if ((writes || args.revision !== undefined) && args.revision !== revision) throw Error('身体骨架或 KRA 已变化，请先读取最新 revision');
    const rig = args.rig !== undefined ? validateBodyRig(args.rig, doc) : saved ?? guessBodyRig(doc);
    const bindingOptions = catalog ? { attachments: catalog.attachments } : undefined;
    if (writes) {
      signal.throwIfAborted();
      if ((await load()).some((text, i) => text !== before[i]) ||
          catalog && (await bodyKraCatalog(task, doc)).revision !== catalog.revision) {
        throw Error('保存骨架期间身体九轴数据或 KRA 已变化，请重新读取');
      }
      const state = serialize({ ...rig, version: 1 });
      await mkdir(directory, { recursive: true });
      await replaceJSON(rigPath, state);
      revision = revisionFor([before[0], state, before[2]]);
    }
    const bindings = bodyRigBindings(doc, rig, bindingOptions);
    const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
    return textResult({
      revision, rig, suggested: !saved && args.rig === undefined, unassigned,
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
