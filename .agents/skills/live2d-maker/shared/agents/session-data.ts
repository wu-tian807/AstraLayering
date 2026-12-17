import { chmod, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Harness } from './models.ts';
import { fromTaskPath, safeTaskPath } from '../task-paths.ts';
import { atomicJson } from '../atomic-json.ts';
import type { ExecutionPaths } from './workspace.ts';

export type StoredSession = { harness: Harness; data: string; workspace: string; rollout?: string };

export async function readSessions(root: string): Promise<Record<string, StoredSession>> {
  try { return JSON.parse(await readFile(join(root, 'sessions.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
}

// All adapters share one registry and write queue. Native histories stay in the
// original session directory when a later turn gets a new request-log directory.
const writes = new Map<string, Promise<void>>();
export async function rememberSession(root: string, id: string, session: StoredSession): Promise<void> {
  const next = (writes.get(root) || Promise.resolve()).catch(() => {}).then(async () => {
    const records = await readSessions(root); records[id] = session;
    const file = join(root, 'sessions.json'), temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(records, null, 2), { mode: 0o600 }); await rename(temporary, file);
  });
  writes.set(root, next);
  try { await next; } finally { if (writes.get(root) === next) writes.delete(root); }
}

export type NativeSession = StoredSession & { threadId: string };

export async function readNativeSession(directory: string): Promise<NativeSession | undefined> {
  const path = await safeTaskPath(directory, 'session.json', { allowMissing: true });
  const value = await readFile(path, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (value === undefined) return;
  const record: NativeSession = JSON.parse(value);
  if (!record.threadId || !['codex', 'agv', 'claude'].includes(record.harness)) throw new Error('原生会话记录无效');
  return record;
}

// Each assigned agent owns one native history, independent of its number of requests.
export function sessionStore(paths: ExecutionPaths, logDirectory?: string) {
  const local = paths.session;
  const root = local ?? resolve(logDirectory ?? join(paths.directory, 'agents'));
  return {
    root,
    requests: local ? join(local, 'requests') : root,
    data: (request: string) => join(local ?? request, 'cli-data'),
    async lookup(id: string | undefined) {
      if (!local) return id ? (await readSessions(root))[id] : undefined;
      const saved = await readNativeSession(local);
      if (saved?.threadId !== id) throw new Error('请求与已分配的原生会话不匹配');
      return saved;
    },
    async save(id: string, value: StoredSession) {
      if (!local) return rememberSession(root, id, value);
      const prior = await readNativeSession(local);
      if (prior && (prior.harness !== value.harness || prior.threadId !== id))
        throw new Error('更换原生会话必须分配新的 Agent 编号');
      await atomicJson(join(local, 'session.json'), { ...value, threadId: id });
    },
  };
}

function within(root: string, path: string, allowRoot = false) {
  const rel = relative(root, path);
  return (allowRoot || !!rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel);
}

export async function resolveSession(root: string, taskRoot: string, session: StoredSession): Promise<StoredSession> {
  const data = fromTaskPath(taskRoot, session.data), workspace = fromTaskPath(taskRoot, session.workspace);
  if (!within(resolve(root), resolve(data))) throw Error('CLI 会话目录不在当前任务记录目录内');
  if (!within(resolve(taskRoot), resolve(workspace), true)) throw Error('CLI 工作目录不在当前任务目录内');
  if (!within(await realpath(root), await realpath(data))) throw Error('CLI 会话目录不在当前任务记录目录内');
  if (!within(await realpath(taskRoot), await realpath(workspace), true)) throw Error('CLI 工作目录不在当前任务目录内');
  let rollout: string | undefined;
  if (session.rollout) {
    rollout = fromTaskPath(taskRoot, session.rollout);
    if (!within(data, rollout) || !within(await realpath(data), await realpath(rollout)) || !(await stat(rollout)).isFile())
      throw Error('CLI 历史文件不在当前会话数据目录内');
    rollout = await realpath(rollout);
  }
  return { ...session, data, workspace, ...(rollout ? { rollout } : {}) };
}

async function credentialBytes(source: string): Promise<Buffer | undefined> {
  try { return await readFile(source); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

export async function credentialRevision(source: string): Promise<string | null> {
  const bytes = await credentialBytes(source);
  return bytes ? createHash('sha256').update(bytes).digest('hex') : null;
}

// Track only the explicitly named source, so a CLI's own token refresh survives
// subsequent turns until the user's original login actually changes.
export async function syncCredential(data: string, source: string, target: string): Promise<void> {
  const file = join(data, 'credential-sources.json'), key = relative(data, target), sourcePath = resolve(source);
  let records: Record<string, { source: string; revision: string | null }>;
  try { records = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; records = {}; }
  const bytes = await credentialBytes(sourcePath);
  const revision = bytes ? createHash('sha256').update(bytes).digest('hex') : null;
  const previous = records[key];
  let targetExists = true;
  try { await stat(target); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; targetExists = false; }
  if (bytes && (!targetExists || !previous || previous.source !== sourcePath || previous.revision !== revision)) {
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, bytes, { mode: 0o600 }); await rename(temporary, target); await chmod(target, 0o600);
  } else if (!bytes && (!previous || previous.revision)) {
    // On upgrade establish the native source as authoritative; later, a known
    // source disappearing is a logout. If it was absent throughout, retain a
    // credential created by the private CLI itself.
    await rm(target, { force: true });
  }
  if (!previous || previous.source !== sourcePath || previous.revision !== revision) {
    records[key] = { source: sourcePath, revision };
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(records), { mode: 0o600 }); await rename(temporary, file);
  }
}
