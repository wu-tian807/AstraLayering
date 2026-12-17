import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { Zip, ZipDeflate, ZipPassThrough, unzipSync } from 'fflate';
import { sectionIds } from '../shared/workflow-graph.ts';
import { partFiles } from '../shared/step-paths.js';
import { publishDepthPreview } from '../shared/part/depth-preview.ts';
import { delivery } from './delivery.ts';
import { readExecution } from './executions.ts';
import { acquireTaskLock, directoryFor, readRun, selectedSections, observeRun, type TaskRun } from './state.ts';

const slash = (path: string) => path.split(sep).join('/');
// The base static route ends at shadow; optional post-shadow motion sections are included when ready.
const exportSectionIds = sectionIds.slice(0, sectionIds.indexOf('shadow') + 1);
const deliverySections = (run: TaskRun) => exportSectionIds.filter(id =>
  !id.startsWith('clothing-') || run.clothingMode !== 'off' && !run.sections[id]?.skipped);
const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);
const selectsMaps = (run: TaskRun) => selectedSections(run.from, run.to, run.normalDepth, run.clothingMode).includes('normal-depth');

export const completeRun = (run?: TaskRun) => !!run && run.status === 'completed'
  && deliverySections(run).every(id => run.sections[id]?.status === 'completed')
  && (!selectsMaps(run) || run.sections['normal-depth']?.status === 'completed')
  && (run.to !== 'nine-axis' || run.sections['nine-axis']?.status === 'completed');

// Export only needs the route and lock status. Resolving live sessions here
// would make a committed delivery depend on the agent logs still being present.
export async function assertExportReady(root: string, incomplete: string) {
  const run = await readRun(root);
  if (!run) throw Error('缺少总控记录：' + join(root, 'run.json'));
  const { runnerAlive, lockHeld } = await observeRun(root, run);
  if (runnerAlive || lockHeld) throw Error('任务仍在运行或被占用，请在任务结束后导出');
  if (!completeRun(run)) throw Error(incomplete);
}

// Completion facts are portable. CLI configuration, model selection and thread
// records stay at the source; an export cannot accidentally resume old sessions.
async function exportedRun(root: string, run: TaskRun, files: Set<string>, warnings: string[]): Promise<TaskRun> {
  // Preserve step cards even for outputs whose bytes did not change in Git.
  // This display index never adds files to the selected tree.
  const delivered: Record<string, string[]> = run.archive ? run.delivered ?? {} : {};
  if (!run.archive) for (const [key, id] of Object.entries(run.executions ?? {})) {
    const entry = await readExecution(root, id).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      warnings.push('缺少步骤展示记录，已按 Git 版本导出产物：' + key);
    });
    if (!entry) continue;
    if (entry.step !== key) throw Error('步骤与执行不一致：' + key);
    if (entry.state === 'completed') delivered[key] = (entry.outputs ?? []).filter(file => files.has(file));
  }
  const sections = Object.fromEntries(Object.entries(run.sections)
    .filter(([, saved]) => saved?.status === 'completed')
    .map(([id, value]) => [id, { status: value!.status, updatedAt: value!.updatedAt, ...(value!.skipped ? { skipped: true } : {}) }]));
  return { version: run.version, archive: true, delivered, from: run.from, to: run.to, jobs: run.jobs, standard: run.standard,
    normalDepth: run.normalDepth, clothingMode: run.clothingMode, status: run.status,
    createdAt: run.createdAt, updatedAt: run.updatedAt, sections };
}

type Entry = { source?: string; bytes?: Buffer };
export type ExportManifest = { version: 1; format: 'live2d-export'; name: string; status: 'completed'; exportedAt: string;
  files: Record<string, { bytes: number; sha256: string }>; warnings: string[] };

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

export async function exportFiles(root: string, run: TaskRun, _aliases: readonly string[] = []) {
  const entries = new Map<string, Entry>(), warnings: string[] = [];
  const version = await delivery(root, run);
  for (const path of version.files) {
    const bytes = await version.read(path);
    const source = bytes ? undefined : await sourceFile(root, path);
    if (!bytes && !source) throw Error('缺少正式交付：' + path);
    entries.set(path, bytes ? { bytes } : { source });
  }
  entries.set('run.json', { bytes: Buffer.from(JSON.stringify(await exportedRun(root, run, version.files, warnings)) + '\n') });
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

// aliases name other directories whose paths belong to this task (for example a
// merged task whose parts were produced in separate runs); they export task-relative.
export async function exportCompletedRun(options: { name: string; dir?: string; output: string; aliases?: string[] }) {
  const source = directoryFor(options), root = await realpath(source), output = resolve(options.output);
  if (await lstat(source).then(info => info.isSymbolicLink())) throw new Error('任务不能是符号链接');
  if (inside(root, output) || inside(output, root)) throw new Error('导出位置不能覆盖或嵌入原任务目录');
  if (await lstat(output).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) throw new Error('导出位置已存在：' + output);
  await assertExportReady(root, '导出需要完成阴影，以及本次路线启用的模拟光照和头部九轴');
  const release = await acquireTaskLock(root);
  let staging: string | undefined;
  try {
    const run = await readRun(root);
    if (!completeRun(run)) throw new Error('任务状态已改变，请刷新后再导出');
    const { entries, warnings } = await exportFiles(root, run!, [source, ...options.aliases ?? []]);
    await mkdir(dirname(output), { recursive: true });
    staging = await mkdtemp(join(dirname(output), '.live2d-export-'));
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
    const deliverable = deliverySections(run!);
    for (const section of ['part-layering', 'clothing-part-layering'] as const) {
      if (!deliverable.includes(section)) continue;
      const paths = partFiles(section);
      if (run!.archive && !entries.has(paths.preview)) continue;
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
      await rename(archive, output);
    } else await rename(content, output);
    return { output, files: entries.size + 1, bytes: Object.values(manifest.files).reduce((total, file) => total + file.bytes, 0), warnings };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
    await release();
  }
}
