import { lstat, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readSessions, rememberSession } from '../shared/agents/session-data.ts';
import { readStepSession } from '../shared/agents/step-session.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { headHairStep, legacyHairStep } from '../shared/nine-axis.ts';
import { readStep } from '../shared/step-chain.ts';
import { nativeHeadStep } from '../shared/step-deliveries.ts';
import { readHairState } from './hair-progress.ts';

// Only a writer holding the task lock upgrades native horizontal work. In
// particular, step05_angle-xy and v2 hair.json projects are different assets.
export async function migrateHairDirectory(nine: string) {
  const old = join(nine, legacyHairStep), current = join(nine, headHairStep);
  const sessions = join(nine, 'agents', 'steps');
  const oldSession = join(sessions, legacyHairStep), session = join(sessions, headHairStep);
  const exists = async (path: string) => (await readStep(path)).status !== 'absent';
  const hasOld = await exists(old);
  if (hasOld && !await nativeHeadStep(nine, legacyHairStep)) return;
  if (!hasOld && !await exists(current)) return;
  const previous = hasOld ? old : current;
  const horizontal = await lstat(join(previous, 'forms', 'hair-x.json')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!hasOld && !horizontal) return;
  if (horizontal && !horizontal.isFile()) throw Error('旧头发关键形须为普通文件。');
  if (hasOld && await exists(current)) throw Error('存在两份原生头发模型，已保留 Step05 和旧 Step07。');
  const moveSession = await exists(oldSession);
  if (moveSession && await exists(session)) throw Error('存在两份头发会话，已保留原文件。');
  const completed = (await readStep(previous)).status === 'completed';
  if (completed && (!horizontal || (await readHairState(previous))?.progress.next !== 'done')) {
    throw Error('旧头发完成记录与左右关键形不完整，请恢复文件。');
  }
  // The CLI resolves the workspace before it opens the saved rollout. A stale
  // path here would silently lose access to the original horizontal thread.
  const agents = join(nine, 'agents'), task = dirname(nine);
  const thread = (await readStepSession(nine, moveSession ? legacyHairStep : headHairStep))?.threadId;
  const stored = thread ? (await readSessions(agents))[thread] : undefined;
  // Both renames are recoverable if interrupted before the next one.
  if (hasOld) await rename(old, current);
  if (moveSession) await rename(oldSession, session);
  if (thread && stored && fromTaskPath(task, stored.workspace) === join(old, 'workspace')) {
    await rememberSession(agents, thread, { ...stored, workspace: toTaskPath(task, join(current, 'workspace')) });
  }
  if (completed) await rename(join(current, '.completed'), join(current, '.running'));
}
