import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { BridgeError, submitJob, type BridgeResult } from './bridge/client.mjs';
import type { SectionKrita } from './section-krita.ts';

function currentBridge(krita: SectionKrita): string {
  const bridge = krita.bridge;
  if (!bridge) throw new BridgeError('Krita 在提交前已退出', 'exit');
  return bridge;
}

function bridgeFailure(stage: string, reply: BridgeResult): Error {
  const detail = reply.error?.trim() || reply.stderr?.trim() || reply.hints?.filter(h => h.trim()).join('\n')
    || reply.dialogs?.map(d => d.title).join('、') || '桥接未返回成功结果';
  return Error(`Krita ${stage}失败：${detail}\n${JSON.stringify({ id: reply.id, ok: reply.ok,
    error: reply.error, stderr: reply.stderr, dialogs: reply.dialogs, hints: reply.hints })}`, { cause: reply });
}

/** Drain startup recovery independently of asset work; also usable as a native
 * bridge probe. A recovery dialog on this no-op is cancelled by the shared
 * bridge. Require a clean second no-op before opening the source document.
 */
export async function prepareKritaBridge(krita: SectionKrita, signal?: AbortSignal): Promise<BridgeResult> {
  signal?.throwIfAborted();
  await krita.reserve(signal); await krita.start(signal);
  const temporary = await mkdtemp(join(tmpdir(), 'krita-startup-'));
  try {
    const script = join(temporary, 'startup.py');
    await writeFile(script, "result = {'startup': True}\n");
    const bridge = currentBridge(krita);
    let reply = await submitJob(bridge, script, { signal });
    const completed = (r: BridgeResult) => r.result !== null && typeof r.result === 'object'
      && (r.result as { startup?: unknown }).startup === true;
    const recoveryOnly = !reply.ok && completed(reply) && !reply.error?.trim() && !reply.stderr?.trim()
      && !!reply.dialogs?.length && reply.dialogs.every(d => d.class === 'QDialog' && /^Recover Files(?:\s+[–-]\s+Krita)?$/.test(d.title));
    if (recoveryOnly) reply = await submitJob(bridge, script, { signal });
    if (reply.ok !== true || !completed(reply) || reply.dialogs?.length || reply.error?.trim() || reply.stderr?.trim())
      throw bridgeFailure('启动检查', reply);
    return reply;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export type ReadOnlyJobServices = { prepare?: typeof prepareKritaBridge; submit?: typeof submitJob };

// Only for internal reads and rebuildable exports. Never replay agent scripts.
// A queued read may be waiting on someone else's edit in a shared instance.
export async function submitReadOnlyJob(krita: SectionKrita, script: string, signal?: AbortSignal, {
  prepare = prepareKritaBridge, submit = submitJob, dedicated = false,
}: ReadOnlyJobServices & { dedicated?: boolean } = {}) {
  let bridge = krita.bridge;
  const run = async () => {
    await prepare(krita, signal);
    signal?.throwIfAborted();
    bridge = currentBridge(krita);
    return submit(bridge, script, { signal });
  };
  try { return await run(); }
  catch (error) {
    if (!(error instanceof BridgeError) || signal?.aborted) throw error;
    const failedBridge = error.bridge ?? bridge ?? krita.bridge ?? null;
    if (!dedicated && error.kind !== 'exit' && krita.bridge && krita.bridge === failedBridge) throw error;
    console.warn(`Krita 只读任务 ${basename(script)} 未取得结果，重启后重试一次（${error.kind ?? 'bridge'}）`);
    await krita.restart(signal, { ifBridge: failedBridge });
    return run();
  }
}
