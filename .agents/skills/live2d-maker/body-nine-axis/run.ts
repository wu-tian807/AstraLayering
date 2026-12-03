import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveInput, resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection, stepName } from '../shared/step-section.ts';
import { includesStep, resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/codex/environment.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { SectionKrita, kritaRecordFile } from '../shared/krita/section-krita.ts';
import { bodyNineAxisSteps } from '../shared/body-nine-axis.ts';
import { resolveBodyInput, type BodyInput } from './materials.ts';
import { defaultBodyScale, prepareBodyNeutral, type BodyScale } from './preparation.ts';

export const help = `body-nine-axis — 身体九轴
pnpm body-nine-axis --name <任务名> --krita <可执行文件> [--dir <绝对运行根目录>] [--step step01_preparation] [--dry-run]
step01_preparation：从上游最新 KRA 整理身体、脖子、衣物图层 UUID、原始范围、投影关系、虚拟 head_mount 与解剖参考线，不导出像素、不复制 KRA。
`;

export type BodyNineAxisOptions = {
  name: string;
  dir?: string;
  krita?: string;
  step?: string;
  selection?: StepSelection;
  dryRun?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

export type BodyNineAxisDependencies = {
  environment?: WorkflowEnvironment;
  resolveInput?: (taskRoot: string) => Promise<BodyInput>;
  prepareBodyNeutral?: (directory: string, input: BodyInput, scale: BodyScale, taskRoot: string) => Promise<void>;
};

const exists = (path: string) => access(path).then(() => true, () => false);

export async function bodyStepDeliveries(directory: string, id: string): Promise<string[]> {
  if (id === 'step01_preparation') {
    return ['deformers.json', 'body_parts_manifest.json', 'export-record.json', 'source.json'].map(file => join(directory, id, file));
  }
  return [];
}

export async function missingBodyDeliveries(directory: string, id: string): Promise<string[]> {
  const missing: string[] = [];
  for (const file of await bodyStepDeliveries(directory, id)) {
    if (!await exists(file)) missing.push(file);
  }
  return missing;
}

export async function runWorkflow(options: BodyNineAxisOptions, dependencies: BodyNineAxisDependencies = {}): Promise<string> {
  const range = resolveStepRange(bodyNineAxisSteps, options.selection);
  const selectedIds = bodyNineAxisSteps.filter(id => options.step ? id === options.step : includesStep(range, id));
  const steps = bodyNineAxisSteps
    .map((id, i) => ({
      number: i + 1,
      note: id.slice(7),
      requiredFiles: id === 'step01_preparation'
        ? ['deformers.json', 'body_parts_manifest.json', 'export-record.json', 'source.json']
        : [],
    }))
    .filter(step => selectedIds.includes(stepName(step.number, step.note) as typeof bodyNineAxisSteps[number]));
  if (!steps.length) throw Error('--step 须为已定义的身体九轴步骤（如 step01_preparation）');

  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root);
  const directory = join(task, 'body-nine-axis');
  const scale = defaultBodyScale();
  const environment = dependencies.environment ?? loadWorkflowEnvironment();

  let input: BodyInput | undefined;
  const getInput = async () => input ??= await (dependencies.resolveInput ?? resolveBodyInput)(task);

  let sectionKrita: SectionKrita | undefined;
  const krita = async () => {
    if (!sectionKrita) {
      const raw = options.krita ?? environment.codex.env?.ASTRA_STUDIO_KRITA;
      if (!raw?.trim()) throw Error('身体九轴需要 --krita（或设置 ASTRA_STUDIO_KRITA）以读取 KRA 图层元数据');
      const checked = await checkKrita(resolveInput(options.name, raw, root), environment.codex.env);
      sectionKrita = new SectionKrita({ section: directory, krita: checked.executable, env: environment.codex.env, record: join(directory, kritaRecordFile) });
    }
    await sectionKrita.reserve(options.signal, progress);
    return sectionKrita;
  };

  let summary = '';
  const progress = (message: string) => options.progress?.(message);
  try {
    const plan = await runSection({
      directory,
      steps,
      selection: options.step ? undefined : options.selection,
      dryRun: options.dryRun,
      signal: options.signal,
      check: async inspected => {
        for (const step of inspected.chain) {
          if (inspected.statuses.get(step.id) !== 'completed') continue;
          const missing = await missingBodyDeliveries(directory, step.id);
          if (missing.length) throw Error(`${step.id} 缺少必要交付文件：${missing.join('、')}`);
        }
      },
      step: async (step, status) => {
        if (status === 'completed') return;
        if (step.id === 'step01_preparation') {
          return async () => {
            const resolved = await getInput();
            if (options.dryRun) {
              summary = `[dry-run] body-nine-axis/step01_preparation：将读取 ${resolved.document}`;
              return;
            }
            if (dependencies.prepareBodyNeutral) {
              await dependencies.prepareBodyNeutral(step.directory, resolved, scale, task);
            } else {
              await prepareBodyNeutral(step.directory, resolved, await krita(), scale, options.signal, task);
            }
            const missing = await missingBodyDeliveries(directory, step.id);
            if (missing.length) throw Error(`step01_preparation 交付缺失：${missing.join('、')}`);
            summary = 'body-nine-axis/step01_preparation：已整理身体与衣物图层 UUID、head_mount 及解剖参考线';
            progress(summary);
          };
        }
        throw Error(`未实现的身体九轴步骤：${step.id}`);
      },
    });
    return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary || 'body-nine-axis：所选步骤均已完成';
  } finally {
    await sectionKrita?.release();
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      name: { type: 'string' },
      dir: { type: 'string' },
      krita: { type: 'string' },
      step: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  runWorkflow({
    name: values.name,
    dir: values.dir,
    krita: values.krita,
    step: values.step,
    dryRun: values['dry-run'],
    progress: message => console.log(message),
  }).then(
    summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); },
  );
}
