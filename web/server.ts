import { readDeliveredFile } from '../.agents/skills/live2d-maker/workflow/model-files.ts';
import { createServer, type IncomingMessage } from 'node:http';
import { open, readFile, readdir, mkdir, mkdtemp, lstat, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, extname, resolve, join, isAbsolute, dirname } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { sectionSize, sectionSizeForLongEdge } from '../.agents/skills/live2d-maker/shared/section-size.ts';
import { parseClothingMode } from '../.agents/skills/live2d-maker/shared/part/dressup.ts';
import { referencePath } from '../.agents/skills/live2d-maker/shadow/preparation.ts';
import { encodePng } from '../.agents/skills/live2d-maker/shared/png.ts';
import { runsDirectory, workflowsDirectory } from '../.agents/skills/live2d-maker/shared/paths.ts';
import { previewTextureLayout } from '../.agents/skills/live2d-maker/shared/deformer/material-layout.ts';
import { deformerBrowserModules, threeBrowserModules } from '../.agents/skills/live2d-maker/shared/deformer/browser-modules.ts';
import { modelSectionViews, sectionVideo } from '../.agents/skills/live2d-maker/shared/model-sections.ts';
import { sectionIds } from '../.agents/skills/live2d-maker/shared/workflow-graph.ts';
import { visibleTaskFile } from '../.agents/skills/live2d-maker/shared/run-layout.ts';
import { acquireProductionLock, assertProductionModel, configureRun, directoryFor, readRun, saveRun, selectedSections, sectionId, registeredSectionId, observeRun, taskExecutionRoute, taskKrita, taskPreparationRoute, type TaskOptions } from '../.agents/skills/live2d-maker/workflow/state.ts';
import { applyStepAction, applyTaskAction, validStepId } from '../.agents/skills/live2d-maker/workflow/step-actions.ts';
import { configAPI, configRaw, mediaTypes, streamMediaFile } from './config.ts';
import { createEnvironmentConfig, EnvironmentConflict } from './environment-config.ts';
import { atomicJSON, artifactExtensions, browse, inside, safePath, streamFile } from './files.ts';
import { createSoftwareScan } from './software-scan.ts';
import { snapshot, summary } from './snapshot.ts';
import { SVGThumbnails } from './svg-thumbnail.ts';
import { KRAPreviews } from './kra-preview.ts';
import { launch } from './worker.ts';
import { requestTaskStop } from '../.agents/skills/live2d-maker/workflow/control.ts';
import { KritaUnavailable, preflightKrita, workflowKrita, type KritaCheck } from '../.agents/skills/live2d-maker/workflow/krita.ts';
import { MissingDependencyError } from '../.agents/skills/live2d-maker/shared/missing-dependency.ts';
import { checkKnowledge, defaultKnowledgeDirectory } from '../.agents/skills/live2d-maker/shared/knowledge.ts';
import { preflightTaskInputs } from '../.agents/skills/live2d-maker/workflow/preflight-inputs.ts';
import { exportCompletedRun } from '../.agents/skills/live2d-maker/workflow/export.ts';
import { buildCubism, CubismPolicyError, cubismChoices, inspectCubism } from '../.agents/skills/live2d-maker/cubism-export/export-cubism.ts';
import { LayerCompositor } from './layer-compositor.ts';
import { artifactVersion, isStudioPath, studioProject, studioFile } from './studio-project.ts';
import { createCoreLocator, Moc3Sessions } from './moc3.ts';
import { RigMaterials, type RigLayerExporter } from './rig-materials.ts';
import { studioCatalog, studioAsset, studioReviews, saveStudioReview } from './studio.ts';
import { createUpdateCheck } from './update-check.ts';
import { installedVersion } from '../.agents/skills/live2d-maker/shared/version.ts';
import { projectDisplayName, saveProjectDisplayName, validateDisplayName } from './project-metadata.ts';
import { createUpscaleEnvironmentCheck, type UpscaleEnvironmentCheck } from '../.agents/skills/live2d-maker/shared/upscale-environment.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const maxBytes = 32 * 1024 * 1024;
async function body(request: IncomingMessage) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('请求必须使用 application/json');
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('上传图片最大 20 MB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function options(value: any, dir: string): TaskOptions {
  const result: TaskOptions = { name: value.name, dir };
  directoryFor(result);
  for (const key of ['krita', 'image', 'knowledge'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string') throw new Error(key + ' 必须是路径');
      if (value[key].trim() || key === 'knowledge' || key === 'krita') result[key] = value[key].trim();
    }
  }
  if (value.from) result.from = sectionId(value.from);
  if (value.to) result.to = sectionId(value.to);
  if (result.from || result.to) selectedSections(result.from ?? sectionIds[0], result.to ?? sectionIds.at(-1)!);
  if (value.clothingMode !== undefined) result.clothingMode = parseClothingMode(value.clothingMode);
  if (value.normalDepth !== undefined) {
    if (typeof value.normalDepth !== 'boolean') throw new Error('normalDepth 必须是布尔值');
    result.normalDepth = value.normalDepth;
  }
  if (value.size !== undefined && value.size !== 'follow') result.size = sectionSize(value.size);
  if (value.standard !== undefined) {
    if (typeof value.standard !== 'boolean') throw new Error('standard 必须是布尔值');
    result.standard = value.standard;
  }
  if (value.live !== undefined) {
    if (typeof value.live !== 'boolean') throw new Error('live 必须是布尔值');
    result.live = value.live;
  }
  if (value.jobs !== undefined) {
    if (!Number.isSafeInteger(value.jobs) || value.jobs < 1) throw new Error('jobs 必须是正整数');
    result.jobs = value.jobs;
  }
  return result;
}

function sizeFromImage({ width, height }: { width?: number; height?: number }) {
  if (!width || !height) throw new Error('无法读取输入图尺寸。');
  return sectionSizeForLongEdge(Math.max(width, height));
}

// Global web settings supply defaults for new tasks.
type Settings = { directory: string; krita?: string; cubismCore?: string; knowledge?: string };
export async function createWorkbench({ settingsPath = join(root, '.web/settings.json'), defaultDir = runsDirectory,
  start = launch, environment = createEnvironmentConfig(), kritaCheck = workflowKrita,
  upscale = createUpscaleEnvironmentCheck(),
  preflight = async (options: TaskOptions, retry = false) => {
    await preflightKrita(options, kritaCheck);
    await preflightTaskInputs(options, undefined, { retryVideo: retry ? 'task' : undefined });
  },
  kritaScan = createSoftwareScan('krita'),
  cubismCoreScan = createSoftwareScan('cubism-core'), coreLocator = createCoreLocator(),
  rigExporter,
  updates = createUpdateCheck({ cachePath: join(dirname(settingsPath), 'update-check.json') }) }: {
  settingsPath?: string; defaultDir?: string; start?: typeof launch; environment?: ReturnType<typeof createEnvironmentConfig>;
  kritaCheck?: KritaCheck; preflight?: (options: TaskOptions, retry?: boolean) => Promise<unknown>;
  kritaScan?: ReturnType<typeof createSoftwareScan>;
  cubismCoreScan?: ReturnType<typeof createSoftwareScan>; coreLocator?: ReturnType<typeof createCoreLocator>;
  rigExporter?: RigLayerExporter;
  upscale?: UpscaleEnvironmentCheck;
  updates?: ReturnType<typeof createUpdateCheck> } = {}) {
  const scans = new Map([['/api/krita-scan', kritaScan], ['/api/cubism-core-scan', cubismCoreScan]]);
  async function validateDir(path: string) {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('运行目录必须是绝对路径');
    await mkdir(path, { recursive: true });
    const directory = await realpath(path), skill = await realpath(workflowsDirectory);
    if (inside(skill, directory)) throw new Error('运行目录不能位于 skill 内');
    return directory;
  }
  async function validateKrita(path: string) {
    if (!isAbsolute(path)) throw new Error('Krita 路径必须是绝对路径');
    // A missing Xvfb is not the path's fault; the run reports it.
    try { await kritaCheck(path); } catch (error) { if (!(error instanceof MissingDependencyError)) throw error; }
    return resolve(path);
  }
  async function validateKnowledge(path: string) {
    if (!isAbsolute(path)) throw new Error('先验知识目录必须是绝对路径');
    const directory = await realpath(path).catch(() => { throw new Error('先验知识目录不存在：' + path); });
    checkKnowledge(directory);
    return directory;
  }
  // An empty string clears an optional field; an absent one keeps it.
  async function validateSettings(value: any, previous?: Settings): Promise<Settings> {
    const next: Settings = { directory: await validateDir(value.directory) };
    for (const [key, validate] of [['krita', validateKrita], ['knowledge', validateKnowledge], ['cubismCore', coreLocator.selected]] as const) {
      const given = value[key];
      if (given === undefined) { if (previous?.[key]) next[key] = previous[key]; continue; }
      if (typeof given !== 'string') throw new Error(key + ' 必须是路径');
      if (given.trim()) next[key] = await validate(given.trim());
    }
    return next;
  }
  const defaults = { directory: await validateDir(defaultDir), knowledge: defaultKnowledgeDirectory };
  let settings: Settings = { directory: defaults.directory };
  try {
    // Recorded Krita and knowledge are checked again when a task starts; obsolete keys such as ffmpeg are ignored.
    const saved = JSON.parse(await readFile(settingsPath, 'utf8'));
    settings = { directory: await validateDir(saved.directory),
      ...(typeof saved.krita === 'string' && saved.krita ? { krita: saved.krita } : {}),
      ...(typeof saved.cubismCore === 'string' && saved.cubismCore ? { cubismCore: saved.cubismCore } : {}),
      ...(typeof saved.knowledge === 'string' && saved.knowledge ? { knowledge: saved.knowledge } : {}) };
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const kritaRefused = (error: KritaUnavailable) =>
    ({ error: error.reason + '\n请在「全局设置」中选择可用的 Krita 可执行文件。', krita: { path: error.path ?? null } });
  const starts = new Set<string>();
  async function task(name: string, dir = settings.directory) {
    const path = directoryFor({ name, dir });
    if (!(await lstat(path)).isDirectory()) throw new Error('任务必须是运行目录下的普通文件夹');
    await safePath(dir, name);
    return path;
  }
  // The studio opens a whole task folder: one under the run directory, or one imported from
  // elsewhere on the server, which must be a task (it has run.json).
  async function studioFolder(folder: string) {
    if (!isAbsolute(folder)) throw new Error('项目文件夹必须是绝对路径');
    const info = await lstat(resolve(folder)).catch(() => { throw new Error('项目文件夹不存在：' + folder); });
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('请选择项目文件夹（不能是文件或符号链接）');
    const directory = await realpath(folder), name = basename(directory), dir = dirname(directory);
    if (dir === settings.directory) { await task(name, dir); return { directory, name, dir }; }
    directoryFor({ name, dir });
    // Only marks it as a task; the studio reads fixed outputs, whatever the run's layout version.
    if (!(await lstat(join(directory, 'run.json')).catch(() => undefined))?.isFile()) throw new Error('不是 AstraLayering 任务文件夹（缺少 run.json）：' + directory);
    return { directory, name, dir };
  }
  // The studio lists task folders (with run.json) under a base folder the browser chose,
  // or under the run directory by default. A base that is gone answers 404, so the
  // browser drops its stored choice and falls back to the default.
  async function studioProjects(base: string | null) {
    const folder = base || settings.directory;
    if (!isAbsolute(folder)) throw new Error('基准文件夹必须是绝对路径');
    const info = await lstat(resolve(folder)).catch(() => undefined);
    if (!info?.isDirectory() || info.isSymbolicLink()) return;
    const directory = await realpath(folder), projects = [];
    for (const entry of (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
      const project = join(directory, entry.name);
      if (!(await lstat(join(project, 'run.json')).catch(() => undefined))?.isFile()) continue;
      projects.push({ name: entry.name, folder: project, displayName: await projectDisplayName(project, entry.name).catch(() => entry.name) });
    }
    return { directory, default: settings.directory, projects };
  }
  const studioKrita = () => settings.krita;
  const compositor = new LayerCompositor(studioKrita);
  const thumbnails = new SVGThumbnails();
  const kraPreviews = new KRAPreviews();
  const rigMaterials = new RigMaterials(studioKrita, rigExporter);
  // Serialize automatic cache updates with manual saves, including changes
  // to other settings made during discovery.
  let writing = Promise.resolve();
  function saveSettings(update: () => Promise<Settings>) {
    const save = writing.then(async () => {
      const next = await update();
      if (next !== settings) { await atomicJSON(settingsPath, next); settings = next; }
    });
    writing = save.catch(() => {});
    return save;
  }
  async function locateCore() {
    const saved = settings.cubismCore;
    const path = await coreLocator.find(saved);
    if (path && path !== saved) {
      await saveSettings(async () => settings.cubismCore === saved ? { ...settings, cubismCore: path } : settings);
    }
    return settings.cubismCore === saved ? path : settings.cubismCore;
  }
  const moc3 = new Moc3Sessions();
  const rigSnapshotJson = new WeakMap<object, Buffer>();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost'), path = url.pathname;
    const requestDir = settings.directory;
    const local = ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (value: unknown, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };
    try {
      if (request.method !== 'GET' && request.method !== 'POST') { json({ error: 'Method not allowed' }, 405); return; }
      if (request.method === 'POST') {
        // Same-origin browser operations; deployment access scope is owned by the host.
        const origin = request.headers.origin;
        if ((origin && new URL(origin).host !== request.headers.host) || request.headers['sec-fetch-site'] === 'cross-site') {
          json({ error: '不接受跨站运行操作' }, 403); return;
        }
        if (path.startsWith('/api/studio/moc3/')) {
          if (!local) {
            json({ error: 'MOC3 对照仅限本机' }, 403); return;
          }
          if (path === '/api/studio/moc3/open') {
            const data = await moc3.open(request, locateCore);
            if (response.destroyed) { moc3.close(data.session); return; }
            response.once('close', () => { if (!response.writableFinished) moc3.close(data.session); });
            json(data, 201); return;
          }
          const { session, params, parts } = await body(request);
          if (path === '/api/studio/moc3/locate') { json({ available: Boolean(await locateCore()) }); return; }
          if (path === '/api/studio/moc3/close') { moc3.close(session); json({}); return; }
          if (path === '/api/studio/moc3/frame') {
            const data = await moc3.frame(session, params, parts);
            response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            response.end(data); return;
          }
          json({ error: 'Not found' }, 404); return;
        }
        if (path.startsWith('/api/studio/layers/')) {
          if (path === '/api/studio/layers/open') {
            const opening = new AbortController();
            const cancel = () => opening.abort(new Error('已取消打开图层'));
            response.once('close', cancel);
            const document = await compositor.create(request, url.searchParams.get('format') ?? '', opening.signal)
              .finally(() => response.off('close', cancel));
            if (response.destroyed) { await compositor.closeDocument(document.session); return; }
            response.once('close', () => {
              if (!response.writableFinished) void compositor.closeDocument(document.session).catch(() => {});
            });
            json(document, 201); return;
          }
          const value = await body(request);
          if (path.endsWith('/edit')) json(await compositor.edit(value));
          else if (path.endsWith('/preview')) {
            const png = await compositor.preview(value);
            response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
            response.end(png);
          }
          else if (path.endsWith('/surfaces')) json(await compositor.surfaces(value));
          else if (path.endsWith('/export')) json(await compositor.export(value));
          else if (path.endsWith('/close')) json(await compositor.closeDocument(value.session));
          else json({ error: 'Not found' }, 404);
          return;
        }
        if (path.startsWith('/api/studio/rig/')) { json({ error: 'Not found' }, 404); return; }
        const value = await body(request);
        if (value.dir !== requestDir) { json({ error: '追踪目录已改变' }, 409); return; }
        if (path === '/api/config/environment' || path === '/api/config/environment/preview') {
          try { json(await (path.endsWith('/preview') ? environment.preview(value) : environment.save(value))); }
          catch (error) { if (error instanceof EnvironmentConflict) json({ error: error.message }, 409); else throw error; }
          return;
        }
        if (path === '/api/settings') {
          if (!local && value.cubismCore !== undefined) {
            if (value.cubismCore !== (settings.cubismCore ?? '')) { json({ error: 'Cubism Core 设置仅限本机' }, 403); return; }
            delete value.cubismCore;
          }
          await saveSettings(() => validateSettings(value, settings));
          json({ ...settings, defaults }); return;
        }
        const scan = scans.get(path);
        if (scan) {
          if (value.action === 'start') json(scan.start());
          else if (value.action === 'stop') json(scan.stop());
          else json({ error: '未知的扫描操作' }, 400);
          return;
        }
        if (path === '/api/studio/review') { json(await saveStudioReview(root, dirname(settingsPath), value), 201); return; }
        if (!['/api/tasks', '/api/project-name', '/api/task-options', '/api/start', '/api/task-action', '/api/step-action', '/api/stop'].includes(path)) {
          json({ error: 'Not found' }, 404); return;
        }
        const opts = options(value, requestDir), directory = directoryFor(opts), followSize = value.size === 'follow';
        if (path === '/api/tasks') {
          taskPreparationRoute(opts);
          if (followSize || (opts.size !== undefined && opts.size !== sectionSize())) {
            const availability = await upscale();
            if (!availability.supported) { json({ error: availability.reason + ' 当前只能选择 1K。' }, 409); return; }
          }
          // Global settings are defaults for a new task. Existing tasks own their options.
          if (!opts.krita && settings.krita) opts.krita = settings.krita;
          const displayName = validateDisplayName(value.displayName ?? '');
          if (opts.knowledge === undefined && settings.knowledge) opts.knowledge = settings.knowledge;
          // A route with Krita steps is refused before anything is created.
          try { await preflight(opts); }
          catch (error) { if (error instanceof KritaUnavailable) { json(kritaRefused(error), 409); return; } throw error; }
          // Exclusive creation prevents changing the original of an existing named task.
          await mkdir(directory);
          let committed = false;
          try {
            let input: Buffer | string;
            if (value.upload) {
              if (typeof value.upload !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.upload)) throw new Error('无效的图片数据');
              input = Buffer.from(value.upload, 'base64');
              if (!input.length || input.length > 20 * 1024 * 1024) throw new Error('上传图片最大 20 MB');
            } else {
              if (!opts.image) throw new Error('新任务需要一张输入参考图');
              input = resolve(directory, opts.image);
            }
            const image = sharp(input);
            const meta = await image.metadata();
            if (!['png', 'jpeg', 'webp'].includes(meta.format) || (meta.pages ?? 1) > 1) throw new Error('请选择单张 PNG、JPG 或 WebP 图片');
            await image.resize(1, 1).raw().toBuffer();
            if (followSize) opts.size = sizeFromImage(meta);
            if (Buffer.isBuffer(input)) {
              await mkdir(join(directory, 'input'));
              await writeFile(join(directory, 'input/original.png'), await encodePng(input), { flag: 'wx', mode: 0o600 });
              delete opts.image;
            }
            const release = await acquireProductionLock(directory);
            try {
              await saveRun(directory, await configureRun(opts, directory));
              await saveProjectDisplayName(directory, displayName);
              committed = true;
            }
            finally { await release(); }
            json({ name: opts.name, directory }, 201);
          } finally { if (!committed) await rm(directory, { recursive: true, force: true }); }
          return;
        }
        await task(opts.name, requestDir);
        if (['/api/start', '/api/task-options', '/api/task-action', '/api/step-action'].includes(path)) {
          try { await assertProductionModel(directory); }
          catch (error) { json({ error: (error as Error).message }, 409); return; }
        }
        if (path === '/api/step-action') {
          const section = registeredSectionId(value.section), step = value.step;
          if (!validStepId(section, step)) throw new Error(`${section} 没有步骤 ${step}`);
          if (starts.has(directory)) { json({ error: '该任务正在启动，请等待启动结果' }, 409); return; }
          await safePath(directory, section + '/' + step).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          // Apply the targeted recovery under the task lock. Starting the next run is a separate request.
          if (step === sectionVideo(section)?.step && value.action === 'retry') {
            await preflightTaskInputs({ ...opts, from: section, to: section }, undefined, { retryVideo: 'step' });
          }
          json({ message: await applyStepAction({ name: opts.name, dir: requestDir, section, step, action: value.action }) });
          return;
        }
        if (['/api/start', '/api/task-action', '/api/task-options'].includes(path)
          && (value.standard !== undefined || value.size !== undefined)) {
          json({ error: '标准化人物姿态和分辨率仅在新建任务时设置。' }, 409); return;
        }
        if (path === '/api/project-name') {
          await saveProjectDisplayName(directory, value.displayName);
          json({ name: opts.name, displayName: await projectDisplayName(directory, opts.name) }); return;
        }
        if (path === '/api/task-options') {
          if (starts.has(directory)) { json({ error: '任务正在启动，停止后再调整执行参数' }, 409); return; }
          const previous = await readRun(directory);
          const current = previous && await observeRun(directory, previous);
          if (current && (current.runnerAlive || current.lockHeld)) {
            json({ error: '任务正在执行，停止后再调整执行参数' }, 409); return;
          }
          if (value.image !== undefined || value.upload !== undefined) throw new Error('执行参数不更换任务原图');
          const displayName = value.displayName === undefined ? undefined : validateDisplayName(value.displayName);
          if (value.krita === undefined) delete opts.krita;
          const release = await acquireProductionLock(directory);
          try {
            const configured = await configureRun(opts, directory);
            if (configured.status === 'completed' && selectedSections(configured.from, configured.to, configured.normalDepth, configured.clothingMode).some(id => configured.sections[id]?.status !== 'completed')) {
              configured.status = 'ready';
            }
            await saveRun(directory, configured);
            if (displayName !== undefined) await saveProjectDisplayName(directory, displayName);
            json({ name: opts.name, from: configured.from, to: configured.to, live: configured.live, jobs: configured.jobs,
              standard: configured.standard, normalDepth: configured.normalDepth, clothingMode: configured.clothingMode, size: configured.size, status: configured.status,
              krita: configured.krita, knowledge: configured.knowledge });
          } finally { await release(); }
          return;
        }
        if (path === '/api/start' || path === '/api/task-action') {
          if (opts.clothingMode !== undefined) { json({ error: '已有任务请先在「执行参数」中保存衣服拆分选项。' }, 409); return; }
          const recorded = await readRun(directory);
          const actionSection = path === '/api/task-action' && value.section !== undefined ? sectionId(value.section) : undefined;
          if (path === '/api/task-action' && value.step !== undefined) throw new Error('单步骤操作请使用 /api/step-action；task-action 作用于所有待恢复步骤');
          if (actionSection) opts.from = opts.to = actionSection;
          taskExecutionRoute(opts, recorded);
          if (sectionSize(recorded?.size) !== '1K') {
            const availability = await upscale();
            if (!availability.supported) { json({ error: availability.reason + ' 此任务需要超分，无法启动。' }, 409); return; }
          }
          opts.krita = taskKrita(opts, recorded);
          opts.knowledge ??= recorded?.knowledge;
          // The same commands as pnpm start: plain start / continue, or --continue / --resume / --retry
          // for every step that needs recovery (task-action).
          if (starts.has(directory)) { json({ error: '该任务正在启动，请等待启动结果' }, 409); return; }
          starts.add(directory);
          try {
            // Krita is checked before an action changes any step.
            try { await preflight(opts, path === '/api/task-action' && value.action === 'retry'); }
            catch (error) {
              if (!(error instanceof KritaUnavailable)) throw error;
              json(kritaRefused(error), 409); return;
            }
            const message = path === '/api/task-action' ? await applyTaskAction({ ...opts, action: value.action, section: actionSection }) : undefined;
            json({ ...(message === undefined ? {} : { message }), pid: await start(opts), name: opts.name }, 202);
          } finally { starts.delete(directory); }
          return;
        }
        if (path === '/api/stop') {
          await requestTaskStop(opts);
          json({ message: '已请求停止，将保留产物和续跑记录' }); return;
        }
        json({ error: 'Not found' }, 404); return;
      }
      if (path === '/healthz') { json({ status: 'ok', application: 'astra-layering', mode: 'workbench', version: (await installedVersion()).label }); return; }
      if (path === '/api/version') { json(await updates()); return; }
      if (path === '/api/upscale-environment') { json(await upscale()); return; }
      if (path === '/api/settings') { json({ ...settings, defaults }); return; }
      if (path === '/api/fs') { json(await browse(url.searchParams.get('path'), url.searchParams.get('kind') === 'file' ? 'file' : 'dir')); return; }
      const scan = scans.get(path);
      if (scan) { json(scan.state()); return; }
      if (path === '/api/config/environment') { json(await environment.read()); return; }
      if (path === '/api/config/raw') { await configRaw(url.searchParams, settings.knowledge ?? defaults.knowledge, request, response); return; }
      if (path.startsWith('/api/config/')) { json(await configAPI(path, url.searchParams, settings.knowledge ?? defaults.knowledge)); return; }
      if (path === '/api/tasks') {
        const entries = (await readdir(requestDir, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'));
        const tasks = [];
        for (const entry of entries) {
          try { const directory = await task(entry.name, requestDir); tasks.push(await summary(directory, entry.name)); }
          catch (error) { tasks.push({ name: entry.name, status: 'failed', error: String(error) }); }
        }
        json({ directory: requestDir, tasks, sections: sectionIds, modelSections: modelSectionViews }); return;
      }
      const serveExport = async (kind: 'archive' | 'cmo3' | 'inspect', name: string, dir: string, query: URLSearchParams) => {
        if (kind === 'archive') {
          const temporary = await mkdtemp(join(tmpdir(), 'live2d-download-'));
          const archive = join(temporary, name + '.zip');
          try {
            await exportCompletedRun({ name, dir, output: archive });
            response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': (await lstat(archive)).size,
              'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name + '.zip') });
            await streamFile(archive, response);
          } finally {
            await rm(temporary, { recursive: true, force: true });
          }
          return;
        }
        const options = { name, dir, krita: settings.krita,
          ...cubismChoices(query.get('format') ?? undefined, query.get('deformerMode') ?? undefined),
          keepNativeRanges: query.get('keepNativeRanges') === '1' };
        try {
          if (kind === 'inspect') { json(await inspectCubism(options)); return; }
          const result = await buildCubism(options);
          const editor = options.format !== 'moc3', filename = name + (editor ? '.' + options.format : '-moc3.zip');
          const shadows = new Set(result.report.diagnostics.filter(item => item.code === 'SHADOW_INDEPENDENT_SOURCES')
            .map(item => item.objectId));
          if (!editor && shadows.size) response.setHeader('X-Astra-Shadow-Review', String(shadows.size));
          if (result.report.diagnostics.some(item => item.code === 'ICON_SKIPPED')) response.setHeader('X-Astra-Icon', 'skipped');
          response.writeHead(200, {
            'Content-Type': editor ? 'application/octet-stream' : 'application/zip', 'Content-Length': result.bytes.length,
            'Cache-Control': 'no-store', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
          });
          response.end(result.bytes);
        } catch (error) {
          if (!(error instanceof CubismPolicyError)) throw error;
          json({ error: error.message, report: error.report }, 422);
        }
      };
      const taskSnapshot = path === '/api/task' || path === '/api/snapshot';
      const cubismExport = path === '/api/export/cmo3' || path === '/api/export/cmo3/inspect';
      if (taskSnapshot || cubismExport || path === '/artifact' || path === '/api/export') {
        if (url.searchParams.get('dir') !== requestDir) { json({ error: '追踪目录已改变' }, 409); return; }
        const name = url.searchParams.get('name') ?? '', directory = await task(name, requestDir);
        if (taskSnapshot) { json(await snapshot(directory, name, requestDir, settings.knowledge)); return; }
        if (cubismExport) { await serveExport(path.endsWith('/inspect') ? 'inspect' : 'cmo3', name, requestDir, url.searchParams); return; }
        if (path === '/api/export') { await serveExport('archive', name, requestDir, url.searchParams); return; }
        const selected = url.searchParams.get('path') ?? '';
        if (!artifactExtensions.test(selected) || !visibleTaskFile(selected)) throw new Error('不支持该产物类型');
        const execution = url.searchParams.get('execution');
        // Step files come straight from Git. Only live files have a filesystem path and a mutable version.
        const file = execution === null ? await safePath(directory, selected) : await readDeliveredFile(directory, execution, selected);
        const ext = extname(selected).toLowerCase();
        let version = '';
        if (typeof file === 'string') {
          const info = await lstat(file);
          if (!info.isFile()) throw new Error('产物不是文件');
          version = `${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`;
        }
        if (ext === '.mp4') {
          await streamMediaFile(file, 'video/mp4', request, response); return;
        }
        if (url.searchParams.get('preview') === 'kra' && ext === '.kra') {
          const image = await kraPreviews.get(file, version, url.searchParams.get('fit') === 'content');
          response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
          response.end(image); return;
        }
        if (url.searchParams.get('preview') === 'content' && ext === '.svg') {
          const image = await thumbnails.get(file, version);
          if (image) {
            response.writeHead(200, { 'Content-Type': 'image/png' });
            response.end(image); return;
          }
        }
        const types: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.md': 'text/plain; charset=utf-8', '.kra': 'application/octet-stream', '.psd': 'application/octet-stream' };
        // SVG may be authored by an agent. Keep it inert even when opened in a new tab.
        response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
        response.writeHead(200, { 'Content-Type': types[selected.endsWith('.md.tmp') ? '.md' : ext]
          || (/\.(py|[cm]?js|ts|txt)$/i.test(selected) ? 'text/plain; charset=utf-8' : 'application/octet-stream') });
        if (Buffer.isBuffer(file)) response.end(file);
        else await streamFile(file, response);
        return;
      }
      if (path === '/api/studio/layers') { json({ available: compositor.available, engine: 'Krita' }); return; }
      if (path === '/studio-surface-asset') {
        const file = await compositor.surfaceAsset(url.searchParams.get('session') ?? '', Number(url.searchParams.get('revision')), url.searchParams.get('file') ?? '', url.searchParams.get('variant') ?? '');
        await lstat(file);
        response.writeHead(200, { 'Content-Type': 'image/png' });
        await streamFile(file, response); return;
      }
      if (path === '/studio-layer-asset') {
        const kind = url.searchParams.get('kind') ?? 'png';
        if (!['png', 'kra'].includes(kind)) throw Error('无效的图层产物');
        const file = await compositor.asset(url.searchParams.get('session') ?? '', Number(url.searchParams.get('revision')), kind);
        await lstat(file);
        if (kind === 'kra') response.setHeader('Content-Disposition', 'attachment; filename="character-edited.kra"');
        response.writeHead(200, { 'Content-Type': kind === 'png' ? 'image/png' : 'application/octet-stream' });
        await streamFile(file, response); return;
      }
      if (path === '/api/studio/rig/snapshot' || path === '/api/studio/rig/texture') {
        const { directory } = await studioFolder(url.searchParams.get('folder') ?? '');
        if (path.endsWith('/snapshot')) {
          const built = await rigMaterials.get(directory, url.searchParams.get('step') ?? '.');
          let body = rigSnapshotJson.get(built);
          if (!body) {
            body = Buffer.from(JSON.stringify({
              key: built.key,
              version: built.version,
              stepDir: built.stepDir,
              document: built.document,
              canvas: built.canvas,
              layers: built.snapshot.layers,
              textureLayout: previewTextureLayout(built.snapshot, built.textures),
              deformers: built.snapshot.deformers,
              parameters: built.snapshot.parameters,
              forms: Object.fromEntries(built.snapshot.forms),
              physics: built.snapshot.physics ?? null,
              vtube: built.snapshot.vtube ?? null,
              motions: built.snapshot.motions,
              animations: Object.fromEntries(built.snapshot.animations ?? []),
              expressions: built.snapshot.expressions,
              expressionDocs: Object.fromEntries(built.snapshot.expressionDocs ?? []),
              textures: Object.fromEntries(
                [...built.textures.keys()].map(uuid => [
                  uuid,
                  './api/studio/rig/texture?' + new URLSearchParams({ folder: directory, key: built.key, uuid }),
                ]),
              ),
            }));
            rigSnapshotJson.set(built, body);
          }
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.byteLength });
          response.end(body);
          return;
        }
        const file = rigMaterials.texture(directory, url.searchParams.get('key') ?? '', url.searchParams.get('uuid') ?? '');
        response.writeHead(200, { 'Content-Type': 'image/png' });
        await streamFile(file, response);
        return;
      }
      if (path === '/api/studio/export' || path === '/api/studio/export/cmo3' || path === '/api/studio/export/cmo3/inspect') {
        const { name, dir } = await studioFolder(url.searchParams.get('folder') ?? '');
        const kind = path === '/api/studio/export' ? 'archive' : path.endsWith('/inspect') ? 'inspect' : 'cmo3';
        await serveExport(kind, name, dir, url.searchParams);
        return;
      }
      if (path === '/api/studio/project' || path === '/studio-artifact') {
        const { directory, name, dir } = await studioFolder(url.searchParams.get('folder') ?? '');
        if (path === '/api/studio/project') {
          json({ ...await studioProject(directory, name, dir, url.searchParams.get('preview'), url.searchParams.get('rigStep')), folder: directory, displayName: await projectDisplayName(directory, name),
            inDirectory: dir === settings.directory }); return;
        }
        // Only the studio's fixed outputs are readable, wherever the folder is.
        const selected = url.searchParams.get('path') ?? '';
        if (!isStudioPath(selected)) throw new Error('工作台只读取角色组装、光照、投影与九轴产物');
        const expected = url.searchParams.get('version');
        let file: string, bytes: Buffer | undefined;
        try {
          file = await studioFile(directory, selected);
          const handle = await open(file, 'r');
          try {
            const before = await handle.stat();
            if (!before.isFile()) throw Error('产物不是文件');
            if (expected !== null) {
              if (artifactVersion(before) !== expected) { json({ error: '产物版本已变化' }, 409); return; }
              bytes = await handle.readFile();
              const after = await handle.stat();
              if (artifactVersion(after) !== expected || before.ctimeMs !== after.ctimeMs) { json({ error: '读取期间产物已变化' }, 409); return; }
            }
          } finally { await handle.close(); }
        } catch (error) {
          if (expected !== null && (error as NodeJS.ErrnoException).code === 'ENOENT') { json({ error: '产物已移除' }, 409); return; }
          throw error;
        }
        if (extname(file).toLowerCase() === '.mp4') {
          await streamMediaFile(bytes ?? file, 'video/mp4', request, response); return;
        }
        response.writeHead(200, { 'Content-Type': extname(file).toLowerCase() === '.png' ? 'image/png' : extname(file).toLowerCase() === '.json' ? 'application/json' : 'application/octet-stream' });
        if (bytes) response.end(bytes);
        else await streamFile(file, response);
        return;
      }
      if (path === '/api/studio/projects') {
        const list = await studioProjects(url.searchParams.get('dir'));
        if (!list) { json({ error: '基准文件夹不存在或不是文件夹：' + url.searchParams.get('dir'), missing: true }, 404); return; }
        json(list); return;
      }
      if (path === '/api/studio/samples') { json(await studioCatalog(root)); return; }
      if (path === '/studio-document') {
        if (url.searchParams.get('id') !== 'jianma') throw new Error('未登记的角色文件');
        const file = await safePath(root, 'demos/jianma/shadow/step01_mask/character-shadowed.kra');
        response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        await streamFile(file, response); return;
      }
      if (path === '/api/studio/reviews') { json(await studioReviews(root, dirname(settingsPath), url.searchParams.get('sample') ?? '')); return; }
      if (path === '/studio-asset') {
        const file = await studioAsset(root, url.searchParams.get('sample') ?? '', url.searchParams.get('kind') ?? '');
        response.writeHead(200, { 'Content-Type': 'image/png' });
        await streamFile(file, response); return;
      }
      if (path === '/shadow-reference/skirt.png' || path === '/shadow-reference/hair.png') {
        response.writeHead(200, { 'Content-Type': 'image/png' });
        response.end(await readFile(referencePath(path.split('/').at(-1)!))); return;
      }
      const vendor: Record<string,string> = {
        '/vendor/i18next.js': 'node_modules/i18next/dist/esm/i18next.js',
        '/vendor/mtoon.js': 'node_modules/@pixiv/three-vrm-materials-mtoon/lib/three-vrm-materials-mtoon.module.js',
        '/vendor/ag-psd.js': 'node_modules/ag-psd/dist/bundle.js',
        '/vendor/fflate.js': 'node_modules/fflate/umd/index.js',
      };
      for (const name of threeBrowserModules) vendor['/vendor/' + name] = 'node_modules/three/build/' + name;
      if (vendor[path]) { response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); response.end(await readFile(join(root, vendor[path]))); return; }
      const staticFiles: Record<string, string> = { '/': 'index.html', '/app.js': 'app.js', '/process-files.js': 'process-files.js', '/progress.js': 'progress.js', '/rig-preview.js': 'rig-preview.js', '/head-motion.js': 'head-motion.js', '/report-markdown.js': 'report-markdown.js', '/task-selection.js': 'task-selection.js', '/dom-morph.js': 'dom-morph.js', '/env-editor.js': 'env-editor.js', '/settings-dialog.js': 'settings-dialog.js', '/server-picker.js': 'server-picker.js', '/styles.css': 'styles.css', '/studio': 'studio/index.html', '/studio/app.js': 'studio/app.js', '/studio/styles.css': 'studio/styles.css', '/studio/renderer.js': 'studio/renderer.js', '/studio/lighting-model.js': 'studio/lighting-model.js' };
      staticFiles['/model-patterns.js'] = '../.agents/skills/live2d-maker/shared/model-patterns.js';
      for (const name of ['swallow.svg', 'i18n.js', 'language-menu.css', 'cubism-export-dialog.css', 'locales/zh-CN.js', 'locales/en.js']) staticFiles['/' + name] = name;
      staticFiles['/report-links.js'] = '../.agents/skills/live2d-maker/shared/report-links.js';
      staticFiles['/execution-state.js'] = 'execution-state.js';
      staticFiles['/nine-axis-flow.js'] = 'nine-axis-flow.js';
      staticFiles['/flow-step-ui.js'] = 'flow-step-ui.js';
      staticFiles['/unit-progress.js'] = 'unit-progress.js';
      staticFiles['/cubism-export-dialog.js'] = 'cubism-export-dialog.js';
      staticFiles['/video-preview.js'] = 'video-preview.js';
      staticFiles['/step-paths.js'] = '../.agents/skills/live2d-maker/shared/step-paths.js';
      for (const name of deformerBrowserModules) {
        staticFiles['/studio/deformer/' + name] = '../.agents/skills/live2d-maker/shared/deformer/' + name;
      }
      for (const name of ['moc3-compare.js', 'document-loader.js', 'document-worker.js', 'layer-panel.js', 'layer-model.js', 'head-visibility.js', 'surface-preview.js', 'surface-worker.js', 'surface-coverage.js', 'part-maps.js', 'harmonic-fill.js', 'projection-model.js', 'projection-panel.js', 'drive-graph.js', 'motion-panel.js', 'rig-renderer.js', 'rig-paint.js', 'rig-panel.js', 'vtuber-panel.js', 'physics-panel.js', 'camera-focus.js', 'nine-axis-follow.js', 'project-discovery.js', 'project-document.js', 'presentation.js']) staticFiles['/studio/' + name] = 'studio/' + name;
      if (!staticFiles[path]) { json({ error: 'Not found' }, 404); return; }
      const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : mediaTypes[extname(path)] ?? 'text/html';
      // The shell is identical for every project. Allow history navigation to
      // retain its live workbench while ordinary HTTP loads revalidate it.
      if (path === '/studio') response.setHeader('Cache-Control', 'private, no-cache');
      response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      response.end(await readFile(join(root, 'web', staticFiles[path])));
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      if ((error as { status?: number }).status === 409) { json({ error: (error as Error).message }, 409); return; }
      json({ error: (error as NodeJS.ErrnoException).code === 'EEXIST' ? '任务名已存在，请选择该任务续跑或使用新名称' : (error as Error).message }, 400);
    }
  });
  const stopScans = () => { for (const scan of scans.values()) scan.stop(); };
  const disposeLayers = () => Promise.allSettled([compositor.dispose(), rigMaterials.dispose()]);
  server.once('close', () => { moc3.dispose(); void disposeLayers(); stopScans(); });
  return Object.assign(server, { disposeLayers, stopScans });
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '4387' } } });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be between 1 and 65535');
  const server = await createWorkbench();
  server.listen(port, '127.0.0.1', () => console.log(`AstraLayering workbench: http://127.0.0.1:${port}`));
  const shutdown = async () => {
    server.stopScans();
    server.close(); server.closeAllConnections();
    await server.disposeLayers();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
}
