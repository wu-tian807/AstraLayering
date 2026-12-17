import { lstat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { reserveOutputs } from '../../workflow/executions.ts';
import { loadStepSnapshot, saveStepSnapshot, stepExpressionFiles, stepFormFiles, stepMotionFiles, STEP_FILES } from './snapshot.js';
import type { StepSnapshot } from './types.js';

export const optionalTables = ['physics', 'vtube', 'motions', 'expressions'] as const;
type OptionalTable = typeof optionalTables[number];
type Declaration = {
  id: string;
  writes?: readonly OptionalTable[];
  /** Task-relative artwork used from this stage on. */
  artwork?: string;
  /** Require shadow bindings from this stage on. */
  shadows?: boolean;
};

export type SnapshotStage = {
  path: string;
  previous?: SnapshotStage;
  writes: readonly OptionalTable[];
  required: readonly OptionalTable[];
  artwork?: string;
  shadowPath?: string;
};

// Declare only the changes at each boundary. Neither a gap in step numbering
// nor a directory left over from an older route can change the predecessor.
export function defineSnapshotChain<const T extends readonly Declaration[]>(section: string, declarations: T, predecessor?: SnapshotStage) {
  type Id = T[number]['id'];
  const stages = new Map<string, SnapshotStage>();
  const required = new Set(predecessor?.required);
  let previous = predecessor;
  const rules: readonly Declaration[] = declarations;
  for (const { id, writes = [], artwork, shadows } of rules) {
    if ([section, id, ...(artwork ? [artwork] : [])].some(value => value.includes('\\') ||
        value.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':')))) {
      throw Error('Invalid snapshot path: ' + id);
    }
    const path = posix.join(section, id);
    if (stages.has(id)) throw Error('Duplicate snapshot stage: ' + path);
    for (const key of writes) required.add(key);
    previous = {
      path, previous, writes, required: [...required],
      shadowPath: shadows ? 'shadows.json' : previous?.shadowPath,
      artwork: artwork ?? previous?.artwork,
    };
    stages.set(id, previous);
  }
  return {
    ids: declarations.map(d => d.id as Id),
    stage(id: Id): SnapshotStage {
      const stage = stages.get(id);
      if (!stage) throw Error('Unknown snapshot stage: ' + id);
      return stage;
    },
  };
}

const present = (file: string) => lstat(file).then(stat => stat.isFile() && stat.size > 0, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

// Stage paths identify workflow dependencies. Files always refer to the current task model.
export function modelOutputs(stage: SnapshotStage) {
  return [STEP_FILES.deformers, STEP_FILES.parameters, ...stage.writes.map(key => STEP_FILES[key])];
}

export async function modelDeliveryOutputs(root: string, stage: SnapshotStage) {
  return [...new Set([...modelOutputs(stage), ...await stepFormFiles(root, '.')])];
}

export async function snapshotFiles(root: string, stage: SnapshotStage, strict = false) {
  const files = new Set<string>();
  for (let owner: SnapshotStage | undefined = stage; owner; owner = owner.previous) {
    for (const file of modelOutputs(owner)) files.add(file);
  }
  if (stage.artwork) files.add(stage.artwork);
  if (stage.shadowPath) files.add(stage.shadowPath);
  for (const key of optionalTables) {
    if (await present(join(root, STEP_FILES[key]))) files.add(STEP_FILES[key]);
  }
  if (await present(join(root, STEP_FILES.parameters))) {
    for (const file of await stepFormFiles(root, '.')) files.add(file);
  }
  if (await present(join(root, STEP_FILES.motions))) {
    for (const file of await stepMotionFiles(root, '.')) files.add(file);
  }
  if (await present(join(root, STEP_FILES.expressions))) {
    for (const file of await stepExpressionFiles(root, '.')) files.add(file);
  }
  if (strict) {
    for (const file of files) if (!await present(join(root, file))) throw Error('模型缺少交付文件，请先续跑对应步骤：' + file);
  }
  return [...files].map(file => join(root, file));
}

export async function openSnapshotStage(root: string, stage: SnapshotStage, catalog: Pick<StepSnapshot, 'canvas' | 'layers'>,
  validateParent?: (snapshot: StepSnapshot) => void,
  generate?: (current: StepSnapshot) => StepSnapshot) {
  const parent = stage.previous;
  if (!parent) throw Error(stage.path + ' 需要上游模型');
  await snapshotFiles(root, parent, true);
  const load = () => loadStepSnapshot(root, '.', catalog.layers, { canvas: catalog.canvas, includeLocalForms: true });
  const current = await load();
  validateParent?.(current);
  const base = generate ? generate(current) : current;
  const check = (next: StepSnapshot) => {
    for (const key of stage.required) {
      if (key === 'vtube' && stage.writes.includes(key)) continue;
      if (!next[key]) throw Error(stage.path + ' 缺少 ' + STEP_FILES[key]);
    }
  };
  async function publish(next: StepSnapshot) {
    check(next);
    await saveStepSnapshot(root, '.', next, {
      beforeWrite: reserveOutputs,
      writableAnimations: stage.writes.includes('motions') ? undefined : [],
      writableExpressions: stage.writes.includes('expressions') ? undefined : [],
      writeMotions: stage.writes.includes('motions'), writeExpressions: stage.writes.includes('expressions'),
    });
    const saved = await load();
    check(saved);
    return saved;
  }
  return { base, check, seed: publish, repairTables: publish };
}
