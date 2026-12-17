import { isModelStep } from '../shared/workflow-graph.ts';
import { join } from 'node:path';
import { link, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { safeTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readStepTable, stepFormSource, stepMotionFiles, stepExpressionFiles } from '../shared/deformer/snapshot.js';
import { validateParameters } from '../shared/deformer/validate.js';
import { readExecution, steps } from './executions.ts';
import { requireCurrentLayout } from './layout.ts';
import { historyReader, type TaskHistory } from './task-history.ts';

export const modelTables = ['character.kra', 'deformers.json', 'parameters.json'];
const modelFiles = [...modelTables, 'shadows.json', 'physics.json', 'vtube.json', 'motions.json', 'expressions.json',
  'facial_parts_manifest.json', 'forms', 'animations', 'expressions'];
const present = (path: string) => lstat(path).then(info => info.isFile() && info.size > 0, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});

export async function modelInputs(root: string, source: string) {
  const files = new Set(modelTables);
  for (const file of ['shadows.json', 'physics.json', 'vtube.json']) if (await present(join(root, file))) files.add(file);
  if (await present(join(root, 'parameters.json'))) {
    const parameters = validateParameters(await readStepTable(root, '.', 'parameters'));
    for (const binding of parameters.bindings) files.add(stepFormSource('.', binding.source));
  }
  for (const file of [...await stepMotionFiles(root, '.'), ...await stepExpressionFiles(root, '.')]) files.add(file);
  // A missing required table cannot remove itself from the input contract.
  const id = (await requireCurrentLayout(root))?.executions?.[source];
  if (id) {
    const previous = await readExecution(root, id);
    if (previous.state !== 'completed') throw Error('上游步骤尚未完成：' + source);
    for (const file of previous.outputs ?? []) files.add(file);
  }
  return [...files].map(path => ({ source, path }));
}

// Dispatch order is persisted by the task writer. A draft can be inspected,
// but only completed executions can be selected as a new upstream.
export async function modelSteps(root: string, completed = false) {
  const ids = (await requireCurrentLayout(root))?.executions ?? {};
  const entries = await Promise.all(Object.entries(ids).filter(([key]) => isModelStep(key))
    .map(async ([key, id]) => {
      const entry = await readExecution(root, id);
      if (entry.step !== key) throw Error('模型步骤记录不一致：' + key);
      return entry;
    }));
  return entries.reverse().filter(entry => entry.outputs?.includes('deformers.json') &&
    entry.state !== 'pending' && (!completed || entry.state === 'completed'));
}

// Only historical readers pay for extraction. Publish an immutable directory
// as a unit so that textures, drawing, tables and clips always agree.
export async function modelVersion(root: string, key: string) {
  if (key === '.') return root;
  const models = await modelSteps(root);
  const entry = models.find(item => item.step === key);
  if (!entry) throw Error('无效的模型步骤：' + key);
  if (entry === models[0]) return root;
  if (entry.state !== 'completed') throw Error('未完成的模型版本：' + key);
  const history = steps.getStore()?.history ?? await historyReader.open(root);
  const commit = await history.find(entry.executionId, entry.dir);
  if (!commit) throw Error('未找到模型提交：' + key);
  return extractModel(root, history, commit);
}

export async function extractModel(root: string, history: TaskHistory, commit: string) {
  const path = await safeTaskPath(root, '.cache/model-versions/' + commit, { allowMissing: true });
  if (await present(join(path, 'character.kra'))) return path;
  const temporary = path + '-' + randomUUID();
  await mkdir(temporary, { recursive: true });
  try {
    for (const [file, blob] of await history.tree(commit, modelFiles)) {
      const target = join(temporary, file);
      // Only immutable previews share links. Never link the editable working tree.
      const shared = file === 'character.kra'
        ? await safeTaskPath(root, '.cache/model-versions/' + blob + '.kra', { allowMissing: true }) : undefined;
      if (shared && await link(shared, target).then(() => true, () => false)) continue;
      await writeAtomic(target, await history.read(commit, file));
      // A concurrent preview or a filesystem without hard links still has its own complete copy.
      if (shared) await link(target, shared).catch(() => {});
    }
    await rename(temporary, path).catch(async error => {
      if (!await present(join(path, 'character.kra'))) throw error;
    });
    return path;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

// Historical artifact URLs name the current execution of a public step, never
// a caller-supplied Git revision or a path in the task's private directories.
export async function deliveredFile(root: string, id: string, path: string) {
  const ids = (await requireCurrentLayout(root))?.executions;
  if (!ids || !Object.values(ids).includes(id)) throw Error('无效的步骤执行记录');
  const entry = await readExecution(root, id);
  if (ids[entry.step] !== id || entry.state !== 'completed' ||
      !(entry.outputs?.includes(path) || path === 'character.kra' && entry.outputs?.includes('deformers.json')))
    throw Error('文件不属于该步骤交付');
  const target = await safeTaskPath(root, '.cache/step-versions/' + id + '/' + path, { allowMissing: true });
  if (!await present(target)) {
    const history = await historyReader.open(root);
    const commit = await history.find(id, entry.dir);
    if (!commit) throw Error('找不到步骤提交');
    await writeAtomic(target, await history.read(commit, path));
  }
  return target;
}
