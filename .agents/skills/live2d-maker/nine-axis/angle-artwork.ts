import { join } from 'node:path';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';

export async function angleArtwork(taskRoot: string) {
  const { status } = await readStep(join(taskRoot, 'shadow/step01_mask'));
  if (status === 'completed' && await hasFile(join(taskRoot, kraTaskPaths.characterShadowed))) return kraTaskPaths.characterShadowed;
  return kraTaskPaths.characterAssembled;
}
