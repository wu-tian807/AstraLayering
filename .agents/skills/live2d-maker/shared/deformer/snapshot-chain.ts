import { lstat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { loadStepSnapshot, readStepTable, saveStepSnapshot, stepExpressionFiles, stepMotionFiles, stepFormSource, STEP_FILES } from './snapshot.js';
import type { ParameterDocument, StepSnapshot } from './types.js';
import { validateParameters } from './validate.js';

export const optionalTables = ['physics', 'vtube', 'motions', 'expressions'] as const;
type OptionalTable = typeof optionalTables[number];
type Declaration = {
  id: string;
  /** Binding ID -> local group ID. Omitted groups remain owned by their original step. */
  forms?: Record<string, string>;
  /** Bindings for an optional pose in a shared group exist only when this parameter does. */
  whenParameter?: Record<string, string>;
  /** A local group of dynamically authored additive bindings. */
  blendForm?: string;
  /** Agent-authored bindings share this local form group. */
  formGroup?: string;
  writes?: readonly OptionalTable[];
  /** Task-relative artwork used from this stage on. */
  artwork?: string;
  /** Require shadow bindings from this stage on. */
  shadows?: boolean;
};

export type SnapshotStage = {
  path: string;
  previous?: SnapshotStage;
  blendForm?: string;
  /** Agent-authored bindings share this local form group. */
  formGroup?: string;
  sources: ReadonlyMap<string, string>;
  whenParameter?: ReadonlyMap<string, string>;
  writableForms: readonly string[];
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
  const sources = new Map(predecessor?.sources), required = new Set(predecessor?.required);
  const whenParameter = new Map(predecessor?.whenParameter);
  let previous = predecessor;
  const rules: readonly Declaration[] = declarations;
  for (const { id, forms = {}, whenParameter: ruleConditions, blendForm, formGroup, writes = [], artwork, shadows } of rules) {
    if ([section, id, ...(artwork ? [artwork] : [])].some(value => value.includes('\\') ||
        value.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':')))) {
      throw Error('Invalid snapshot path: ' + id);
    }
    const path = posix.join(section, id);
    if (stages.has(id)) throw Error('Duplicate snapshot stage: ' + path);
    for (const [binding, group] of Object.entries(forms)) {
      if (sources.has(binding)) throw Error('Binding already owned: ' + binding);
      if (group.includes('/')) throw Error('Expected a local form ID: ' + group);
      sources.set(binding, stepFormSource('.', group));
    }
    for (const [binding, parameter] of Object.entries(ruleConditions ?? {})) {
      if (!Object.hasOwn(forms, binding)) throw Error('Unknown conditional binding: ' + binding);
      whenParameter.set(binding, parameter);
    }
    for (const key of writes) required.add(key);
    const groups = new Set(Object.values(forms));
    if (formGroup) {
      if (!/^[A-Za-z0-9_-]+$/.test(formGroup) || groups.has(formGroup)) throw Error('Invalid form group: ' + formGroup);
      for (let parent = previous; parent; parent = parent.previous) {
        if (parent.formGroup === formGroup || parent.blendForm === formGroup) {
          throw Error('Duplicate form group: ' + formGroup);
        }
      }
      groups.add(formGroup);
    }
    if (blendForm) {
      if (!/^[A-Za-z0-9_-]+$/.test(blendForm) || groups.has(blendForm)) throw Error('Invalid blend form: ' + blendForm);
      for (let parent = previous; parent; parent = parent.previous) {
        if (parent.blendForm === blendForm || parent.formGroup === blendForm) {
          throw Error('Duplicate blend form: ' + blendForm);
        }
      }
      groups.add(blendForm);
    }
    for (let parent = previous; parent; parent = parent.previous) {
      for (const group of groups) if (parent.writableForms.includes(group)) throw Error('Duplicate form group: ' + group);
    }
    previous = { path, previous, formGroup, blendForm, sources: new Map(sources),
      whenParameter: new Map(whenParameter), writableForms: [...groups],
      writes, required: [...required], shadowPath: shadows ? 'shadows.json' : previous?.shadowPath,
      artwork: artwork ?? previous?.artwork };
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

function checkSources(stage: SnapshotStage, parameters: ParameterDocument) {
  for (const [id, file] of stage.sources) {
    const binding = parameters.bindings.find(b => b.id === id);
    const parameter = stage.whenParameter?.get(id);
    if (parameter && !parameters.parameters.some(p => p.id === parameter)) {
      if (binding) throw Error(stage.path + ' 缺少 ' + parameter + '，不能使用 ' + id);
      continue;
    }
    if (!binding || stepFormSource('.', binding.source) !== file) {
      throw Error(`${stage.path} 的 ${id} 应引用 ${file}，请核对模型或续跑该步骤。`);
    }
  }
}

const present = (file: string) => lstat(file).then(stat => stat.isFile() && stat.size > 0, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

// Stage paths identify workflow dependencies. Files always refer to the current task model.
export function modelOutputs(stage: SnapshotStage) {
  return [STEP_FILES.deformers, STEP_FILES.parameters, ...stage.writableForms.map(id => stepFormSource('.', id)),
    ...stage.writes.map(key => STEP_FILES[key])];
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
  if (await present(join(root, STEP_FILES.motions))) {
    for (const file of await stepMotionFiles(root, '.')) files.add(file);
  }
  if (await present(join(root, STEP_FILES.expressions))) {
    for (const file of await stepExpressionFiles(root, '.')) files.add(file);
  }
  if (strict) {
    for (const file of files) if (!await present(join(root, file))) throw Error('模型缺少交付文件，请先续跑对应步骤：' + file);
    checkSources(stage, validateParameters(await readStepTable(root, '.', 'parameters')));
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
  const initialized = stage.writableForms.some(id => current.forms.has(id));
  if (!initialized) validateParent?.(current);
  const base = generate && !initialized ? generate(current) : current;
  const check = (next: StepSnapshot) => {
    checkSources(stage, next.parameters);
    for (const key of stage.required) {
      if (key === 'vtube' && stage.writes.includes(key)) continue;
      if (!next[key]) throw Error(stage.path + ' 缺少 ' + STEP_FILES[key]);
    }
  };
  async function publish(next: StepSnapshot, writableForms: readonly string[]) {
    check(next);
    await saveStepSnapshot(root, '.', next, { writableForms,
      writableAnimations: stage.writes.includes('motions') ? undefined : [],
      writableExpressions: stage.writes.includes('expressions') ? undefined : [],
      writeMotions: stage.writes.includes('motions'), writeExpressions: stage.writes.includes('expressions') });
    const saved = await load();
    check(saved);
    return saved;
  }
  return { base, check, initialized, seed: (next: StepSnapshot) => publish(next, stage.writableForms),
    repairTables: (next: StepSnapshot) => publish(next, []) };
}
