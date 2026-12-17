import { lstat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { writeAtomic } from '../write-atomic.ts';
import { readStep } from '../step-chain.ts';
import { assertStepPolicy, equalExpressions, equalJson, equalMotions, validateSnapshot } from './mutate.js';
import { inheritStepSnapshot, loadStepSnapshot, readStepAnimation, readStepExpression, readStepForm, readStepTable, saveStepSnapshot, stepAnimationSource, stepExpressionFiles, stepExpressionSource, stepMotionFiles, stepFormSource, STEP_FILES } from './snapshot.js';
import type { ParameterDocument, StepSnapshot } from './types.js';
import { validateExpression3Document, validateExpressionDocument, validateMotionDocument, validateMotion3Document, validateParameters } from './validate.js';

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
  /** File name of a new working copy. Omit to keep the last artwork. */
  artwork?: string;
  /** Start a local copy of the shadow bindings together with the artwork. */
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
      sources.set(binding, stepFormSource(path, group));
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
    previous = { path, previous, formGroup, blendForm, sources: new Map(sources),
      whenParameter: new Map(whenParameter), writableForms: [...groups],
      writes, required: [...required], shadowPath: shadows ? posix.join(path, 'shadows.json') : previous?.shadowPath,
      artwork: artwork ? posix.join(path, artwork) : previous?.artwork };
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

function inheritedBlends(stage: SnapshotStage) {
  const files = new Set<string>();
  for (let parent = stage.previous; parent; parent = parent.previous) {
    if (parent.blendForm) files.add(stepFormSource(parent.path, parent.blendForm));
  }
  return files;
}

function checkSources(stage: SnapshotStage, parameters: ParameterDocument) {
  const inherited = inheritedBlends(stage);
  for (const [id, file] of stage.sources) {
    const binding = parameters.bindings.find(b => b.id === id);
    const parameter = stage.whenParameter?.get(id);
    if (parameter && !parameters.parameters.some(p => p.id === parameter)) {
      if (binding) throw Error(stage.path + ' 缺少 ' + parameter + '，不能使用 ' + id);
      continue;
    }
    if (!binding || stepFormSource(stage.path, binding.source) !== file) {
      throw Error(`${stage.path} 的 ${id} 应引用 ${file}，请核对模型或续跑该步骤。`);
    }
  }
  const groups = new Set<string>();
  if (stage.formGroup) groups.add(stage.formGroup);
  for (let parent = stage.previous; parent; parent = parent.previous) {
    if (parent.formGroup) groups.add(stepFormSource(parent.path, parent.formGroup));
  }
  for (const { id, source, mode } of parameters.bindings) {
    if (groups.has(source)) continue;
    if (mode === 'blend' && (stage.blendForm === source || inherited.has(source))) continue;
    if (!stage.sources.has(id)) throw Error(stage.path + ' 未声明关键形归属：' + id);
  }
}

const present = (file: string) => lstat(file).then(stat => stat.isFile() && stat.size > 0, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

// Called only under the task lock during a real resume. A read-only stage can
// recover a missing index without opening its artwork or rewriting local edits.
export async function recoverMotionTable(root: string, stage: SnapshotStage) {
  const parent = stage.previous;
  if (!parent || stage.writes.includes('motions') ||
      !await present(join(root, parent.path, STEP_FILES.motions)) ||
      !await present(join(root, stage.path, STEP_FILES.deformers)) ||
      !await present(join(root, stage.path, STEP_FILES.parameters)) ||
      (await readStep(join(root, parent.path))).status !== 'completed' ||
      await readStepTable(root, stage.path, 'motions') !== undefined) return;
  const parameters = validateParameters(await readStepTable(root, stage.path, 'parameters'));
  const table = validateMotionDocument(await readStepTable(root, parent.path, 'motions'));
  for (const ref of table.motions) {
    ref.source = stepAnimationSource(parent.path, ref.source);
    validateMotion3Document(await readStepAnimation(root, stage.path, ref.source), parameters);
  }
  await writeAtomic(join(root, stage.path, STEP_FILES.motions), JSON.stringify(table, null, 2) + '\n', { createParent: false });
}

export async function recoverExpressionTable(root: string, stage: SnapshotStage) {
  const parent = stage.previous;
  if (!parent || stage.writes.includes('expressions') ||
      !await present(join(root, parent.path, STEP_FILES.expressions)) ||
      !await present(join(root, stage.path, STEP_FILES.deformers)) ||
      !await present(join(root, stage.path, STEP_FILES.parameters)) ||
      (await readStep(join(root, parent.path))).status !== 'completed' ||
      await readStepTable(root, stage.path, 'expressions') !== undefined) return;
  const parameters = validateParameters(await readStepTable(root, stage.path, 'parameters'));
  const table = validateExpressionDocument(await readStepTable(root, parent.path, 'expressions'));
  for (const ref of table.expressions) {
    ref.source = stepExpressionSource(parent.path, ref.source);
    validateExpression3Document(await readStepExpression(root, stage.path, ref.source), parameters);
  }
  await writeAtomic(join(root, stage.path, STEP_FILES.expressions), JSON.stringify(table, null, 2) + '\n', { createParent: false });
}

// List requirements even for an interrupted publication. Inherited tables
// present in older runs also travel forward, irrespective of their first writer.
export async function snapshotFiles(root: string, stage: SnapshotStage, strict = false) {
  const dir = join(root, stage.path), params = join(dir, STEP_FILES.parameters);
  const files = new Set([join(dir, STEP_FILES.deformers), params]);
  for (const source of stage.sources.values()) files.add(join(root, source));
  for (let owner: SnapshotStage | undefined = stage; owner; owner = owner.previous) {
    if (owner.formGroup) files.add(join(root, stepFormSource(owner.path, owner.formGroup)));
  }
  if (stage.blendForm) files.add(join(root, stepFormSource(stage.path, stage.blendForm)));
  const inherited = inheritedBlends(stage);
  if (inherited.size && await present(params)) {
    const parameters = validateParameters(await readStepTable(root, stage.path, 'parameters'));
    for (const { source } of parameters.bindings) if (inherited.has(source)) files.add(join(root, source));
  }
  if (stage.artwork) files.add(join(root, stage.artwork));
  if (stage.shadowPath) files.add(join(root, stage.shadowPath));
  for (const key of optionalTables) {
    for (let cursor: SnapshotStage | undefined = stage; cursor; cursor = cursor.previous) {
      if (cursor.required.includes(key) || await present(join(root, cursor.path, STEP_FILES[key]))) {
        files.add(join(dir, STEP_FILES[key]));
        break;
      }
    }
  }
  if (await present(join(dir, STEP_FILES.motions))) {
    for (const file of await stepMotionFiles(root, stage.path)) files.add(join(root, file));
  }
  if (await present(join(dir, STEP_FILES.expressions))) {
    for (const file of await stepExpressionFiles(root, stage.path)) files.add(join(root, file));
  }
  if (strict) {
    for (const file of files) if (!await present(file)) throw Error('模型缺少交付文件，请先续跑对应步骤：' + file);
    checkSources(stage, validateParameters(await readStepTable(root, stage.path, 'parameters')));
  }
  return [...files];
}

export async function openSnapshotStage(root: string, stage: SnapshotStage, catalog: Pick<StepSnapshot, 'canvas' | 'layers'>,
  validateParent?: (snapshot: StepSnapshot) => void,
  generate?: (inherited: StepSnapshot) => StepSnapshot) {
  const parent = stage.previous;
  if (!parent || (await readStep(join(root, parent.path))).status !== 'completed') {
    throw Error(`${stage.path} 需要已完成的 ${parent?.path ?? '上游模型'}`);
  }
  await snapshotFiles(root, parent, true);
  const snapshot = await loadStepSnapshot(root, parent.path, catalog.layers, { canvas: catalog.canvas });
  validateParent?.(snapshot);
  const inherited = await inheritStepSnapshot(root, parent.path, snapshot);
  // A generated outer rotation changes every head chain. Protect the full
  // generated result as the baseline, including the new parent and its poses.
  const base = generate ? generate(inherited) : inherited;
  const check = (next: StepSnapshot) => assertInheritance(stage, base, next);
  const writeMotions = stage.required.includes('motions') || await present(join(root, parent.path, STEP_FILES.motions));
  const writeExpressions = stage.required.includes('expressions') || await present(join(root, parent.path, STEP_FILES.expressions));
  const publish = async (next: StepSnapshot, writableForms: readonly string[], tablesOnly = false) => {
    check(next);
    if (stage.artwork && !await present(join(root, stage.artwork))) throw Error('缺少模型画稿：' + stage.artwork);
    await saveStepSnapshot(root, stage.path, next, { writableForms, writeMotions, writeExpressions,
      writableAnimations: !tablesOnly && stage.writes.includes('motions') ? undefined : [],
      writableExpressions: !tablesOnly && stage.writes.includes('expressions') ? undefined : [] });
    const saved = await loadStepSnapshot(root, stage.path, next.layers, { canvas: next.canvas });
    check(saved);
    return saved;
  };
  return {
    // Keep the comparison baseline independent of the caller's editing copy.
    base: structuredClone(base), check,
    // An interrupted seed may have published only part of the snapshot.
    // Check every existing file before filling gaps. Never reset an authored form.
    async seed(draft: StepSnapshot) {
      check(draft);
      const next = validateSnapshot(draft);
      for (const key of ['parameters', ...optionalTables, 'deformers'] as const) {
        const value = await readStepTable(root, stage.path, key);
        if (value !== undefined && !equalJson(value, next[key])) throw Error(stage.path + ' 快照冲突：' + STEP_FILES[key]);
      }
      if (stage.writes.includes('motions')) {
        for (const [source, doc] of next.animations ?? []) {
          const existing = await readStepAnimation(root, stage.path, source);
          if (existing !== undefined && !equalJson(validateMotion3Document(existing), doc)) {
            throw Error(stage.path + ' 已有不同的动画：' + source);
          }
        }
      }
      if (stage.writes.includes('expressions')) {
        for (const [source, doc] of next.expressionDocs ?? []) {
          const existing = await readStepExpression(root, stage.path, source);
          if (existing !== undefined && !equalJson(validateExpression3Document(existing), doc)) {
            throw Error(stage.path + ' 已有不同的表情：' + source);
          }
        }
      }
      for (const group of stage.writableForms) {
        const value = await readStepForm(root, stage.path, group);
        if (value && !equalJson(value, next.forms.get(group) ?? next.forms.get('forms/' + group + '.json'))) throw Error(stage.path + ' 已有不同的关键形：' + group);
      }
      return publish(next, stage.writableForms);
    },
    // For an explicit schema migration, the caller first compares the old and new groups.
    seedUpgrade: (next: StepSnapshot) => publish(next, stage.writableForms),
    repairTables: (next: StepSnapshot) => publish(next, [], true),
  };
}

function assertInheritance(stage: SnapshotStage, base: StepSnapshot, next: StepSnapshot) {
  checkSources(stage, next.parameters);
  for (const key of stage.required) {
    // The first mapping is published only after candidate review. snapshotFiles
    // still requires it for completion, reuse and downstream inheritance.
    if (key === 'vtube' && stage.writes.includes(key) && !base.vtube) continue;
    if (!next[key]) throw Error(stage.path + ' 缺少 ' + STEP_FILES[key]);
  }
  for (const key of optionalTables) {
    if (stage.writes.includes(key)) continue;
    const unchanged = key === 'motions' ? equalMotions(base, next)
      : key === 'expressions' ? equalExpressions(base, next)
      : equalJson(base[key], next[key]);
    if (!unchanged) throw Error(stage.path + ' 不得改变 ' + STEP_FILES[key]);
  }
  // Only a physics writer can retire an upstream additive binding or move
  // it to its own forms. Keep every other source and parameter protected.
  const writable = stage.blendForm && stage.writes.includes('physics');
  const sources = inheritedBlends(stage);
  const outputs = new Set(base.physics?.groups.flatMap(g => g.outputs.map(o => o.param)));
  const active = new Map(next.parameters.bindings.map(b => [b.id, b]));
  const retained = base.parameters.bindings.filter(b => !writable || b.mode !== 'blend' || !sources.has(b.source) ||
    !b.axes.every(a => outputs.has(a.parameterId)) || (active.has(b.id) && active.get(b.id)!.source !== stage.blendForm));
  for (const b of active.values()) {
    if (!base.parameters.bindings.some(old => old.id === b.id) &&
        !stage.writableForms.includes(b.source) && b.source !== stage.blendForm) {
      throw Error('不能向上游关键形组添加绑定：' + b.source);
    }
  }
  const used = new Set(retained.map(b => b.source));
  const protectedForms = new Map([...base.forms].filter(([source]) => !sources.has(source) || used.has(source)));
  const fixed = new Set(retained.flatMap(b => b.axes.map(a => a.parameterId)));
  for (const param of base.parameters.parameters) {
    if (writable && outputs.has(param.id) && !fixed.has(param.id)) continue;
    if (!equalJson(param, next.parameters.parameters.find(p => p.id === param.id))) throw Error('上游参数已改变：' + param.id);
  }
  const tree = base.deformers;
  if (tree.axis !== next.deformers.axis) throw Error(stage.path + ' 改变了上游中轴。');
  const targets = new Set([
    ...tree.deformers.map(node => node.id), ...Object.keys(tree.parents ?? {}), ...Object.keys(tree.layerOverrides ?? {}),
    ...(tree.glues ?? []).map(glue => glue.id),
  ]);
  for (const group of base.forms.values()) {
    for (const pose of Object.values(group.poses)) for (const id of Object.keys(pose)) targets.add(id);
  }
  // Compare protected geometry without the stage's additive motion.
  const additive = stage.blendForm ?? stage.formGroup;
  let inherited = next;
  if (additive) {
    const local = stepFormSource(stage.path, additive);
    const bindings = next.parameters.bindings.filter(b => b.mode !== 'blend' || stepFormSource(stage.path, b.source) !== local);
    const names = new Set(bindings.filter(b => stepFormSource(stage.path, b.source) === local)
      .flatMap(b => Object.values(b.keyforms)));
    const forms = new Map(next.forms);
    for (const [source, group] of forms) {
      if (stepFormSource(stage.path, source) !== local) continue;
      if (!names.size) forms.delete(source);
      else forms.set(source, { ...group, poses: Object.fromEntries(Object.entries(group.poses).filter(([name]) => names.has(name))) });
    }
    inherited = { ...next, parameters: { ...next.parameters, bindings }, forms };
  }
  const upstream = { ...base, parameters: { ...base.parameters, bindings: retained }, forms: protectedForms };
  assertStepPolicy(upstream, inherited, { protectedBindingIds: retained.map(binding => binding.id),
    protectedFormSources: [...protectedForms.keys()], protectedTargetIds: [...targets] });
}
