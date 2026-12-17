import { requireCurrentLayout } from '../../workflow/layout.ts';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
export const preparationHash = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
export const fileHash = async (path: string): Promise<string> => preparationHash(await readFile(path));

export const standardChoiceRequired = '首次准备人物参考图时，请选择 --standard（允许重绘姿态、眼口和手部）或 --no-standard（保留原姿态，按需去背景）。自动接续头部九轴的 --live 需要 --standard。';

export async function readPreparationOptions(directory: string): Promise<boolean | undefined> {
  return (await requireCurrentLayout(directory))?.standard;
}
