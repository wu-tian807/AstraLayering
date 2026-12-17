import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection, requireStepInputs } from '../shared/step-section.ts';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { stepKnowledge, selectKnowledge } from '../shared/knowledge.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { createUpscaleImageTool } from '../shared/tools/upscale_image/index.ts';
import {
createInspectRigTool, createEditDeformerTool, createEditParameterTool, createEditFormTool, createInspectParametersTool, createInspectPhysicsTool, createViewRigTool, createEditVTubeTool, createEditExpressionTool, type RigToolContext,
} from '../shared/tools/rig.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { prepareEyePhysics } from './eye-physics.ts';
import { prepareFacialVtube } from './facial-vtube.ts';
import { prepareFacialExpressions } from './expressions.ts';
import { saveStepSnapshot } from '../shared/deformer/snapshot.js';
import {
facialScope, facialRigSection, facialRigSteps,
seedFacialBrows, seedFacialEyes, seedFacialMouth, type FacialRigStage,
} from '../shared/facial-rig.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import type { AgentStep } from '../shared/agents/models.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
import { withArtwork } from '../nine-axis/finishing-step.ts';
import { discoverFacialUpstream, readFacialModel, prepareFacialArtwork, finalizeFacialArtwork, type FacialPartsManifest } from './preparation.ts';
import { modelAction, modelSection } from '../workflow/model-section.ts';
import { modelInputs } from '../workflow/model-files.ts';
import { runModelTurn, modelWorkspace, completedRounds } from '../shared/agents/model-turn.ts';
import { stepExpressionFiles } from '../shared/deformer/snapshot.js';
import { facialFormGroups } from '../shared/facial-rig.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';

export const help = `facial-rig — 五官绑定
pnpm facial-rig --name <任务名> [--dir <绝对运行根目录>] [--krita <可执行文件>] [--knowledge <先验知识目录>]
  [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--continue | --resume | --retry] [--to-eye-round <initial|smile|gaze>] [--dry-run]
step01_artwork：继承上游九轴轻量表，复制上游最新 KRA 与 shadows.json，由 Krita agent 审计眼/眉/嘴基础部件、嘴唇内部构型与睫毛投影，并按需补绘（不新增五官参数）。
step02_clean-overlays：继承 step01_artwork 轻量表与画稿，由 Krita agent 关掉非基础特殊表情图案（星星眼、流汗、脸红等）的默认显隐开关（不新增五官参数）。
step03_mouth：继承 step02_clean-overlays 画稿与累计模型，制作 4×4 精细二维嘴形（ParamMouthForm × ParamMouthOpenY，不写 vtube.json）。
step04_brows：继承 step03_mouth 累计模型，制作左右眉六轴（ParamBrowLY/RY、Angle、Form，不写 vtube.json）。
step05_eye-detail：继承 step04_brows 累计模型，对眼珠按角色画风做晶体精修与细节分层（不新增参数）。
step06_eyes：继承 step05_eye-detail 画稿与累计模型，3 轮制作左右眼睁闭弧线、笑眼二维与视线二维（不写 vtube.json）。
step07_eye-physics：继承 step06_eyes 累计模型，制作上眼睑/真睫毛与眼内光影的果冻与晶体液体物理（支持 opacity 明灭，不改上游物理与几何）。
step08_facial-vtube：继承 step07_eye-physics 累计模型与上游头身映射，为可控五官参数校准 VTube Studio 面捕映射（vtube.json）。
step09_expressions：继承 step08_facial-vtube 累计模型，基于可控五官参数制作 12 项基础 Cubism 表情预设（expressions.json 与 expressions/*.exp3.json）。
`;

const agentSteps: Partial<Record<string, { agent: AgentStep; stage: FacialRigStage; title: string }>> = {
  step03_mouth: { agent: 'facial_rig_mouth', stage: 'mouth', title: '嘴部绑定' },
  step04_brows: { agent: 'facial_rig_brows', stage: 'brows', title: '眉毛绑定' },
  step06_eyes: { agent: 'facial_rig_eyes', stage: 'eyes', title: '眼部绑定' },
};

export type FacialRigOptions = {
  name: string;
  dir?: string;
  krita?: string;
  knowledge?: string;
  step?: string;
  selection?: StepSelection;
  dryRun?: boolean;
  continue?: boolean;
  resume?: boolean;
  retry?: boolean;
  toEyeRound?: string;
  materialBounds?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;

export type FacialRigDependencies = {
  environment?: WorkflowEnvironment;
  agents?: Agents;
  upstream?: typeof discoverFacialUpstream;
};

const artworkRoles = {
  step01_artwork: ['facial_rig_artwork', '五官画稿补全'],
  'step02_clean-overlays': ['facial_rig_clean_overlays', '隐藏非基础表情图案'],
  'step05_eye-detail': ['facial_rig_eye_detail', '眼部晶体精修与细节分层'],
} as const;
const key = (id: string) => facialRigSection + '/' + id;
const manifest = 'facial_parts_manifest.json';
const tables = ['deformers.json', 'parameters.json'];

function deliveries(id: string) {
  if (Object.hasOwn(artworkRoles, id)) return [...tables, 'character.kra', manifest];
  if (id === 'step07_eye-physics') return [...tables, 'physics.json', 'forms/' + facialFormGroups.eyePhysics + '.json'];
  if (id === 'step08_facial-vtube') return [...tables, 'vtube.json'];
  if (id === 'step09_expressions') return [...tables, 'expressions.json'];
  const stage = id === 'step03_mouth' ? 'mouth' : id === 'step04_brows' ? 'brows' : 'eyes';
  return [...tables, ...facialScope(stage).forms.map(group => 'forms/' + group + '.json')];
}

export async function runWorkflow(options: FacialRigOptions, dependencies: FacialRigDependencies = {}): Promise<string> {
  if (options.knowledge) selectKnowledge(options.knowledge);
  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root), sectionDir = join(task, 'facial-rig');
  const range = options.step && resolveStepRange(facialRigSteps, { fromStep: options.step, toStep: options.step });
  return modelSection(task, { ...options, key: range ? key(facialRigSteps[range.from - 1]) : undefined, recovery: modelAction(options) },
    () => runFacialSection(task, root, sectionDir, options, dependencies));
}

async function runFacialSection(task: string, root: string, sectionDir: string, options: FacialRigOptions,
  dependencies: FacialRigDependencies): Promise<string> {
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;
  const range = resolveStepRange(facialRigSteps, selection);
  const modernEyeRounds = ['initial', 'smile', 'gaze'] as const;
  const eyeLimit = options.toEyeRound === undefined ? undefined
    : range?.from === 6 && range.to === 6
      ? modernEyeRounds.indexOf(options.toEyeRound as typeof modernEyeRounds[number]) + 1
      : 0;
  if (eyeLimit !== undefined && !eyeLimit) {
    throw Error('--to-eye-round 需配合 --step step06_eyes（initial/smile/gaze）');
  }
  let partialEyeStep = false;
  const progress = options.progress ?? (() => {});
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const upstream = options.dryRun ? '' : await (dependencies.upstream ?? discoverFacialUpstream)(task);
  const steps = facialRigSteps.map((id, index) => {
    const parent = index ? key(facialRigSteps[index - 1]) : upstream;
    const files = deliveries(id);
    return { number: index + 1, id, sources: [parent], inputs: async () => [
      ...await modelInputs(task, parent), ...index ? [{ path: manifest, source: parent }] : []],
      optionalOutputs: [...files, ...Object.hasOwn(artworkRoles, id) ? ['shadows.json'] : []],
      outputs: id === 'step09_expressions' ? async () => [...new Set([...files, ...await stepExpressionFiles(task, '.')])] : files };
  });
  const rigOptions = { krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
    materialBounds: options.materialBounds, injectedAgents: !!dependencies.agents };
  let pool: Agents | undefined = dependencies.agents;
  const agents = () => pool ??= new AgentDispatcher({ environment, cwd: sectionDir, logDirectory: join(task, 'agents'), progress, agentConcurrency: 1 });
  let summary = 'facial-rig：所选步骤均已完成';
  const plan = await runSection({
    directory: sectionDir, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
    async finished() { return !partialEyeStep; },
    async step({ id, directory }, status) {
      if (status === 'completed') {
        if (!options.dryRun) await requireStepInputs(key(id), task, deliveries(id));
        return;
      }
      if (options.dryRun) return async () => { summary = '[dry-run] ' + key(id); };
      return async () => {
        const output = await modelWorkspace(directory);
        const knowledge = stepKnowledge(facialRigSection, id);
        const bitmap = () => createBitmapTool(task, join(output, 'observations'));
        const parent = steps.find(step => step.id === id)!.sources[0];
        const preflight = async (role: AgentStep) => {
          if (!dependencies.agents) await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
        };
        const turn = (step: AgentStep, name: string, tools: FunctionTool[], verify: () => Promise<void>,
          round?: ReturnType<typeof knowledge.rounds>[number], shell = false) =>
          runModelTurn(agents(), { step, name, tools: knowledge.tools('main', tools), cwd: sectionDir,
            outputDirectory: output, shell, prompt: knowledge.render('main', {}, { taskRoot: task, round }).trim() },
          verify, options.signal, round?.id);
        const artwork = artworkRoles[id as keyof typeof artworkRoles];
        const config = agentSteps[id];
        if (artwork) {
          const [role, title] = artwork;
          const edit = id !== 'step02_clean-overlays';
          const { snapshot: initial } = await prepareFacialArtwork(task, key(id), parent);
          const original = new Set(initial.layers.map(layer => layer.uuid));
          await withArtwork({ root, task, directory: sectionDir, environment, progress, role, injected: !!dependencies.agents,
            krita: rigOptions.krita, signal: options.signal }, async (instance, exporter) => {
            const context = { taskRoot: task, stepDir: task, previewDir: output, exporter, writableForms: [] };
            await turn(role, title, [createKritaTool(instance, task), bitmap(),
              ...id === 'step05_eye-detail' ? [createUpscaleImageTool()] : [],
              ...edit ? [createInspectRigTool(context), createInspectParametersTool(context),
                createEditDeformerTool(context), createViewRigTool(context)] : []], async () => {
              const { snapshot } = await finalizeFacialArtwork(task, key(id), parent);
              if (!edit || !initial.deformers.deformers.length) return;
              const parents = snapshot.deformers.parents ?? {};
              const available = new Set(snapshot.deformers.deformers.map(node => node.id));
              const missing = snapshot.layers.filter(layer => layer.nodeType === 'paintlayer' && layer.effectiveVisible
                && !original.has(layer.uuid) && !available.has(parents[layer.uuid]));
              if (missing.length) throw Error('以下新建可见图层尚未挂入父变形器：' + missing.map(layer => `${layer.name} (${layer.uuid})`).join('、'));
            }, undefined, true);
          });
        } else if (config || id === 'step07_eye-physics') {
          const role = config?.agent ?? 'facial_rig_eye_physics';
          await preflight(role);
          const rounds = knowledge.rounds('main'), eyes = id === 'step06_eyes';
          if (eyes && rounds.map(round => round.id).join() !== modernEyeRounds.join()) throw Error('眼部轮次顺序不完整');
          const selected = eyes && eyeLimit ? rounds.slice(0, eyeLimit) : rounds;
          const completed = completedRounds(rounds.map(round => round.id));
          partialEyeStep = eyes && Math.max(completed.length, selected.length) < rounds.length;
          let tools: FunctionTool[], verify: () => Promise<void>;
          if (config) {
            const stage = id === 'step03_mouth' ? 'mouth' : id === 'step04_brows' ? 'brows' : 'eyes';
            const { params, forms } = facialScope(stage);
            const seed = { mouth: seedFacialMouth, brows: seedFacialBrows, eyes: seedFacialEyes }[stage];
            const model = seed(await readFacialModel(task, rigOptions));
            await saveStepSnapshot(task, '.', model, { writableForms: forms, writableAnimations: [], writableExpressions: [] });
            const context: RigToolContext = { taskRoot: task, stepDir: task, previewDir: output, krita: rigOptions.krita,
              writableForms: forms, editableParameters: params };
            tools = [createInspectRigTool(context), createEditDeformerTool(context), createEditParameterTool(context), bitmap(),
              createEditFormTool(context), createInspectParametersTool(context), createViewRigTool(context)];
            verify = async () => {
              const snapshot = await readFacialModel(task);
              const authoredPoses = snapshot.parameters.bindings.filter(b => forms.includes(b.source))
                .flatMap(b => Object.values(b.keyforms).filter(name => Object.keys(snapshot.forms.get(b.source)?.poses[name] ?? {}).length));
              if (!authoredPoses.length) throw Error(config.title + '尚未写入任何关键形');
              await writeAtomic(join(output, 'validation.json'), JSON.stringify({ stage, authoredPoses }, null, 2) + '\n');
            };
          } else {
            const data: FacialPartsManifest = JSON.parse(await readFile(join(task, manifest), 'utf8'));
            const prepared = await prepareEyePhysics(task, key(id), parent, { ...rigOptions, manifest: data });
            const { context, project } = prepared;
            context.previewDir = output;
            tools = [createInspectPhysicsTool(context), createEditPhysicsTool(context), createEditParameterTool(context),
              createEditFormTool(context, project), createInspectRigTool(context), createInspectParametersTool(context),
              createViewRigTool(context, { editablePhysics: context.source }), bitmap()];
            verify = prepared.verify;
          }
          for (const round of selected.slice(completed.length)) {
            const name = (config?.title ?? '眼部果冻与光效物理') + (rounds.length > 1 ? ' · ' + round.id : '');
            await turn(role, name, tools, verify, round);
          }
          if (completed.length >= selected.length) await verify();
        } else {
          const vtube = id === 'step08_facial-vtube';
          const role = vtube ? 'facial_rig_vtube' : 'facial_rig_expressions';
          await preflight(role);
          const prepared = await (vtube ? prepareFacialVtube : prepareFacialExpressions)(task, key(id), parent, rigOptions);
          const { context } = prepared;
          context.previewDir = output;
          const edit = 'allowedOutputs' in prepared ? createEditVTubeTool(context, { allowedOutputs: prepared.allowedOutputs })
            : createEditExpressionTool(context, { allowedParameters: prepared.allowedParameters });
          await turn(role, vtube ? '五官面捕映射' : '基础表情预设', [createInspectRigTool(context),
            createInspectParametersTool(context), createInspectPhysicsTool(context), edit, createViewRigTool(context), bitmap()], prepared.verify);
        }
        summary = key(id) + (partialEyeStep ? ' 已保存眼部轮次，等待继续' : ' 已完成');
        progress(summary);
      };
    },
  });
  return range && !options.dryRun ? summary + '\n' + rangeSummary(plan) : summary;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      name: { type: 'string' }, dir: { type: 'string' }, krita: { type: 'string' }, knowledge: { type: 'string' },
      step: { type: 'string' }, 'from-step': { type: 'string' }, 'to-step': { type: 'string' },
      continue: { type: 'boolean' }, resume: { type: 'boolean' },
      retry: { type: 'boolean' },
      'to-eye-round': { type: 'string' },
      'dry-run': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  const controller = new AbortController();
  const stop = () => controller.abort(Error('五官流水线已暂停，草稿和轮次记录保留'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  runWorkflow({
    name: values.name, dir: values.dir, krita: values.krita, knowledge: values.knowledge,
    step: values.step,
    selection: { fromStep: values['from-step'], toStep: values['to-step'] },
    materialBounds: true,
    dryRun: values['dry-run'], continue: values.continue, resume: values.resume, retry: values.retry, toEyeRound: values['to-eye-round'], signal: controller.signal,
    progress: message => console.log(message),
  }).then(summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; })
    .finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
}
