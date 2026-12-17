import { mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import lockfile from 'proper-lockfile';
import { reserveOutputs } from '../../workflow/executions.ts';
import { toolDefinition } from '../harness/tool-config.ts';
import { textResult, type FunctionTool, type ToolResult } from '../harness/function-tools.ts';
import { fromTaskPath, toTaskPath } from '../task-paths.ts';
import { loadRigMaterials, sha256, type RigMaterialOptions } from '../deformer/materials.ts';
import { loadStepSnapshot, saveStepSnapshot } from '../deformer/snapshot.js';
import { validateSnapshot } from '../deformer/mutate.js';
import type { StepPolicy, StepSnapshot } from '../deformer/types.js';

export interface RigToolContext extends RigMaterialOptions {
  taskRoot: string;
  stepDir: string;
  previewDir?: string;
  writableForms?: readonly string[];
  editableParameters?: readonly string[];
  writableAnimations?: readonly string[];
  writableExpressions?: readonly string[];
  latticeJacobianFloors?: ReadonlyMap<string, number>;
  upstream?: StepSnapshot;
  policy?: StepPolicy;
  assertEdit?: (snapshot: StepSnapshot) => void;
  reviewEdit?: (current: Awaited<ReturnType<typeof readRig>>, next: StepSnapshot) => Promise<void>;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => JSON.stringify(key) + ':' + canonical(entry)).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function stepPath(context: RigToolContext) {
  const path = fromTaskPath(context.taskRoot, context.stepDir);
  if (isAbsolute(toTaskPath(context.taskRoot, path))) throw Error('Step directory must be inside the task');
  return path;
}

function loadAuthoringSnapshot(context: RigToolContext, materials: Awaited<ReturnType<typeof loadRigMaterials>>) {
  return loadStepSnapshot(context.taskRoot, context.stepDir, materials.layers, {
    canvas: materials.canvas, allowEmpty: true, includeLocalForms: true,
  });
}

function revisionOf(materials: Awaited<ReturnType<typeof loadRigMaterials>>, snapshot: StepSnapshot) {
  return sha256(canonical({
    ...snapshot,
    forms: Object.fromEntries(snapshot.forms),
    animations: Object.fromEntries(snapshot.animations ?? []),
    expressionDocs: Object.fromEntries(snapshot.expressionDocs ?? []),
    kraPath: materials.kraPath, kraHash: materials.kraHash,
  }));
}

async function loadRig(context: RigToolContext) {
  const materials = await loadRigMaterials(context.taskRoot, stepPath(context), context);
  const snapshot = await loadAuthoringSnapshot(context, materials);
  return { ...materials, snapshot, revision: revisionOf(materials, snapshot) };
}

// Readers and writers of the authoring tools see a complete set of step
// documents. This also serializes edits from separate harness processes.
async function withRigLock<T>(context: RigToolContext, run: () => Promise<T>): Promise<T> {
  const root = resolve(context.taskRoot);
  let key = relative(root, stepPath(context));
  if (process.platform === 'darwin' || process.platform === 'win32') key = key.toLowerCase();
  const locks = join(root, '.cache', 'rig-authoring');
  await mkdir(locks, { recursive: true });
  const release = await lockfile.lock(join(await realpath(locks), sha256(key)), {
    realpath: false, retries: { retries: 120, factor: 1, minTimeout: 250 },
  });
  try { return await run(); }
  finally { await release(); }
}

export function readRig(context: RigToolContext) {
  return withRigLock(context, () => loadRig(context));
}

export function editRig<T extends object>(context: RigToolContext, revision: string, signal: AbortSignal,
  edit: (rig: Awaited<ReturnType<typeof readRig>>) => { snapshot: StepSnapshot; result: T } | Promise<{ snapshot: StepSnapshot; result: T }>) {
  if (typeof revision !== 'string' || !revision) throw Error('An inspected rig revision is required');
  return withRigLock(context, async () => {
    signal.throwIfAborted();
    const rig = await loadRig(context);
    if (revision !== rig.revision) throw Error('Stale rig revision; call inspect_rig and retry');
    const { snapshot, result } = await edit(rig);
    const checked = validateSnapshot(snapshot);
    context.assertEdit?.(checked);
    await context.reviewEdit?.(rig, checked);
    // Detect external artwork or snapshot saves before publishing.
    if ((await loadRig(context)).revision !== revision) throw Error('Stale rig revision; artwork or snapshot changed during the edit');
    signal.throwIfAborted();
    await saveStepSnapshot(context.taskRoot, context.stepDir, checked, { ...context, beforeWrite: reserveOutputs });
    const saved = await loadAuthoringSnapshot(context, rig);
    return { ...result, revision: revisionOf(rig, saved) };
  });
}

export function rigTool<T>(name: string, execute: (args: T, signal: AbortSignal) => Promise<unknown>,
  overrides?: string): FunctionTool {
  return rigResultTool<T>(name, async (args, signal) => textResult(await execute(args, signal)), overrides);
}

export function rigResultTool<T>(name: string, execute: (args: T, signal: AbortSignal) => Promise<ToolResult>,
  overrides?: string): FunctionTool {
  return {
    ...toolDefinition(name, overrides),
    async execute(value, signal) {
      signal.throwIfAborted();
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected a tool argument object');
      return execute(value as T, signal);
    },
  };
}

export function operations<T>(value: T[]): T[] {
  if (!Array.isArray(value) || !value.length) throw Error('At least one operation is required');
  return value;
}

export function layerPaths(snapshot: Pick<StepSnapshot, 'layers'>) {
  const paths = new Map<string, string>(), byId = new Map(snapshot.layers.map(layer => [layer.uuid, layer]));
  function path(id: string): string {
    if (paths.has(id)) return paths.get(id)!;
    const node = byId.get(id)!;
    const value = node.parentUuid && byId.has(node.parentUuid) ? path(node.parentUuid) + '/' + node.name : node.name;
    paths.set(id, value);
    return value;
  }
  snapshot.layers.forEach(layer => path(layer.uuid));
  return paths;
}

export function matchesPath(path: string, prefix: string) {
  const base = prefix.replace(/\/+$/, '');
  return path === base || path.startsWith(base + '/');
}
