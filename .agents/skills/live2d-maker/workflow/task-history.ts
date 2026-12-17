import { execFile } from 'node:child_process';
import { lstat, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ensureGit, type GitInstallation } from '../shared/git.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { visibleTaskFile } from '../shared/run-layout.ts';
import { stepPattern } from '../shared/step-paths.js';

const exec = promisify(execFile);
const oid = /^[0-9a-f]{40}$/;
const attributes = ['kra', 'png', 'mp4', 'jpg', 'jpeg', 'webp'].map(ext => '*.' + ext + ' binary\n').join('');
export type FileVersions = Record<string, string | null>;
type Delivery = { restoreOf?: string; dir: string; executionId: string; summary: string; files: readonly string[] };

function title(dir: string, restoring = false) {
  const [section, step, ...other] = dir.split('/');
  if (other.length || !/^[a-zA-Z0-9_-]+$/.test(section) || !stepPattern.test(step)) throw new Error('无效的步骤标识');
  const key = section + '_' + step;
  return restoring ? 'restore: ' + key + ' ' : key + ': ';
}

function official(file: string) {
  if (!visibleTaskFile(file) || file.includes('\\') || /^(workspace|input)(\/|$)/i.test(file) || /[\r\n\0]/.test(file))
    throw new Error('非正式产物路径：' + file);
  return file;
}

// The caller owns the task lock. All processes use this single writer through
// the scheduler. Explicit paths prevent discovery of the application repository.
export function taskHistory(directory: string, git: GitInstallation) {
  const root = resolve(directory), metadata = join(root, '.git');
  const env = { ...git.env, GIT_DIR: metadata, GIT_WORK_TREE: root, GIT_LITERAL_PATHSPECS: '1' };
  const command = async (...args: string[]) => (await exec(git.executable, [
    '-c', 'core.hooksPath=' + join(metadata, 'disabled-hooks'), '-c', 'commit.gpgSign=false', ...args,
  ], { cwd: root, env, windowsHide: true, encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 })).stdout;
  const text = async (...args: string[]) => (await command(...args)).toString('utf8').trim();
  const head = () => text('rev-parse', '--verify', 'HEAD');
  async function initialize() {
    const info = await lstat(metadata).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info && !info.isDirectory()) throw new Error('任务 Git 目录无效');
    if (info) {
      const existing = await head().catch(() => undefined);
      if (existing) {
        if (await text('config', '--local', '--get', 'astra.layout') !== '2') throw new Error('已有 Git 仓库不属于当前任务');
        return existing;
      }
      if (await text('config', '--local', '--get', 'astra.layout').catch(() => '') !== '2')
        throw new Error('已有 Git 目录不属于当前任务');
    } else {
      await command('init', '--quiet', '--initial-branch=main', '--object-format=sha1');
      await command('config', '--local', 'astra.layout', '2');
    }
    for (const [name, value] of Object.entries({
      'user.name': 'AstraLayering', 'user.email': 'workflow@localhost', 'gc.auto': '0',
      'core.autocrlf': 'false', 'core.filemode': 'false',
    })) await command('config', '--local', name, value);
    const rules = await safeTaskPath(root, '.gitattributes', { allowMissing: true });
    await writeFile(rules, attributes, { flag: 'wx' }).catch(async error => {
      if (error.code !== 'EEXIST' || await readFile(rules, 'utf8') !== attributes) throw error;
    });
    const input = await safeTaskPath(root, 'input', { allowMissing: true });
    const originals = (await readdir(input).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [] as string[];
    })).filter(name => /^original\.[a-z0-9]+$/i.test(name)).map(name => 'input/' + name);
    for (const name of originals) await safeTaskPath(root, name);
    await command('add', '--', '.gitattributes', ...originals);
    await command('commit', '--quiet', '-m', '初始化任务');
    return head();
  }

  async function find(executionId: string, dir: string, trailer: 'Execution-Id' | 'Restore-Id' = 'Execution-Id') {
    if (!/^[a-zA-Z0-9_-]+$/.test(executionId)) throw new Error('无效的执行 ID');
    const prefix = title(dir, trailer === 'Restore-Id');
    const log = await text('log', '--fixed-strings', '--grep=' + trailer + ': ' + executionId,
      '--format=%H%x00%s%x00%(trailers:key=' + trailer + ',valueonly,separator=%x2C)%x00');
    const fields = log.split('\0');
    for (let i = 0; i + 2 < fields.length; i += 3) {
      if (fields[i + 2].trim() === executionId && fields[i + 1].startsWith(prefix)) return fields[i].trim();
    }
  }

  async function commit({ executionId, dir, summary, files, restoreOf }: Delivery) {
    const trailer = restoreOf ? 'Restore-Id' : 'Execution-Id';
    const existing = await find(executionId, dir, trailer);
    if (existing) return existing;
    if (!summary.trim() || /[\r\n\0]/.test(summary)) throw new Error('无效的步骤摘要');
    if (restoreOf && !/^[a-zA-Z0-9_-]+$/.test(restoreOf)) throw Error('无效的原执行 ID');
    const targets = [...new Set(files.map(official))];
    const tracked = restoreOf && targets.length ? await tree(await head(), targets, false) : undefined;
    const paths: string[] = [];
    for (const path of targets) {
      const target = await safeTaskPath(root, path, { allowMissing: true });
      const file = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (file && !file.isFile()) throw new Error('必须逐个提供正式文件：' + path);
      // An uncommitted draft removed by the restore has no index entry to stage.
      if (!tracked || file || tracked.has(path)) paths.push(path);
    }
    // A crash after add can leave the task index dirty. Rebuild only the index
    // from the delivered tree, leaving all in-progress workspace files intact.
    await command('read-tree', 'HEAD');
    if (paths.length) await command('add', '--all', '--', ...paths);
    const trailers = trailer + ': ' + executionId + (restoreOf ? '\nRetry-Of: ' + restoreOf : '');
    await command('commit', '--quiet', '--allow-empty', '-m', title(dir, !!restoreOf) + summary.trim(), '-m', trailers);
    return head();
  }
  async function tree(commit: string, paths: string[], recursive = true) {
    if (!oid.test(commit)) throw new Error('需要完整提交 ID');
    const data = await command('ls-tree', ...(recursive ? ['-r'] : []), '-z', commit, '--', ...paths.map(official));
    const entries = new Map<string, string>();
    for (const line of data.toString('utf8').split('\0').filter(Boolean)) {
      const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(line);
      if (!match) throw new Error('只允许读取普通产物文件');
      // A whole-tree delivery omits repository attributes and private input.
      if (!paths.length && (match[2] === '.gitattributes' || match[2].startsWith('input/'))) continue;
      entries.set(official(match[2]), match[1]);
    }
    return entries;
  }
  async function changed(commit: string) {
    if (!oid.test(commit)) throw new Error('需要完整提交 ID');
    return new Set((await command('diff', '--no-ext-diff', '--name-only', '-z', commit, '--')).toString('utf8').split('\0').filter(Boolean));
  }
  async function read(commit: string, file: string) {
    if (!oid.test(commit)) throw new Error('需要完整提交 ID');
    return command('cat-file', 'blob', commit + ':' + official(file));
  }
  // Compare actual contents, including untracked artifacts. hash-object without
  // -w stores no draft data in Git and doesn't touch the index.
  async function versions(files: readonly string[]): Promise<FileVersions> {
    const existing: string[] = [];
    const result: FileVersions = Object.create(null);
    for (const file of new Set(files.map(official))) {
      const path = await safeTaskPath(root, file, { allowMissing: true });
      const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (info && !info.isFile()) throw new Error('目标不是普通产物文件：' + file);
      if (info) existing.push(file);
      result[file] = null;
    }
    if (existing.length) {
      const hashes = (await text('hash-object', '--no-filters', '--', ...existing)).split(/\r?\n/);
      if (hashes.length !== existing.length || hashes.some(hash => !oid.test(hash))) throw Error('无法核对任务文件版本');
      existing.forEach((file, index) => { result[file] = hashes[index]; });
    }
    return result;
  }

  function conflict(file: string): never {
    throw Error('检测到未归属的手工修改，已停止还原：' + file + '。请先另存修改并核对文件后再重试。');
  }

  async function planRestore(files: string[], owned: ReadonlyMap<string, string | null | undefined>) {
    const current = await versions(files);
    if (!files.length) return current;
    const committed = await tree(await head(), files, false);
    for (const [file, hash] of Object.entries(current)) {
      // Missing deliveries can be rebuilt. Only a live, interrupted writer
      // without a stop checkpoint owns its declared paths by name alone.
      if (!hash || hash === committed.get(file)) continue;
      if (!owned.has(file) || owned.get(file) !== undefined && owned.get(file) !== hash) conflict(file);
    }
    return current;
  }

  async function restore(base: string, expected: FileVersions) {
    const paths = Object.keys(expected);
    if (!paths.length) return;
    const tracked = await tree(base, paths, false);
    const current = await versions(paths);
    const remove: string[] = [], write: string[] = [];
    for (const file of paths) {
      const target = tracked.get(file) ?? null;
      if (current[file] === target) continue; // Already restored before an interruption.
      if (current[file] !== expected[file]) conflict(file);
      if (target) write.push(file);
      else remove.push(join(root, file));
    }
    if (write.length) await command('restore', '--source=' + base, '--worktree', '--', ...write);
    for (const path of remove) await rm(path, { force: true });
  }
  return { initialize, head, find, commit, tree, changed, read, versions, planRestore, restore };
}
export type TaskHistory = ReturnType<typeof taskHistory>;

export async function prepareHistory(directory: string, options: Parameters<typeof ensureGit>[0] = {}) {
  const history = taskHistory(directory, await ensureGit(options));
  await history.initialize();
  return history;
}

// Read-only consumers never install dependencies or initialize a repository.
export const historyReader = {
  async open(root: string) {
    return taskHistory(root, await ensureGit({ installedOnly: true }));
  },
};
