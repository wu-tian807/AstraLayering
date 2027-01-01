import { mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import lockfile from 'proper-lockfile';
import { reserveOutputs } from '../../workflow/executions.ts';
import { toolDefinition } from '../harness/tool-config.ts';
import { textResult, type FunctionTool, type ToolResult } from '../harness/function-tools.ts';
import { fromTaskPath, toTaskPath } from '../task-paths.ts';
import { loadRigMaterials, sha256, type RigMaterialOptions } from '../deformer/materials.ts';
import { gridEntries, POSE_AXES } from '../deformer/parameter-catalog.js';
import { loadAuthoringSnapshot, saveStepSnapshot } from '../deformer/snapshot.js';
import { validateModel } from '../deformer/model-validation.js';
import { resolveGroup } from '../deformer/mutate.js';
import type { ObjectSnapshot, StepSnapshot } from '../deformer/types.js';
import { layerSemanticSegments } from '../layer-names.ts';

export interface RigToolContext extends RigMaterialOptions {
  taskRoot: string;
  stepDir: string;
  previewDir?: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => JSON.stringify(key) + ':' + canonical(entry)).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function stepPath(context: Pick<RigToolContext, 'taskRoot' | 'stepDir'>) {
  const path = fromTaskPath(context.taskRoot, context.stepDir);
  if (isAbsolute(toTaskPath(context.taskRoot, path))) throw Error('Step directory must be inside the task');
  return path;
}

function loadCurrentRig(context: RigToolContext, materials: Awaited<ReturnType<typeof loadRigMaterials>>) {
  return loadAuthoringSnapshot(context.taskRoot, context.stepDir, materials.layers, {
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
  const snapshot = await loadCurrentRig(context, materials);
  return { ...materials, snapshot, revision: revisionOf(materials, snapshot) };
}

// Readers and writers of the authoring tools see a complete set of step
// documents. This also serializes edits from separate harness processes.
export async function withRigLock<T>(context: Pick<RigToolContext, 'taskRoot' | 'stepDir'>, run: () => Promise<T>): Promise<T> {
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
  edit: (rig: Awaited<ReturnType<typeof readRig>>) => { snapshot: ObjectSnapshot; result: T } | Promise<{ snapshot: ObjectSnapshot; result: T }>,
  { dryRun = false } = {}) {
  if (typeof revision !== 'string' || !revision) throw Error('An inspected rig revision is required');
  return withRigLock(context, async () => {
    signal.throwIfAborted();
    const rig = await loadRig(context);
    if (revision !== rig.revision) throw Error('Stale rig revision; call inspect_rig and retry');
    const { snapshot, result } = await edit(rig);
    // Detect external artwork or snapshot saves before publishing.
    if ((await loadRig(context)).revision !== revision) throw Error('Stale rig revision; artwork or snapshot changed during the edit');
    signal.throwIfAborted();
    if (dryRun) {
      validateModel(snapshot);
      return { ...result, revision, dryRun: true };
    }
    await saveStepSnapshot(context.taskRoot, context.stepDir, snapshot, { beforeWrite: reserveOutputs });
    const saved = await loadCurrentRig(context, rig);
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

// Reject misplaced fields even when a provider skips additionalProperties.
export function checkFields(value: object, fields: object, label: string) {
  for (const field of Object.keys(value)) {
    if (!Object.hasOwn(fields, field)) throw Error(label + ' 不接受字段 ' + field);
  }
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

const HEAD_ANGLE_PARAMS = new Set<string>([POSE_AXES.head.X.id, POSE_AXES.head.Y.id, POSE_AXES.head.Z.id]);

export function isNeckSegments(segments: readonly string[]): boolean {
  return segments.includes('neck') || segments.at(-1) === 'neck_base';
}

/** Named poses that actually contribute to these ordinary parameters. */
export function* authoredPoses(snapshot: ObjectSnapshot, ids: readonly string[]) {
  for (const [target, { grid }] of Object.entries(snapshot.parameters.objects)) {
    if (!grid?.axes.some(a => ids.includes(a.parameterId))) continue;
    const { poses } = resolveGroup(snapshot.forms, grid.source);
    for (const name of Object.values(grid.keyforms)) {
      const pose = poses[name];
      if (pose && Object.hasOwn(pose, target)) yield name;
    }
  }
}

export function headAngleDrivenTargets(snapshot: StepSnapshot, parameterIds: ReadonlySet<string> = HEAD_ANGLE_PARAMS) {
  const targets = new Set<string>();
  for (const [target, grid] of gridEntries(snapshot)) {
    if (grid.axes.some(a => parameterIds.has(a.parameterId))) targets.add(target);
  }
  const byId = new Map(snapshot.deformers.deformers.map(node => [node.id, node]));
  const rootOf = (deformerId: string | undefined) => {
    let node = deformerId ? byId.get(deformerId) : undefined;
    if (!node) return undefined;
    while (node.parent && byId.has(node.parent)) node = byId.get(node.parent)!;
    return node.id;
  };
  const paths = layerPaths(snapshot);
  const neckRoots = new Set<string>();
  const neckUuids = new Set<string>();
  for (const layer of snapshot.layers) {
    if (layer.nodeType !== 'paintlayer') continue;
    const segs = layerSemanticSegments(paths.get(layer.uuid)!, { characterOnly: true });
    if (!isNeckSegments(segs)) continue;
    neckUuids.add(layer.uuid);
    const root = rootOf(snapshot.deformers.parents?.[layer.uuid]);
    if (root) neckRoots.add(root);
  }
  const roots = new Set<string>();
  for (const targetId of targets) {
    const root = rootOf(targetId);
    if (root && !neckRoots.has(root)) roots.add(root);
  }
  const layerUuids = new Set<string>();
  for (const layer of snapshot.layers) {
    if (layer.nodeType !== 'paintlayer' || neckUuids.has(layer.uuid)) continue;
    const root = rootOf(snapshot.deformers.parents?.[layer.uuid]);
    if (targets.has(layer.uuid) || (root !== undefined && roots.has(root))) layerUuids.add(layer.uuid);
  }
  return { targets, roots, layerUuids, neckRoots, neckUuids, rootOf };
}
