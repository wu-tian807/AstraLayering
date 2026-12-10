import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { partSteps } from '../step-paths.js';
import { invalidatePartArtifacts } from './part-steps.ts';
import { clearAllRoleSessions } from './role-session.ts';

export const preparationHash = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
export const fileHash = async (path: string): Promise<string> => preparationHash(await readFile(path));

export const standardChoiceRequired = '首次准备人物参考图时，请选择 --standard（允许重绘姿态、眼口和手部）或 --no-standard（保留原姿态，按需去背景）。自动接续头部九轴的 --live 需要 --standard。';

// The person preparation mode is the output of the preparation options step.
export const preparationOptionsPath = (references: string) => join(dirname(references), partSteps.options, 'options.json');
export async function readPreparationOptions(directory: string): Promise<boolean | undefined> {
  const path = preparationOptionsPath(directory);
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const standard = (JSON.parse(text) as { standard?: unknown })?.standard;
  if (typeof standard !== 'boolean') throw new Error(`无效的 preparation 选项：${path}`);
  return standard;
}

// A newly published reference resets the layering that depends on it.
export async function clearPreparedParts(directory: string): Promise<void> {
  await invalidatePartArtifacts(directory, partSteps.initial);
  await clearAllRoleSessions(directory, '参考图变化：重置分层会话');
  await rm(join(directory, 'observations'), { recursive: true, force: true });
}
