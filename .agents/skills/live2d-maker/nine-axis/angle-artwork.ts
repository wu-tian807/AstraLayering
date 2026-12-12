import { join } from 'node:path';
import { headModels, legacyHairStage } from '../shared/nine-axis.ts';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';

export async function angleArtwork(taskRoot: string) {
  const { status } = await readStep(join(taskRoot, 'shadow/step01_mask'));
  if (status === 'completed' && await hasFile(join(taskRoot, kraTaskPaths.characterShadowed))) return kraTaskPaths.characterShadowed;
  return kraTaskPaths.characterAssembled;
}

// The authoring tools, Studio and both exporters must agree about which
// steps share the input document and which step owns an editable copy.
export async function headModelArtwork(taskRoot: string, step: string) {
  if (step === legacyHairStage.path) return legacyHairStage.artwork;
  for (const id of headModels.ids) {
    const stage = headModels.stage(id);
    if (stage.path === step) return stage.artwork ?? angleArtwork(taskRoot);
  }
}
