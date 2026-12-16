import { readFile, rename } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { equalJson, resolveGroup, validateSnapshot } from '../shared/deformer/mutate.js';
import { inheritExpressions, inheritMotions, loadStepSnapshot, readStepTable, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { facialBindingsForStage, facialMouthRest, type FacialRigStage } from '../shared/facial-rig.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { facialArtworkSource, facialCleanOverlaysSource, facialSource, readFacialSnapshot, stepContentVersion } from './preparation.ts';
import { facialEditScope } from './scope.ts';

type Inheritance = { version: string; artwork?: string; artworkVersion?: string };

export async function readInheritance(taskRoot: string, stepDir: string): Promise<Inheritance | undefined> {
  return readRecord(join(taskRoot, stepDir, 'inheritance.json'));
}

async function readRecord(path: string): Promise<Inheritance | undefined> {
  try {
    const record = JSON.parse(await readFile(path, 'utf8'));
    if (typeof record?.version !== 'string' || !/^[a-f0-9]{64}$/.test(record.version)) throw Error('无效的五官继承记录：' + path);
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function applyChanges<T>(old: Record<string, T>, draft: Record<string, T>, upstream: Record<string, T>, label: string) {
  const result = { ...upstream };
  for (const id of new Set([...Object.keys(old), ...Object.keys(draft)])) {
    if (equalJson(old[id], draft[id])) continue;
    if (!equalJson(old[id], upstream[id]) && !equalJson(draft[id], upstream[id])) {
      throw Error(`上游与本步骤同时改写 ${label}/${id}，请复核该项后继续。`);
    }
    if (Object.hasOwn(draft, id)) result[id] = draft[id];
    else delete result[id];
  }
  return result;
}

function mergeAuthored(old: StepSnapshot, draft: StepSnapshot, upstream: StepSnapshot, stage: FacialRigStage,
  layers: ReadonlySet<string>) {
  const plans = facialBindingsForStage(stage, facialMouthRest(old));
  facialEditScope(old, plans, layers).assertEdit(draft);
  const forms = new Map(upstream.forms);
  for (const source of new Set(plans.map(plan => plan.source))) {
    const group = resolveGroup(upstream.forms, source);
    const poses = applyChanges(resolveGroup(old.forms, source).poses, resolveGroup(draft.forms, source).poses, group.poses, source);
    for (const [key, candidate] of forms) if (candidate === group) forms.set(key, { ...group, poses });
  }
  const byId = <T extends { id: string }>(values: readonly T[]) => Object.fromEntries(values.map(value => [value.id, value]));
  const bindings = applyChanges(byId(old.parameters.bindings), byId(draft.parameters.bindings),
    byId(upstream.parameters.bindings), 'bindings');
  const parameters = applyChanges(byId(old.parameters.parameters), byId(draft.parameters.parameters),
    byId(upstream.parameters.parameters), 'parameters');
  const layerOverrides = applyChanges(old.deformers.layerOverrides ?? {}, draft.deformers.layerOverrides ?? {},
    upstream.deformers.layerOverrides ?? {}, 'layerOverrides');
  const deformers = applyChanges(byId(old.deformers.deformers), byId(draft.deformers.deformers),
    byId(upstream.deformers.deformers), 'deformers');
  const result = validateSnapshot({ ...upstream, forms,
    parameters: { ...upstream.parameters, bindings: Object.values(bindings), parameters: Object.values(parameters) },
    deformers: { ...upstream.deformers, deformers: Object.values(deformers), layerOverrides },
  });
  facialEditScope(upstream, plans, layers).assertEdit(result);
  return result;
}

/** Keep a content-addressed copy of the input so a stale draft can be reconciled against its actual predecessor. */
export async function inheritFacialSnapshot(taskRoot: string, stepDir: string, previousStep: string,
  stage?: FacialRigStage, candidates: ReadonlySet<string> = new Set(), baselineOwner = stepDir,
  materials?: Pick<StepSnapshot, 'layers' | 'canvas'>,
  seed?: (snapshot: StepSnapshot) => StepSnapshot) {
  const stepId = posix.basename(baselineOwner);
  const source = await facialSource(taskRoot, stepId)
    ?? await facialCleanOverlaysSource(taskRoot)
    ?? await facialArtworkSource(taskRoot);
  const { snapshot, document } = await readFacialSnapshot(taskRoot, previousStep, source?.document);
  const rawUpstream = {
    ...snapshot,
    ...inheritMotions(previousStep, snapshot),
    ...inheritExpressions(previousStep, snapshot),
    ...(materials ? { layers: materials.layers, canvas: materials.canvas } : {}),
  };
  const upstream = seed ? seed(rawUpstream) : rawUpstream;
  const version = await stepContentVersion(taskRoot, previousStep);
  const baselinePath = (digest: string) => posix.join(baselineOwner, '.inputs', digest);
  const load = (path: string) => loadStepSnapshot(taskRoot, path, upstream.layers, { canvas: upstream.canvas, includeLocalForms: true });
  const writeMotions = await readStepTable(taskRoot, previousStep, 'motions') !== undefined;
  const writeExpressions = await readStepTable(taskRoot, previousStep, 'expressions') !== undefined;
  const save = (path: string, snapshot: StepSnapshot) =>
    saveStepSnapshot(taskRoot, path, snapshot, {
      writableForms: [...snapshot.forms.keys()], writeMotions, writableAnimations: [], writeExpressions, writableExpressions: [],
    });
  const artwork = source?.document ?? document;
  const pendingPath = join(taskRoot, stepDir, 'inheritance.pending.json');
  const receiptPath = join(taskRoot, stepDir, 'inheritance.json');
  // The verification step has no authored draft to merge or recover.
  if (!stage) {
    await save(stepDir, upstream);
    await writeAtomic(receiptPath, JSON.stringify({ version, artwork, artworkVersion: source?.artworkVersion }) + '\n');
    return { upstream, draft: upstream, changed: true };
  }
  const staged = (digest: string) => posix.join(stepDir, '.rebase', digest);
  const pending = await readRecord(pendingPath);
  if (pending) {
    if (pending.artwork !== artwork || pending.artworkVersion && pending.artworkVersion !== source?.artworkVersion) {
      throw Error('未完成的五官继承事务对应另一份画稿，请恢复原画稿后继续。');
    }
    await save(stepDir, await load(staged(pending.version)));
    await rename(pendingPath, receiptPath);
  }
  const record = await readInheritance(taskRoot, stepDir);
  const draft = await load(stepDir).catch(error => {
    if (!record && (error.code === 'PATH' || error.code === 'ENOENT')) return undefined;
    throw error;
  });
  const artworkChanged = !!record && (record.artwork !== artwork
    || !!record.artworkVersion && record.artworkVersion !== source?.artworkVersion);
  if (record?.version === version && !artworkChanged && draft) {
    const missingMotions = writeMotions && await readStepTable(taskRoot, stepDir, 'motions') === undefined;
    const missingExpressions = writeExpressions && await readStepTable(taskRoot, stepDir, 'expressions') === undefined;
    if (missingMotions || missingExpressions) {
      const recovered = {
        ...draft,
        ...(missingMotions ? { motions: upstream.motions, animations: upstream.animations } : {}),
        ...(missingExpressions ? { expressions: upstream.expressions, expressionDocs: upstream.expressionDocs } : {}),
      };
      await save(stepDir, recovered);
      return { upstream, draft: recovered, changed: true };
    }
    return { upstream, draft, changed: !!pending };
  }
  let merged = upstream;
  if (draft && stage) {
    if (artworkChanged) throw Error('五官源画稿改变，请核对对应阶段的关键形后重试。');
    if (record) {
      merged = mergeAuthored(await load(baselinePath(record.version)), draft, upstream, stage, candidates);
    } else {
      // Legacy stages have no stored predecessor. Keep only drafts that can be checked against today's input.
      facialEditScope(upstream, facialBindingsForStage(stage), candidates).assertEdit(draft);
      merged = draft;
    }
  }
  if (stage) await save(baselinePath(version), upstream);
  const receipt = JSON.stringify({ version, artwork, artworkVersion: source?.artworkVersion }) + '\n';
  if (record) {
    await save(staged(version), merged);
    await writeAtomic(pendingPath, receipt);
    await save(stepDir, merged);
    await rename(pendingPath, receiptPath);
  } else {
    await save(stepDir, merged);
    await writeAtomic(receiptPath, receipt);
  }
  return { upstream, draft: merged, changed: true };
}
