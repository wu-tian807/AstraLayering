import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kraContents, kraLayers, validateProjectionLayers } from '../shadow/delivery.ts';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { loadStepSnapshot, readStepTable } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { headModels, type FinishingStep } from '../shared/nine-axis.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { shadowBindingsPath } from './angle-artwork.ts';
import { initialHeadXY } from './hair-step.ts';

// Seed both editable files before exposing the step to Krita. Once authoring
// has started, never replace a lost or edited file with an upstream copy.
export async function prepareFinishingStep(root: string, id: FinishingStep, mode: 'start' | 'resume') {
  const stage = headModels.stage(id), parent = stage.previous!;
  const stepDir = join(root, stage.path), kraPath = join(root, stage.artwork!);
  const read = async (path: string) => readFile(await safeTaskPath(root, path));
  const artwork = await read(parent.artwork!);
  const catalog = parseKraCatalog(artwork);
  const { base, check, seed, repairTables } = await openSnapshotStage(root, stage, catalog);
  const [source] = stage.writableForms;
  const binding = [...stage.sources.keys()].find(key => !parent.sources.has(key))!;
  const assertEdit = (next: StepSnapshot) => {
    check(next);
    if (!equalJson(next.canvas, catalog.canvas)) throw Error(id + ' 须保留上游画布。');
  };
  const saved = await readStepTable(root, stage.path, 'deformers') !== undefined;
  const starting = mode === 'start' && !saved && !await hasFile(join(stepDir, 'parameters.json'));
  const shadowPath = stage.shadowPath!, upstream = shadowBindingsPath(root, parent.path);
  if (starting) {
    if (!await hasFile(kraPath)) await writeAtomic(kraPath, artwork);
    if (!await hasFile(join(root, shadowPath))) {
      const required = parent.shadowPath || (await readStep(join(root, 'shadow/step01_mask'))).status === 'completed';
      const shadows = required || await hasFile(join(root, upstream))
        ? await read(upstream) : '{"version":2,"shadows":[],"excluded":[]}\n';
      await writeAtomic(join(root, shadowPath), shadows);
    }
  }
  const current = parseKraCatalog(await read(stage.artwork!));
  await safeTaskPath(root, shadowPath);
  if (!saved) {
    if (mode !== 'start') throw Error(id + ' 缺少已保存的模型。');
    await seed({ ...initialHeadXY(base, binding, source), ...current });
  } else {
    const snapshot = await loadStepSnapshot(root, stage.path, current.layers, { canvas: current.canvas });
    if (!snapshot.vtube || (base.physics && !snapshot.physics)) {
      await repairTables({ ...snapshot, vtube: snapshot.vtube ?? base.vtube, physics: snapshot.physics ?? base.physics });
    } else assertEdit(snapshot);
  }
  const context = { taskRoot: root, stepDir, kraPath, writableForms: stage.writableForms, assertEdit };
  return { context, async verify() {
    const bytes = await read(stage.artwork!);
    const { canvas, layers } = parseKraCatalog(bytes);
    const result = await loadStepSnapshot(root, stage.path, layers, { canvas });
    assertEdit(result);
    validateProjectionLayers(kraLayers(kraContents(bytes).xml), JSON.parse((await read(shadowPath)).toString()));
    if (!(await readFile(join(stepDir, 'notes.md'), 'utf8')).trim()) throw Error(id + ' 缺少制作记录');
  } };
}
