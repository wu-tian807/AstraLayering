import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { headModels, legacyHairStage } from '../shared/nine-axis.ts';
import { bodyStages } from '../body-nine-axis/physics-stage.ts';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { shadowArtifacts } from '../shared/shadow.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';

export async function angleArtwork(taskRoot: string) {
  const { status } = await readStep(join(taskRoot, 'shadow/step01_mask'));
  if (status === 'completed' && await hasFile(join(taskRoot, kraTaskPaths.characterShadowed))) return kraTaskPaths.characterShadowed;
  return kraTaskPaths.characterAssembled;
}

// The authoring tools, Studio and both exporters must agree about which
// steps share the input document and which step owns an editable copy.
function headStage(step: string) {
  if (step.startsWith('body-nine-axis/')) return bodyStages.find(stage => stage.path === step);
  if (step === legacyHairStage.path) return legacyHairStage;
  return headModels.ids.map(id => headModels.stage(id)).find(stage => stage.path === step);
}

export async function headModelArtwork(taskRoot: string, step: string) {
  const stage = headStage(step);
  if (stage) return stage.artwork ?? angleArtwork(taskRoot);
}

export function shadowBindingsPath(root: string, step?: string) {
  const normalized = step && toTaskPath(root, step);
  if (normalized?.startsWith('facial-rig/')) {
    const preEyeDetail = normalized === 'facial-rig/step01_artwork'
      || normalized === 'facial-rig/step02_clean-overlays'
      || normalized === 'facial-rig/step03_mouth'
      || normalized === 'facial-rig/step04_brows';
    const candidates = normalized === 'facial-rig/step01_artwork'
      ? ['facial-rig/step01_artwork/shadows.json']
      : preEyeDetail
        ? ['facial-rig/step02_clean-overlays/shadows.json', 'facial-rig/step01_artwork/shadows.json']
        : ['facial-rig/step05_eye-detail/shadows.json', 'facial-rig/step02_clean-overlays/shadows.json', 'facial-rig/step01_artwork/shadows.json'];
    for (const candidate of candidates) {
      if (existsSync(join(root, candidate))) return candidate;
    }
  }
  return (normalized && headStage(normalized)?.shadowPath) || shadowArtifacts.bindings;
}
