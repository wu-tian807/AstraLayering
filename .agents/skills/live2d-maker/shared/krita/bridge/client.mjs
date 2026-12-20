// Submits one Python file to a section Krita's bridge and waits for its
// result. Shared by submit.mjs (shell) and the krita tool.
import { copyFile, readFile, rename, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export class BridgeError extends Error {
  constructor(message, kind, bridge) {
    super(message);
    this.kind = kind;
    this.bridge = bridge;
  }
}

// A process may exit between publishing its reply and the client's next poll.
// Let local readers collect that reply before removing the dead bridge.
const pending = new Map();
export async function drainBridge(bridge) {
  const jobs = pending.get(bridge);
  if (jobs) await Promise.allSettled(jobs);
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };
const pollIntervalMs = 100;
// Cap each poll step so OS sleep/hibernation or NTP wall-clock jumps do not
// immediately exhaust the timeout budget on wake across macOS/Windows/Linux.
const maxTickElapsedMs = 1000;
const defaultSleep = (ms, signal) => delay(ms, undefined, signal ? { signal } : undefined);

// Polls `check()` until it returns a defined value or active wait time reaches
// `timeoutMs`. Returns `undefined` on timeout.
export async function pollUntil(check, {
  timeoutMs,
  intervalMs = pollIntervalMs,
  signal,
  now = Date.now,
  sleep = defaultSleep,
}) {
  const limitMs = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 0;
  let elapsedMs = 0, last = now();
  for (;;) {
    signal?.throwIfAborted();
    const value = await check();
    if (value !== undefined) return value;
    if (elapsedMs >= limitMs) return undefined;
    await sleep(Math.min(intervalMs, Math.max(1, limitMs - elapsedMs)), signal);
    const current = now();
    elapsedMs += Math.min(Math.max(0, current - last), maxTickElapsedMs);
    last = current;
  }
}

// Resolves to the bridge's result object ({ok, result, stdout, stderr, error,
// hints, dialogs, seconds}); throws BridgeError when there is no result.
export async function submitJob(bridge, script, options) {
  const jobs = pending.get(bridge) ?? new Set();
  pending.set(bridge, jobs);
  const result = runJob(bridge, script, options);
  jobs.add(result);
  try { return await result; }
  finally {
    jobs.delete(result);
    if (!jobs.size) pending.delete(bridge);
  }
}

async function runJob(bridge, script, {
  timeoutSeconds = 600,
  signal,
  now = Date.now,
  sleep = defaultSleep,
} = {}) {
  signal?.throwIfAborted();
  let ready;
  try { ready = JSON.parse(await readFile(join(bridge, 'ready.json'), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new BridgeError(`桥接目录没有 ready.json：${bridge}。这个 section 的 Krita 尚未启动或已经关闭，用 krita 工具 start。`, 'missing', bridge);
  }
  const exited = () => new BridgeError(`Krita 进程 ${ready.pid} 已退出，用 krita 工具 restart 重启。`, 'exit', bridge);
  if (!alive(ready.pid)) throw exited();
  const id = `${Date.now()}-${basename(script).replace(/[^\w.-]/g, '_').replace(/\.py$/, '')}-${randomUUID().slice(0, 8)}`;
  const jobs = ready.jobs ?? join(bridge, 'jobs'), staged = join(jobs, `${id}.py.tmp`);
  try {
    await copyFile(script, staged);
    signal?.throwIfAborted();
    await rename(staged, join(jobs, `${id}.py`));
  } catch (error) {
    if (error.code === 'ENOENT' && !alive(ready.pid)) throw exited();
    throw error;
  }
  const readReply = async () => {
    try { return { id, ...JSON.parse(await readFile(join(jobs, `${id}.json`), 'utf8')) }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  const reply = await pollUntil(async () => {
    const result = await readReply();
    if (result || alive(ready.pid)) return result;
    const final = await readReply();
    if (final) return final;
    throw new BridgeError(`Krita 进程 ${ready.pid} 在执行 ${id} 时退出（脚本可能使它崩溃）。用 krita 工具 restart 重启；未保存的文档和 session 变量已丢失，从已保存的文件重新打开。`, 'exit', bridge);
  }, { timeoutMs: timeoutSeconds * 1000, intervalMs: pollIntervalMs, signal, now, sleep });
  if (reply !== undefined) return reply;
  const running = await stat(join(jobs, `${id}.running`)).then(() => true, () => false);
  const final = await readReply();
  if (final) return final;
  if (running) throw new BridgeError(`任务 ${id} 超过 ${timeoutSeconds} 秒仍在执行，Krita 的界面线程被它占用，之后的任务会排队；结果仍会写到 ${join(jobs, id + '.json')}。确认卡死时用 krita 工具 restart。`, 'timeout', bridge);
  throw new BridgeError(`任务 ${id} 在 ${timeoutSeconds} 秒内没有收到执行结果，可能仍在排队。`, 'queued', bridge);
}
