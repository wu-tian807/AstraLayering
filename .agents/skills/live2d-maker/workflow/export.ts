import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { Zip, ZipDeflate, ZipPassThrough, unzipSync } from 'fflate';
import { isModelStep, sectionIds } from '../shared/workflow-graph.ts';
import { stepNumber, partFiles } from '../shared/step-paths.js';
import { normalizeGroups, walkGroups } from '../shared/part/groups.ts';
import { publishDepthPreview } from '../shared/part/depth-preview.ts';
import { stepFormFiles, stepMotionFiles, stepExpressionFiles, STEP_FILES } from '../shared/deformer/snapshot.js';
import { kraFileNames, companionPngPath } from '../shared/kra-paths.ts';
import { headOutlines } from '../shared/portrait.ts';
import { isModelSection, modelSections } from '../shared/model-sections.ts';
import { sectionDeliveryAvailable } from './readiness.ts';
import { delivery } from './delivery.ts';
import { archivedSteps, portableStep } from './layout.ts';
import { readExecution } from './executions.ts';
import { acquireTaskLock, directoryFor, readRun, selectedSections, observeRun, type TaskRun } from './state.ts';

// The base static route ends at shadow; optional post-shadow motion sections are included when ready.
const exportSectionIds = sectionIds.slice(0, sectionIds.indexOf('shadow') + 1);
const deliverySections = (run: TaskRun) => exportSectionIds.filter(id =>
  (sectionIds.indexOf(id) >= Math.min(sectionIds.indexOf(run.from), sectionIds.indexOf('character-assembly')) || run.sections[id])
  && (!id.startsWith('clothing-') || run.clothingMode !== 'off' && !run.sections[id]?.skipped));
const selectedExtras = (run: TaskRun) => selectedSections(run.from, run.to, run.normalDepth, run.clothingMode)
  .filter(id => id === 'normal-depth' || isModelSection(id));

export const completeRun = (run?: TaskRun) => !!run && !run.restoring && run.status === 'completed'
  && deliverySections(run).every(id => run.sections[id]?.status === 'completed')
  && selectedExtras(run).every(id => run.sections[id]?.status === 'completed');

// A standalone model retry resets the scheduler to ready. It does not rerun
// the outer scheduler to publish section status. Resolve that case read-only.
export async function exportableRun(root: string, run?: TaskRun): Promise<TaskRun | undefined> {
  if (!run || run.restoring) return;
  if (completeRun(run)) return run;
  if (run.archive || run.status !== 'ready' || run.error || run.activeSections?.length) return;
  const models = Object.entries(run.executions ?? {}).filter(([key]) => isModelStep(key));
  if (!models.length) return;
  const completed = new Set<string>(), outputs = new Set<string>();
  for (const [key, id] of models) {
    const entry = await readExecution(root, id).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (entry?.step !== key || entry.state !== 'completed') return;
    const [section, step] = key.split('/');
    completed.add(section + '/' + stepNumber(step));
    for (const file of entry.outputs ?? []) outputs.add(section + '/' + file);
  }
  const sections = { ...run.sections };
  for (const id of selectedExtras(run)) {
    if (!isModelSection(id) || sections[id]) continue;
    const { steps, historyOutput } = modelSections[id];
    if (historyOutput) {
      if (!outputs.has(id + '/' + historyOutput) || !steps.every(step => completed.has(id + '/' + stepNumber(step)))) return;
    } else if (!await sectionDeliveryAvailable(root, id)) return;
    sections[id] = { status: 'completed', updatedAt: run.updatedAt };
  }
  const resolved = { ...run, status: 'completed' as const, sections };
  return completeRun(resolved) ? resolved : undefined;
}

export async function assertExportReady(root: string, incomplete: string) {
  const run = await readRun(root);
  if (!run) throw Error('缺少总控记录：' + join(root, 'run.json'));
  const { runnerAlive, lockHeld } = await observeRun(root, run);
  if (runnerAlive || lockHeld) throw Error('任务仍在运行或被占用，请在任务结束后导出');
  if (!await exportableRun(root, run)) throw Error(incomplete);
}

// The committed tree determines what ships. Progress is optional display metadata.
// Missing or damaged local logs must never prevent a valid delivery.
async function completedSteps(root: string, run: TaskRun) {
  if (run.archive) return archivedSteps(run);
  const keys: string[] = [];
  for (const [key, id] of Object.entries(run.executions ?? {})) {
    if (!portableStep(key)) continue;
    const entry = await readExecution(root, id).catch(() => undefined);
    if (entry?.step === key && entry.state === 'completed') keys.push(key);
  }
  return keys.sort();
}

async function exportedRun(root: string, run: TaskRun): Promise<TaskRun> {
  const sections = Object.fromEntries(Object.entries(run.sections)
    .filter(([, saved]) => saved?.status === 'completed')
    .map(([id, value]) => [id, { status: value!.status, updatedAt: value!.updatedAt, ...(value!.skipped ? { skipped: true } : {}) }]));
  return { version: run.version, archive: true, from: run.from, to: run.to, jobs: run.jobs,
    completedSteps: await completedSteps(root, run), standard: run.standard, live: run.live,
    normalDepth: run.normalDepth, clothingMode: run.clothingMode, status: run.status,
    createdAt: run.createdAt, updatedAt: run.updatedAt, sections };
}

const lanes = ['part-layering', 'clothing-part-layering'] as const;
async function projectFiles(root: string, { files, modelRoot, read }: Awaited<ReturnType<typeof delivery>>) {
  const selected = new Set<string>();
  const include = (path: string) => { if (files.has(path)) selected.add(path); };
  for (const path of [kraFileNames.characterSoftEdges, kraFileNames.clothingSoftEdges, kraFileNames.characterShadowed]) {
    include(path);
    if (files.has(path)) include(companionPngPath(path));
  }
  for (const path of ['shadows.json', 'lighting/normal.png', 'lighting/depth.png',
    STEP_FILES.deformers, STEP_FILES.parameters, STEP_FILES.physics, STEP_FILES.vtube]) include(path);
  for (const lane of lanes) {
    const { groups, occlusion, preview, depth, parts } = partFiles(lane);
    for (const path of [groups, occlusion, preview, depth]) include(path);
    if (files.has(groups)) {
      const bytes = await read(groups) ?? await readFile(await requireFile(root, groups));
      const tree = normalizeGroups(JSON.parse(bytes.toString()).groups);
      for (const { group } of walkGroups(tree)) include(parts + '/' + group.id + '.svg');
    }
  }
  // Assembled imports can supply framing outlines without a full part tree.
  for (const path of Object.values(headOutlines)) include(path);
  // Only the final tables decide which curves, expressions and keyforms are live.
  for (const [table, dependencies] of [[STEP_FILES.parameters, stepFormFiles], [STEP_FILES.motions, stepMotionFiles],
    [STEP_FILES.expressions, stepExpressionFiles]] as const) {
    if (!files.has(table)) continue;
    for (const path of await dependencies(modelRoot, '.')) {
      if (!files.has(path)) throw Error('模型引用了缺失的正式文件：' + path);
      selected.add(path);
    }
  }
  return selected;
}

type Entry = { source?: string; bytes?: Buffer };
export type ExportManifest = { version: 1; format: 'live2d-export'; name: string; status: 'completed'; exportedAt: string;
  files: Record<string, { bytes: number; sha256: string }>; warnings: string[] };

const inside = (root: string, file: string) => {
  const local = relative(root, file);
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
};
async function resolvedDestination(path: string): Promise<string> {
  const parent = dirname(path);
  if (parent === path) return realpath(path);
  try { return await realpath(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (await lstat(path).then(() => true, () => false)) throw Error('导出路径不能经过失效的符号链接');
    return resolve(await resolvedDestination(parent), relative(parent, path));
  }
}

export async function exportDestination(root: string, path: string) {
  const output = resolve(path), physical = await resolvedDestination(output);
  if ([output, physical].some(path => inside(root, path) || inside(path, root))) throw Error('导出位置不能覆盖或嵌入原任务目录');
  if (await lstat(output).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; })) {
    throw Error('导出位置已存在：' + output);
  }
  return { output, physical };
}

export async function sourceFile(root: string, path: string): Promise<string | undefined> {
  const target = resolve(root, path);
  if (!inside(root, target)) throw new Error('导出文件不在任务目录内：' + path);
  let current = root;
  try {
    for (const name of relative(root, target).split(sep).filter(Boolean)) {
      current = join(current, name);
      if ((await lstat(current)).isSymbolicLink()) throw new Error('导出文件不能经过符号链接：' + path);
    }
    if (!(await lstat(target)).isFile()) return;
    return target;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
}

export async function requireFile(root: string, path: string) {
  const file = await sourceFile(root, path);
  if (!file) throw Error('完成记录缺少正式产物：' + path);
  return file;
}

export async function exportFiles(root: string, run: TaskRun) {
  const entries = new Map<string, Entry>(), warnings: string[] = [];
  const version = await delivery(root, run);
  for (const path of await projectFiles(root, version)) {
    const bytes = await version.read(path);
    entries.set(path, bytes ? { bytes } : { source: await requireFile(root, path) });
  }
  entries.set('run.json', { bytes: Buffer.from(JSON.stringify(await exportedRun(root, run)) + '\n') });
  return { entries, warnings };
}

async function writeZip(directory: string, path: string, name: string, paths: string[]) {
  const output = createWriteStream(path, { flags: 'wx' }), done = finished(output);
  void done.catch(() => {});
  const zip = new Zip((error, bytes, final) => {
    if (error) { output.destroy(error); return; }
    output.write(bytes);
    if (final) output.end();
  });
  try {
    for (const path of paths) {
      const file = name + '/' + path;
      const entry = /\.json$/i.test(path) ? new ZipDeflate(file) : new ZipPassThrough(file);
      zip.add(entry);
      for await (const chunk of createReadStream(join(directory, path))) {
        entry.push(chunk, false);
        if (output.writableNeedDrain) await once(output, 'drain');
      }
      entry.push(new Uint8Array(), true);
      if (output.writableNeedDrain) await once(output, 'drain');
    }
    zip.end(); await done;
  } catch (error) { zip.terminate(); output.destroy(); throw error; }
}

export async function exportCompletedRun(options: { name: string; dir?: string; output: string }) {
  const source = directoryFor(options), root = await realpath(source);
  if (await lstat(source).then(info => info.isSymbolicLink())) throw new Error('任务不能是符号链接');
  const { output, physical } = await exportDestination(root, options.output);
  await assertExportReady(root, '导出需要完成阴影，以及本次路线选中的模拟光照、九轴、五官和默认动画阶段');
  const release = await acquireTaskLock(root);
  let staging: string | undefined;
  try {
    const run = await exportableRun(root, await readRun(root));
    if (!run) throw new Error('任务状态已改变，请刷新后再导出');
    const { entries, warnings } = await exportFiles(root, run);
    await mkdir(dirname(physical), { recursive: true });
    staging = await mkdtemp(join(dirname(physical), '.live2d-export-'));
    const content = join(staging, options.name);
    await mkdir(content);
    for (const [path, entry] of entries) {
      const target = join(content, path);
      await mkdir(dirname(target), { recursive: true });
      if (entry.bytes) await writeFile(target, entry.bytes);
      else {
        const before = await lstat(entry.source!);
        await copyFile(entry.source!, target);
        const after = await lstat(entry.source!);
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('产物在导出时改变：' + path);
        await utimes(target, before.atime, before.mtime);
      }
    }
    for (const section of lanes) {
      const paths = partFiles(section);
      if (!entries.has(paths.groups) || !entries.has(paths.occlusion)) continue;
      const directory = join(content, section);
      const document = JSON.parse(await readFile(join(content, paths.groups), 'utf8'));
      await publishDepthPreview(directory, document.groups, JSON.parse(await readFile(join(content, paths.occlusion), 'utf8')));
      entries.set(paths.depth, {});
    }
    // A subsequent in-place KRA edit can change the saved projection.
    for (const kra of [...entries.keys()].filter(path => path.endsWith('.kra'))) {
      const path = kra.slice(0, -4) + '.png';
      const png = unzipSync(await readFile(join(content, kra)), { filter: entry => entry.name === 'mergedimage.png' })['mergedimage.png'];
      if (png) {
        await writeFile(join(content, path), png);
        entries.set(path, {});
      }
    }
    const manifest: ExportManifest = { version: 1, format: 'live2d-export', name: options.name, status: 'completed',
      exportedAt: new Date().toISOString(), files: {}, warnings };
    for (const path of [...entries.keys()].sort()) {
      const bytes = await readFile(join(content, path));
      manifest.files[path] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    await writeFile(join(content, 'manifest.json'), JSON.stringify(manifest) + '\n');
    if (output.toLowerCase().endsWith('.zip')) {
      const archive = join(staging, randomUUID() + '.zip');
      await writeZip(content, archive, options.name, [...entries.keys(), 'manifest.json'].sort());
      await rename(archive, physical);
    } else await rename(content, physical);
    return { output, files: entries.size + 1, bytes: Object.values(manifest.files).reduce((total, file) => total + file.bytes, 0), warnings };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
    await release();
  }
}
