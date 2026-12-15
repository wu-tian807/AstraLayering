import { copyFile, mkdir, readFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, posix } from 'node:path';
import { parseArgs } from 'node:util';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection } from '../shared/step-section.ts';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { hasFile } from '../shared/step-section.ts';
import { readStep } from '../shared/step-chain.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { clearStepSession, readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { stepKnowledge, selectKnowledge } from '../shared/knowledge.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
import { SectionKrita, kritaRecordFile } from '../shared/krita/section-krita.ts';
import {
  createInspectRigTool, createEditDeformerTool, createEditFormTool, createInspectParametersTool, createViewRigTool, type RigToolContext,
} from '../shared/tools/rig.ts';
import { loadStepSnapshot, readStepForm } from '../shared/deformer/snapshot.js';
import { openSnapshotStage, snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { createKritaRigExporter, loadRigMaterials, parseKraCatalog, readShadowBindings } from '../shared/deformer/materials.ts';
import { seedExpressions } from '../shared/expressions.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { renderGallery } from './gallery.ts';
import { attachReplacements, mountReplacements } from './follow.ts';
import { readReusableExpressions, classifyReusedArtwork } from './reuse.ts';
import { ensureOuterTongueInKra, outerTongueName } from '../facial-rig/tongue.ts';
import {
  expressionsSection, expressionsSteps,
  expressionFormGroups, expressionParameterSpecs, overviewSvg, type ExpressionsStep,
} from '../shared/expressions.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { acquireTaskLock } from '../workflow/state.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import {
  copyArtwork, discoverExpressionsUpstream, expressionCandidates, expressionsDocument, expressionsShadowBindings,
  expressionsSource, prepareExpressions, readExpressionsSnapshot, type ExpressionsPartsManifest,
} from './preparation.ts';
import { verifyArtwork } from './artwork.ts';
import { expressionsEditScope } from './scope.ts';
import { buildCatalogs, mergeVTubeParameters, verifyBindingStep, verifyExpressions } from './verify.ts';
import { readExpressionsRuntime } from './export.ts';
import { expressionModels, facialPredecessorStage } from './chain.ts';
import { validateExpressionsUpstream, validateFacialUpstream, type AcceptedFacial } from './upstream.ts';
import { archiveDocument } from './archive.ts';

export const help = `expressions — 表情差分
pnpm expressions --name <任务名> [--dir <绝对运行根目录>] [--krita <可执行文件>] [--knowledge <先验知识目录>]
  [--reuse-from <同底模的已验收任务名>]
  [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--continue | --resume | --retry] [--dry-run]
step01_preparation：继承五官验收快照，登记表情参数、来源与素材候选。
step02_artwork：核对五官原舌，在 Krita 中补齐其余差分并核对中性画面。
step03_binding：建立并绑定差分关键形，吐舌引用五官 ParamTongue。
step04_verify：综合验收，写入 validation.json、总览图与 VTube 映射。
`;

/** 每个步骤的交付文件；用于完成标记与重试前的完整性检查。 */
const deliveries: Record<string, readonly string[]> = {
  step01_preparation: ['deformers.json', 'parameters.json', 'source.json', 'expressions_parts_manifest.json', 'notes.md'],
  step02_artwork: ['deformers.json', 'parameters.json', 'character.kra', 'artwork.json', 'expressions_parts_manifest.json', 'notes.md'],
  step03_binding: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  step04_verify: ['deformers.json', 'parameters.json', 'expressions.json', 'validation.json', 'vtube.json', 'expressions-overview.svg', 'expressions-overview.png', 'expressions-checks.png', 'gallery.json'],
};

const stepSpecs = [
  { number: 1, note: 'preparation', requiredFiles: deliveries.step01_preparation, needs: [] },
  { number: 2, note: 'artwork', requiredFiles: deliveries.step02_artwork, needs: [1] },
  { number: 3, note: 'binding', requiredFiles: deliveries.step03_binding, needs: [2] },
  { number: 4, note: 'verify', requiredFiles: deliveries.step04_verify, needs: [3] },
] as const;

const agentSteps: Partial<Record<string, { agent: AgentStep; title: string }>> = {
  step02_artwork: { agent: 'expressions_artwork', title: '表情差分画稿' },
  step03_binding: { agent: 'expressions_binding', title: '表情差分绑定' },
};

const outputSchema = { type: 'object', properties: { error: { type: ['string', 'null'] } }, required: ['error'], additionalProperties: false };

export type ExpressionsOptions = {
  reuseFrom?: string;
  name: string;
  dir?: string;
  krita?: string;
  knowledge?: string;
  step?: string;
  selection?: StepSelection;
  dryRun?: boolean;
  resume?: boolean;
  retry?: boolean;
  materialBounds?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;

export type ExpressionsDependencies = {
  environment?: WorkflowEnvironment;
  agents?: Agents;
  prepare?: typeof prepareExpressions;
  gallery?: typeof renderGallery;
  upstream?: typeof discoverExpressionsUpstream;
};

/** 校验制作结果，画稿步骤可登记复用图层。 */
function checkResult(name: string, result: AgentResult, artwork = false): string[] {
  let value: unknown;
  try { value = JSON.parse(result.text); }
  catch { throw Error(`${name}没有返回结果`); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'error' && !(artwork && key === 'reused')) || !('error' in value)) {
    throw Error(`${name}结果须为 {"error":null} 或 {"error":"原因"}`);
  }
  if (typeof value.error === 'string' && value.error.trim()) throw agentOutcomeError(`${name}：${value.error}`, result);
  if (value.error !== null && value.error !== '') throw Error(`${name}结果须为 {"error":null} 或 {"error":"原因"}`);
  const reused = 'reused' in value ? value.reused : [];
  if (!Array.isArray(reused) || reused.some(id => typeof id !== 'string')) throw Error('reused 须为原生图层 UUID 数组');
  return reused;
}

async function checkDeliveries(taskRoot: string, stepDir: string, id: string): Promise<void> {
  const missing: string[] = [];
  for (const file of deliveries[id] ?? []) {
    if (!await hasFile(join(taskRoot, stepDir, file))) missing.push(file);
  }
  if (missing.length) throw Error(`${id} 缺少非空交付文件：${missing.join('、')}`);
}

/** 复用步骤会话，保留继续和恢复的 thread 语义。 */
async function withStepSession<T>(agents: Agents, sectionDir: string, id: string, run: (runner: Pick<Agents, 'run'>) => Promise<T>) {
  let saved = await readStepSession(sectionDir, id) ?? {};
  const persist = async (threadId: string | null, harness?: Harness) => {
    const next = { threadId: threadId || undefined, harness: harness ?? saved.harness };
    if (next.threadId !== saved.threadId || next.harness !== saved.harness) await writeStepSession(sectionDir, id, next);
    saved = next;
  };
  const session = agents.createSession?.(saved.threadId, {
    resumeHarness: saved.harness, onSessionStarted: persist, onThreadReplacement: async () => persist(null),
  });
  try {
    return await run({
      async run(task: AgentTask, signal?: AbortSignal) {
        const result = session ? await session.run(task, signal) : await agents.run(task, signal);
        if (result.threadId) await persist(result.threadId, result.harness);
        return result;
      },
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'threadId' in error && typeof (error as { threadId?: unknown }).threadId === 'string') {
      await persist((error as { threadId: string }).threadId);
    }
    throw error;
  } finally { await session?.close(); }
}

/**
 * 运行表情差分 section。
 * @returns 本次执行摘要
 */
export async function runWorkflow(options: ExpressionsOptions,
  dependencies: ExpressionsDependencies = {}): Promise<string> {
  if (options.knowledge) selectKnowledge(options.knowledge);
  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root), sectionDir = join(task, expressionsSection);
  if (options.reuseFrom && taskDirectory(options.reuseFrom, root).toLowerCase() === task.toLowerCase()) {
    throw Error('复用来源必须是另一个任务');
  }
  const release = options.dryRun ? undefined : await acquireTaskLock(task);
  // step02 绘制与 step03 预览共用本 section 的 Krita，结束时统一释放。
  const resources: { krita?: SectionKrita } = {};
  try {
    return await runExpressionsSection(task, root, sectionDir, options, dependencies, resources);
  } finally {
    await resources.krita?.release();
    await release?.();
  }
}

async function runExpressionsSection(task: string, root: string, sectionDir: string, options: ExpressionsOptions,
  dependencies: ExpressionsDependencies, resources: { krita?: SectionKrita }): Promise<string> {
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;
  const range = resolveStepRange(expressionsSteps, selection);
  if (options.retry && (!options.step || options.resume)) throw Error('--retry 需要指定一个 --step，且不能与 --resume 一起使用');
  if (range && range.from > range.to) throw Error('所选的表情差分步骤范围为空');
  const progress = options.progress ?? (() => {});
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  let summary = 'expressions：所选步骤均已完成';
  let pool: AgentDispatcher | undefined;
  const agents = (): Agents => {
    const dispatcher = pool ??= new AgentDispatcher({
      environment, cwd: sectionDir, logDirectory: join(sectionDir, 'agents'), progress, agentConcurrency: 1,
    });
    return { run: dispatcher.run.bind(dispatcher), createSession: dispatcher.createSession.bind(dispatcher) };
  };
  const stepDirectory = (id: string) => join(sectionDir, id);
  const stepPath = (id: string) => posix.join(expressionsSection, id);
  const previousStep = (id: string) => {
    const index = expressionsSteps.indexOf(id as ExpressionsStep);
    return index > 0 ? expressionsSteps[index - 1] : undefined;
  };

  // 每次运行复用同一份已验收五官快照，避免重复读取大表。
  let facialPromise: Promise<AcceptedFacial> | undefined;
  const acceptedFacial = (): Promise<AcceptedFacial> => facialPromise ??= (async () => {
    const archived = await archiveDocument(task);
    if (!archived) return validateFacialUpstream(task);
    const step = await (dependencies.upstream ?? discoverExpressionsUpstream)(task);
    const { snapshot } = await readExpressionsSnapshot(task, step, archived);
    return { step, snapshot, document: archived };
  })();

  const readCatalog = async (document: string) => {
    const { canvas, layers } = parseKraCatalog(await readFile(fromTaskPath(task, document)));
    return { canvas, layers };
  };

  const refresh = new Set<string>();
  let upstreamChoice: string | undefined;
  if (!options.dryRun) {
    for (const [index, id] of expressionsSteps.entries()) {
      if (index + 1 > (range?.to ?? Infinity)) break;
      const previous = previousStep(id);
      const directory = stepDirectory(id);
      const { status } = await readStep(directory);
      if (options.retry && index + 1 === range?.from) {
        if (previous && refresh.has(previous)) throw Error(`前置步骤 ${previous} 缺少有效交付，请先完成该步骤。`);
        await clearStepSession(sectionDir, id, 'retry');
        if (status !== 'absent') {
          const archive = join(sectionDir, '.retries');
          await mkdir(archive, { recursive: true });
          await rename(directory, join(archive, id + '-' + randomUUID()));
        }
        refresh.add(id);
        continue;
      }
      if (status !== 'completed') { refresh.add(id); continue; }
      const complete = (await Promise.all(deliveries[id].map(file => hasFile(join(directory, file))))).every(Boolean);
      let current = complete && !refresh.has(previous ?? '');
      if (current) {
        try {
          const facial = await acceptedFacial();
          await validateExpressionsUpstream(task, { through: id as ExpressionsStep, facial });
        } catch {
          current = false;
        }
      }
      if (!current) {
        if (index + 1 < (range?.from ?? 1)) throw Error(`前置步骤 ${id} 的继承或交付已过期，请从该步继续。`);
        refresh.add(id);
        await rename(join(directory, '.completed'), join(directory, '.running'));
      }
    }
  }

  /** 基于已验收五官与当前画稿目录打开表情链阶段。 */
  const openExpressionStage = async (id: ExpressionsStep, document: string,
    catalogOverride?: { canvas: [number, number]; layers: any[] }) => {
    const facial = await acceptedFacial();
    const catalog = catalogOverride ?? await readCatalog(document);
    const stage = expressionModels(facialPredecessorStage(facial.snapshot, facial.document, facial.step)).stage(id);
    const opened = await openSnapshotStage(task, stage, catalog);
    return { facial, stage, opened, catalog };
  };

  const runArtworkStep = async (id: string, config: NonNullable<typeof agentSteps[string]>) => {
    const step = stepPath(id);
    const source = await expressionsSource(task);
    if (!source) throw Error('缺少 step01 的上游来源记录');
    const existing = join(stepDirectory(id), 'character.kra');
    const notesPath = join(stepDirectory(id), 'notes.md');
    const reportPath = join(stepDirectory(id), 'artwork.json');
    let copied = posix.join(step, 'character.kra');
    let draftSnapshot: StepSnapshot | undefined;
    if (options.reuseFrom) {
      const reuse = await readReusableExpressions(task, taskDirectory(options.reuseFrom, root));
      if (await hasFile(existing)) {
        const state = classifyReusedArtwork(new Uint8Array(await readFile(existing)), new Uint8Array(reuse.bytes));
        if (state === 'other') throw Error('当前差分副本已有其他修改，请先保留草稿并显式重试画稿步骤');
      } else {
        await writeAtomic(existing, reuse.bytes);
      }
      // 旧六步表情画稿不含外舌副本；复用后在目标副本补齐默认隐藏的外舌层（幂等）。
      if ((await acceptedFacial()).snapshot.layers.some(layer => layer.name === outerTongueName)) {
        await ensureOuterTongueInKra(existing);
      }
      await writeAtomic(notesPath, '复用已验收表情，来源 ' + options.reuseFrom + '\n');
      const catalog = await readCatalog(copied);
      const { stage, opened } = await openExpressionStage('step02_artwork', copied);
      draftSnapshot = await opened.seed(opened.base);
      const validate = async () => {
        const { canvas, layers } = await readCatalog(copied);
        const snapshot = await loadStepSnapshot(task, stepPath(id), layers, { canvas, includeLocalForms: true });
        opened.check(snapshot);
        const report = await verifyArtwork(task, source.document, copied,
          createKritaRigExporter(task, () => options.krita, () => {}, resources.krita), reuse.reused);
        const errors = report.diagnostics.filter(item => item.severity === 'error');
        await writeAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
        if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
        if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) throw Error(`${config.title}缺少 notes.md 制作记录`);
        const groups = expressionCandidates(layers, snapshot.deformers, new Set(report.assetIds));
        const manifest: ExpressionsPartsManifest = {
          version: 1, step: source.step, canvas: [...snapshot.canvas] as [number, number], groups,
        };
        await writeAtomic(join(stepDirectory(id), 'expressions_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
        await snapshotFiles(task, stage, true);
        return snapshot;
      };
      await validate();
      summary = 'expressions/' + id + ' 已复用并通过验收';
      return;
    }

    const overwrite = refresh.has('step01_preparation');
    if (overwrite && await hasFile(existing)) {
      const archive = join(sectionDir, '.retries', id + '-' + randomUUID());
      await mkdir(archive, { recursive: true });
      await copyFile(existing, join(archive, 'character.kra'));
    }
    copied = await copyArtwork(task, source.document, step, { overwrite });
    const catalog = await readCatalog(copied);
    const { stage, opened } = await openExpressionStage('step02_artwork', copied);
    draftSnapshot = await opened.seed(opened.base);
    const validate = async (reused: string[]) => {
      const { canvas, layers } = await readCatalog(copied);
      const snapshot = await loadStepSnapshot(task, stepPath(id), layers, { canvas, includeLocalForms: true });
      opened.check(snapshot);
      const report = await verifyArtwork(task, source.document, copied,
        createKritaRigExporter(task, () => options.krita, () => {}, resources.krita), reused);
      const errors = report.diagnostics.filter(item => item.severity === 'error');
      await writeAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
      if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
      if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) throw Error(`${config.title}缺少 notes.md 制作记录`);
      // 保存后重读画稿，让新增图层进入累计快照、绑定权限和预览。
      const groups = expressionCandidates(layers, snapshot.deformers, new Set(report.assetIds));
      const manifest: ExpressionsPartsManifest = {
        version: 1, step: source.step, canvas: [...snapshot.canvas] as [number, number], groups,
      };
      await writeAtomic(join(stepDirectory(id), 'expressions_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
      await snapshotFiles(task, stage, true);
      return snapshot;
    };
    const knowledge = stepKnowledge(expressionsSection, id);
    const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);

    // 测试可注入 agent 而不启动真实 Krita；生产必须提供 --krita 才能绘制。
    let kritaTool: ReturnType<typeof createKritaTool> | undefined;
    if (resources.krita || options.krita?.trim()) {
      if (!resources.krita) {
        resources.krita = new SectionKrita({
          section: sectionDir, krita: options.krita!.trim(), env: environment.env, record: join(sectionDir, kritaRecordFile),
        });
      }
      await resources.krita.reserve(options.signal, progress);
      kritaTool = createKritaTool(resources.krita, task);
    } else if (!dependencies.agents) {
      throw Error('step02_artwork 需要 --krita <Krita 可执行文件>，用于补绘表情素材');
    }
    const observation = join(stepDirectory(id), 'observations');
    const context: RigToolContext = {
      taskRoot: task, stepDir: step, kraPath: copied, krita: options.krita, upstream: draftSnapshot,
    };
    const provided = [
      createInspectRigTool(context), createInspectParametersTool(context), createViewRigTool(context), createBitmapTool(task, observation),
      ...(kritaTool ? [kritaTool] : []),
    ];
    // 未启动 Krita 的注入测试仍保留声明的工具名，便于检查提示与权限。
    const tools = kritaTool ? knowledge.tools('main', provided)
      : provided.filter(tool => knowledge.toolNames('main').includes(tool.name));
    if (!dependencies.agents) {
      await preflightAgentSteps(environment, [config.agent], { runsRoot: root, progress, env: environment.env });
    }
    const agentTask: AgentTask = {
      step: config.agent, name: config.title, cwd: sectionDir, outputDirectory: stepDirectory(id),
      outputSchema: { ...outputSchema, properties: { ...outputSchema.properties,
        reused: { type: 'array', items: { type: 'string' } } }, required: ['error', 'reused'] }, tools,
      prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }), paths),
    };
    const started = performance.now();
    await withStepSession(dependencies.agents ?? agents(), sectionDir, id, runner => checkedTurn({
      agents: runner, task: agentTask, records: join(stepDirectory(id), 'checks', 'artwork'), signal: options.signal,
      check: async result => {
        const reused = checkResult(config.title, result, true);
        return asCheck('invalid-output', () => validate(reused));
      },
    }));
    progress(`expressions/${id} 已通过程序验收，${Math.round((performance.now() - started) / 1000)} 秒`);
    summary = `expressions/${id} 已完成：${config.title}`;
  };

  const runBindingStep = async (id: string, config: NonNullable<typeof agentSteps[string]>) => {
    const step = stepPath(id);
    const manifestPath = [
      join(stepDirectory('step02_artwork'), 'expressions_parts_manifest.json'),
      join(stepDirectory('step01_preparation'), 'expressions_parts_manifest.json'),
    ];
    let manifest: ExpressionsPartsManifest | undefined;
    for (const path of manifestPath) {
      manifest = await readFile(path, 'utf8').then(JSON.parse).catch(() => undefined) as ExpressionsPartsManifest | undefined;
      if (manifest) break;
    }
    if (!manifest) throw Error('缺少表情素材候选清单，请先完成 step01_preparation 与 step02_artwork');
    const layerIds = new Set([...manifest.groups.face, ...manifest.groups.eye].map(layer => layer.uuid));
    const document = await expressionsDocument(task);
    if (!document) throw Error('缺少表情差分画稿，请先完成 step02_artwork');
    // 关键形与挂载使用真实图层纹理边界，与编辑工具和导出保持一致。
    const { canvas, layers } = await loadRigMaterials(task, step, { kraPath: document, krita: options.krita });
    const { stage, opened } = await openExpressionStage('step03_binding', document, { canvas, layers });
    const template = seedExpressions(opened.base);
    const workspaces = await Promise.all(
      stage.writableForms.map(async group => [group, await readStepForm(task, step, group)] as const));
    const draft = structuredClone(template);
    for (const [group, form] of workspaces) if (form) draft.forms.set(group, form);
    const notesPath = join(stepDirectory(id), 'notes.md');
    const reportPath = join(stepDirectory(id), 'validation.json');
    const loadDraft = () => loadStepSnapshot(task, step, layers, { canvas, includeLocalForms: true });
    const writeValidation = async (snapshot: StepSnapshot) => {
      if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) throw Error(`${config.title}缺少 notes.md 制作记录`);
      const report = verifyBindingStep(snapshot);
      const errors = report.diagnostics.filter(item => item.severity === 'error');
      if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
      // 绑定步骤负责把替换图层挂到原部件同一上游变形器；验收步骤只读取该挂载。
      const mounted = structuredClone(snapshot);
      mountReplacements(mounted);
      let current = snapshot;
      if (!equalJson(snapshot.deformers.parents ?? {}, mounted.deformers.parents ?? {})) {
        opened.check(mounted);
        current = await opened.seedUpgrade(mounted);
      }
      await writeAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
      await snapshotFiles(task, stage, true);
      return current;
    };
    if (options.reuseFrom) {
      const reuse = await readReusableExpressions(task, taskDirectory(options.reuseFrom, root));
      const reused = structuredClone(template);
      reuse.apply(reused);
      // 已验收来源的姿势按历史拟合结果导入，仍核对目标归属与契约，但不以编辑网格的安全阈值拒绝。
      const importScope = expressionsEditScope(template, layerIds, { latticeChecks: false });
      importScope.assertEdit(reused);
      if (opened.check) opened.check(reused);
      const saved = await opened.seed(reused);
      importScope.assertEdit(saved);
      await writeAtomic(notesPath, '复用已验收表情，来源 ' + options.reuseFrom + '\n');
      await writeValidation(saved);
      summary = 'expressions/' + id + ' 已复用并通过验收';
      return;
    }
    const saved = await opened.seed(draft);
    const baseline = structuredClone(template);
    const assertEdit = (next: StepSnapshot) => {
      opened.check(next);
      const currentScope = expressionsEditScope(baseline, layerIds);
      currentScope.assertEdit(next);
    };
    assertEdit(saved);
    const knowledge = stepKnowledge(expressionsSection, id);
    const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
    const context: RigToolContext = {
      taskRoot: task, stepDir: step, kraPath: document, krita: options.krita, upstream: template,
      writableForms: stage.writableForms, assertEdit,
    };
    const observation = join(stepDirectory(id), 'observations');
    const provided = [
      createInspectRigTool(context), createEditDeformerTool(context), createEditFormTool(context),
      createInspectParametersTool(context), createViewRigTool(context), createBitmapTool(task, observation),
    ];
    if (options.resume) await clearStepSession(sectionDir, id, 'resume');
    if (!dependencies.agents) {
      await preflightAgentSteps(environment, [config.agent], { runsRoot: root, progress, env: environment.env });
    }
    const agentTask: AgentTask = {
      step: config.agent, name: config.title, cwd: sectionDir, outputDirectory: stepDirectory(id),
      outputSchema, tools: knowledge.tools('main', provided),
      prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }), paths),
    };
    const started = performance.now();
    await withStepSession(dependencies.agents ?? agents(), sectionDir, id, runner => checkedTurn({
      agents: runner, task: agentTask, records: join(stepDirectory(id), 'checks', 'binding'), signal: options.signal,
      check: async result => {
        checkResult(config.title, result);
        return asCheck('invalid-output', async () => {
          const snapshot = await loadDraft();
          assertEdit(snapshot);
          return await writeValidation(snapshot);
        });
      },
    }));
    progress(`expressions/${id} 已通过程序验收，${Math.round((performance.now() - started) / 1000)} 秒`);
    summary = `expressions/${id} 已完成：${config.title}`;
  };

  const runVerifyStep = async (id: string) => {
    const step = stepPath(id);
    const document = await expressionsDocument(task);
    if (!document) throw Error('缺少差分画稿，请先完成 step02_artwork');
    const { canvas, layers } = await loadRigMaterials(task, step, { kraPath: document, krita: options.krita });
    const { stage, opened } = await openExpressionStage('step04_verify', document, { canvas, layers });
    const draft = opened.base;
    attachReplacements(draft, { mount: false });
    const vtube = mergeVTubeParameters(draft.vtube as Record<string, unknown> | undefined, [
      ...expressionParameterSpecs.map(spec => spec.id),
      ...(draft.parameters.parameters.some(spec => spec.id === 'ParamTongue') ? ['ParamTongue'] : []),
    ]);
    draft.vtube = vtube.document as StepSnapshot['vtube'];
    // 验收步骤没有人工草稿；上游重建或中断半成品可重新生成自己的表与跟随组。
    const saved = await opened.seedUpgrade(draft);
    opened.check(saved);
    const catalogs = buildCatalogs(saved);
    await writeAtomic(join(stepDirectory(id), 'expressions.json'), JSON.stringify(catalogs.expressions, null, 2) + '\n');
    if (!(await readFile(join(stepDirectory(id), 'notes.md'), 'utf8').catch(() => '')).trim()) {
      await writeAtomic(join(stepDirectory(id), 'notes.md'),
        '# 表情目录\n\n由参数组合生成；可用性按当前快照的绑定姿势判定。不可用项在 validation.json 登记。\n');
    }
    const report = verifyExpressions(saved, catalogs.expressions);
    if (vtube.conflicts.length) {
      report.diagnostics.push(...vtube.conflicts.map(message =>
        ({ severity: 'warning' as const, code: 'VTUBE_MAPPING_CONFLICT', message })));
    }
    await writeAtomic(join(stepDirectory(id), 'expressions-overview.svg'), overviewSvg(catalogs.expressions));
    const context = { taskRoot: task, stepDir: step, kraPath: document, krita: options.krita };
    try {
      const shadows = (await expressionsShadowBindings(task)) ?? await readShadowBindingsSafe(task);
      await (dependencies.gallery ?? renderGallery)(context, catalogs.expressions, stepDirectory(id),
        options.signal ?? new AbortController().signal, shadows);
    } catch (error) {
      report.diagnostics.push({ severity: 'error', code: 'GALLERY_FAILED', message: (error as Error).message });
    }
    await writeAtomic(join(stepDirectory(id), 'validation.json'),
      JSON.stringify({ ...report, overviewPng: posix.join(stepPath(id), 'expressions-overview.png') }, null, 2) + '\n');
    const errors = report.diagnostics.filter(item => item.severity === 'error');
    if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
    await snapshotFiles(task, stage, true);
    await checkDeliveries(task, stepPath(id), id);
    const runtime = await readExpressionsRuntime(task, saved);
    summary = `expressions/step04_verify 已完成：表情 ${report.expressions?.available}/${report.expressions?.total}`
      + (runtime.runtime ? `，运行包 ${Object.keys(runtime.runtime.files).length} 个文件` : '');
  };

  const plan = await runSection({
    directory: sectionDir, steps: stepSpecs, range, dryRun: options.dryRun, signal: options.signal, progress,
    async step(step, status): Promise<(() => Promise<void>) | undefined> {
      if (status === 'completed') {
        await checkDeliveries(task, stepPath(step.id), step.id);
        return undefined;
      }
      const id = step.id;
      if (options.dryRun) return async () => { summary = `[dry-run] expressions/${id}`; };

      if (id === 'step01_preparation') {
        return async () => {
          if (dependencies.upstream) upstreamChoice ??= await dependencies.upstream(task);
          const facial = dependencies.upstream ? undefined : await acceptedFacial();
          upstreamChoice ??= facial!.step;
          await (dependencies.prepare ?? prepareExpressions)(task, stepPath(id), upstreamChoice, {
            krita: options.krita, materialBounds: options.materialBounds ?? Boolean(options.krita),
            facial,
          });
          await writeAtomic(join(stepDirectory(id), 'notes.md'),
            `# 表情差分准备\n\n已继承五官验收快照，登记 ${expressionParameterSpecs.length} 个表情参数、来源与候选素材；`
            + '表情绑定与可编辑关键形由 step03_binding 创建并拥有，吐舌沿用五官 ParamTongue 联合关键形。候选素材见 expressions_parts_manifest.json。\n');
          await checkDeliveries(task, stepPath(id), id);
          summary = 'expressions/step01_preparation 已完成：表情参数与素材候选';
        };
      }

      if (id === 'step02_artwork') {
        return async () => {
          await runArtworkStep(id, agentSteps[id]!);
          await checkDeliveries(task, stepPath(id), id);
        };
      }

      if (id === 'step03_binding') {
        return async () => {
          await runBindingStep(id, agentSteps[id]!);
          await checkDeliveries(task, stepPath(id), id);
        };
      }

      if (id === 'step04_verify') {
        return async () => { await runVerifyStep(id); };
      }
      throw Error(`未实现的表情差分步骤：${id}`);
    },
  });
  return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
}

/** 读取可选阴影表；普通任务缺少时返回 undefined。 */
async function readShadowBindingsSafe(taskRoot: string): Promise<unknown | undefined> {
  try {
    return await readShadowBindings(taskRoot);
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      name: { type: 'string' }, dir: { type: 'string' }, krita: { type: 'string' }, knowledge: { type: 'string' },
      'reuse-from': { type: 'string' },
      step: { type: 'string' }, 'from-step': { type: 'string' }, 'to-step': { type: 'string' },
      continue: { type: 'boolean' }, resume: { type: 'boolean' }, retry: { type: 'boolean' },
      'dry-run': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  if (values.continue && (values.resume || values.retry)) throw Error('--continue 不能与 --resume 或 --retry 一起使用');
  const controller = new AbortController();
  const stop = () => controller.abort(Error('表情差分流水线已暂停，草稿和轮次记录保留'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  runWorkflow({
    name: values.name, dir: values.dir, krita: values.krita, knowledge: values.knowledge,
    reuseFrom: values['reuse-from'],
    step: values.step, selection: { fromStep: values['from-step'], toStep: values['to-step'] },
    materialBounds: true, dryRun: values['dry-run'], resume: values.resume, retry: values.retry,
    signal: controller.signal, progress: message => console.log(message),
  }).then(value => { if (value) console.log(value); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; })
    .finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
}
