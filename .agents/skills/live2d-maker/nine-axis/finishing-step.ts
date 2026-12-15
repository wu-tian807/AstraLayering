import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import type { AgentStep } from '../shared/agents/models.ts';
import type { WorkflowEnvironment } from '../shared/harness/environment.ts';
import { kritaRecordFile, SectionKrita } from '../shared/krita/section-krita.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kraContents, kraLayers, validateProjectionLayers } from '../shadow/delivery.ts';
import { createKritaRigExporter, parseKraCatalog, type RigLayerExporter } from '../shared/deformer/materials.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { openSnapshotStage, type SnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { loadStepSnapshot, readStepTable } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { headModels, type FinishingStep } from '../shared/nine-axis.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { shadowBindingsPath } from './angle-artwork.ts';
import { initialHeadXY } from './hair-step.ts';

export async function withArtwork(
  { root, task, directory, environment, progress, role, injected, exporter, ...options }: {
    root: string; task: string; directory: string; environment: WorkflowEnvironment; role: AgentStep;
    injected: boolean; exporter?: RigLayerExporter; krita?: string; signal?: AbortSignal; progress: (message: string) => void;
  },
  run: (instance: SectionKrita, exporter: RigLayerExporter) => Promise<void>,
) {
  const executable = injected ? options.krita ?? '' : (await checkKrita(options.krita ?? '', environment.env)).executable;
  if (!injected) await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
  const instance = new SectionKrita({ section: directory, krita: executable, env: environment.env,
    record: join(directory, kritaRecordFile) });
  try {
    if (!injected) await instance.reserve(options.signal, progress);
    await run(instance, exporter ?? createKritaRigExporter(task, () => executable, () => {}, instance));
  } finally { await instance.release(); }
}

// Seed both editable files before exposing the step to Krita. Once authoring
// has started, never replace a lost or edited file with an upstream copy.
export async function prepareFinishingStep(root: string,
  step: FinishingStep | { stage: SnapshotStage; initial: (base: StepSnapshot) => StepSnapshot },
  mode: 'start' | 'resume') {
  const stage = typeof step === 'string' ? headModels.stage(step) : step.stage;
  const id = stage.path, parent = stage.previous!;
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
    const draft = typeof step === 'string' ? initialHeadXY(base, binding, source) : step.initial(base);
    await seed({ ...draft, ...current });
  } else {
    const snapshot = await loadStepSnapshot(root, stage.path, current.layers, { canvas: current.canvas });
    if ((base.vtube && !snapshot.vtube) || (base.physics && !snapshot.physics)) {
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
  } };
}
