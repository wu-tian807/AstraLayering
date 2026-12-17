import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import type { AgentStep } from '../shared/agents/models.ts';
import type { WorkflowEnvironment } from '../shared/harness/environment.ts';
import { kritaRecordFile, SectionKrita } from '../shared/krita/section-krita.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kraContents, kraLayers, validateProjectionLayers } from '../shadow/delivery.ts';
import { createKritaRigExporter, parseKraCatalog, type RigLayerExporter } from '../shared/deformer/materials.ts';
import { createFormGroup } from '../shared/deformer/mutate.js';
import { openSnapshotStage, type SnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { headModels, type FinishingStep } from '../shared/nine-axis.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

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

export async function prepareFinishingStep(root: string,
  step: FinishingStep | { stage: SnapshotStage; initial: (base: StepSnapshot) => StepSnapshot },
  _mode: 'start' | 'resume') {
  const stage = typeof step === 'string' ? headModels.stage(step) : step.stage;
  const kraPath = join(root, stage.artwork!);
  const read = async (path: string) => readFile(await safeTaskPath(root, path));
  const catalog = parseKraCatalog(await read(stage.artwork!));
  const { base, check: assertEdit, seed, initialized } = await openSnapshotStage(root, stage, catalog);
  const [source] = stage.writableForms;
  const shadowPath = stage.shadowPath!;
  if (!await hasFile(join(root, shadowPath))) {
    if (stage.previous?.shadowPath || (await readStep(join(root, 'shadow/step01_mask'))).status === 'completed') {
      throw Error('模型缺少 ' + shadowPath);
    }
    await writeAtomic(join(root, shadowPath), '{"version":2,"shadows":[],"excluded":[]}\n');
  }
  if (!initialized) {
    await seed(typeof step === 'string' ? { ...base, forms: new Map(base.forms).set(source, createFormGroup(source)) } : step.initial(base));
  }
  const context = { taskRoot: root, stepDir: root, kraPath, editableParameters: [], writableForms: stage.writableForms, assertEdit };
  return { context, async verify() {
    const bytes = await read(stage.artwork!);
    const { canvas, layers } = parseKraCatalog(bytes);
    const result = await loadStepSnapshot(root, '.', layers, { canvas });
    assertEdit(result);
    validateProjectionLayers(kraLayers(kraContents(bytes).xml), JSON.parse((await read(shadowPath)).toString()));
  } };
}
