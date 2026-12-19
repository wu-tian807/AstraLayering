import { join } from 'node:path';
import { lstat, readFile } from 'node:fs/promises';
import { visibleTaskFile } from '../shared/run-layout.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { steps } from './executions.ts';
import { historyReader } from './task-history.ts';
import type { TaskRun } from './state.ts';
import { isModelSection, modelSections } from '../shared/model-sections.ts';
import { selectedSections } from './state.ts';
import { extractModel } from './model-files.ts';

// The committed tree is authoritative. Worktree files are a fast path only
// when unchanged. No workflow progress or agent logs are needed to select a version.
export async function delivery(root: string, run: TaskRun) {
  const files = new Set<string>();
  const add = (path: string) => {
    if (!visibleTaskFile(path) || path.includes('\\') || /^(workspace|input)(\/|$)/i.test(path)) {
      throw Error('无效交付路径：' + path);
    }
    files.add(path);
  };
  function checkRequired() {
    if (!files.has('character.kra')) throw Error('缺少已完成的正式画稿 character.kra');
    for (const id of selectedSections(run.from, run.to, run.normalDepth, run.clothingMode).filter(isModelSection)) {
      const model = modelSections[id], file = model.historyOutput ?? model.output;
      if (!files.has(file)) {
        const description = file === 'physics.json' ? '物理模型 ' : '';
        throw Error(model.name + ' 路线缺少正式交付 ' + description + file);
      }
    }
  }
  if (run.archive) {
    const manifest = JSON.parse(await readFile(await safeTaskPath(root, 'manifest.json'), 'utf8'));
    if (manifest.format !== 'live2d-export') throw Error('工程交付清单格式错误');
    for (const file of Object.keys(manifest.files)) if (file !== 'run.json') add(file);
    checkRequired();
    return { files, modelRoot: root, read: async (_file: string): Promise<Buffer | undefined> => undefined };
  }
  if (run.restoring) throw Error('步骤正在还原，请先继续完成还原：' + run.restoring.step);
  const history = steps.getStore()?.history ?? await historyReader.open(root);
  const commit = await history.head();
  const [tree, changed] = await Promise.all([history.tree(commit, []), history.changed(commit)]);
  for (const file of tree.keys()) files.add(file);
  checkRequired();
  for (const file of files) {
    const path = await safeTaskPath(root, file, { allowMissing: true });
    if (!changed.has(file) && !(await lstat(path)).isFile()) throw Error('缺少正式文件：' + file);
  }
  // Untracked optional tables can belong to a draft even when no tracked
  // file changed. Never let the Cubism reader implicitly pick them up.
  const extra = ['vtube.json', 'physics.json', 'motions.json', 'expressions.json', 'shadows.json']
    .filter(file => !files.has(file));
  const dirty = [...files].some(file => changed.has(file)) || (await Promise.all(extra.map(file =>
    lstat(join(root, file)).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    })))).some(Boolean);
  const modelRoot = dirty ? await extractModel(root, history, commit) : root;
  return { files, modelRoot, read: async (file: string) => changed.has(file) ? history.read(commit, file) : undefined };
}
