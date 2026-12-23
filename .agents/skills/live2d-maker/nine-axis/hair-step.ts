import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { layerSemanticSegments } from '../shared/layer-names.ts';
import { checkHeadParameters } from './angles-step.ts';
import { layerPaths, readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { headModels, headHairStep } from '../shared/nine-axis.ts';
import { hairRounds, type HairRound } from './hair-progress.ts';

export async function prepareHairSnapshot(taskRoot: string, catalog: Pick<StepSnapshot, 'canvas' | 'layers'>, artwork: string,
  _mode: 'start' | 'resume' | 'verify'): Promise<RigToolContext> {
  const stage = headModels.stage(headHairStep);
  const { check } = await openSnapshotStage(taskRoot, stage, catalog, checkHeadParameters);
  return { taskRoot, stepDir: taskRoot, kraPath: artwork, assertEdit: check };
}

function hairRegion(path: string): HairRound | undefined {
  const segments = layerSemanticSegments(path, { characterOnly: true });
  const index = segments.indexOf('hair');
  if (index < 0) return;
  switch (segments[index + 1]) {
    case 'bangs': case 'front_hair': case 'front_side_hair': return 'front';
    case 'side_hair': return 'side';
    case 'back_hair': return 'back';
    default: return 'remaining';
  }
}

export function hairRoundScopes(snapshot: StepSnapshot, round: HairRound) {
  const paths = layerPaths(snapshot), shown = new Set<string>();
  const currentIndex = hairRounds.indexOf(round);
  for (const layer of snapshot.layers) {
    if (layer.nodeType !== 'paintlayer') continue;
    const path = paths.get(layer.uuid)!;
    const region = hairRegion(path);
    if (!region) {
      if (layerSemanticSegments(path, { characterOnly: true }).includes('face')) shown.add(layer.uuid);
      continue;
    }
    if (hairRounds.indexOf(region) > currentIndex) continue;
    shown.add(layer.uuid);
  }
  return { shown };
}

export async function prepareHairRound(context: RigToolContext, round: HairRound) {
  const { snapshot } = await readRig(context);
  const { shown } = hairRoundScopes(snapshot, round);
  return { scope: context, canvas: snapshot.canvas, shown, async verify() {
    const { snapshot: output } = await readRig(context);
    context.assertEdit?.(output);
  } };
}
