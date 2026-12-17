import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { headModels, legacyHairStage } from '../shared/nine-axis.ts';
import { bodyStages } from '../body-nine-axis/physics-stage.ts';
import { facialRigSteps } from '../shared/facial-rig.ts';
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

export function shadowBindingsPath(root: string, step?: string): string {
  const normalized = step && toTaskPath(root, step);
  if (normalized?.startsWith('default-motion/')) {
    try {
      const raw = JSON.parse(readFileSync(join(root, normalized, 'source.json'), 'utf8'));
      if (typeof raw?.shadows === 'string' && existsSync(join(root, raw.shadows))) return raw.shadows;
      if (typeof raw?.upstream === 'string' && !raw.upstream.startsWith('default-motion/')) {
        return shadowBindingsPath(root, raw.upstream);
      }
    } catch {
      // Fall through to candidate scan when source.json is absent or unreadable.
    }
    const candidates = [
      'facial-rig/step05_eye-detail/shadows.json',
      'facial-rig/step02_clean-overlays/shadows.json',
      'facial-rig/step01_artwork/shadows.json',
      'body-nine-axis/step06_body-shading/shadows.json',
      'nine-axis/step08_jaw-line/shadows.json',
      'nine-axis/step06_head-accessories/shadows.json',
    ];
    for (const candidate of candidates) {
      if (existsSync(join(root, candidate))) return candidate;
    }
  }
  if (normalized?.startsWith('facial-rig/')) {
    const stepId = posix.basename(normalized);
    const index = (facialRigSteps as readonly string[]).indexOf(stepId);
    const activeSteps = index >= 0
      ? facialRigSteps.slice(0, index + 1).reverse()
      : [stepId, 'step05_eye-detail', 'step02_clean-overlays', 'step01_artwork'];
    const candidates = [
      ...new Set(activeSteps.map(id => `facial-rig/${id}/shadows.json`)),
      'body-nine-axis/step06_body-shading/shadows.json',
      'nine-axis/step08_jaw-line/shadows.json',
      'nine-axis/step06_head-accessories/shadows.json',
    ];
    for (const candidate of candidates) {
      if (existsSync(join(root, candidate))) return candidate;
    }
  }
  return (normalized && headStage(normalized)?.shadowPath) || shadowArtifacts.bindings;
}
