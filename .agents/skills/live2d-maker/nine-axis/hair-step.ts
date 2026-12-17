import { readShadowBindings } from '../shared/deformer/materials.ts';
import { createFormGroup } from '../shared/deformer/mutate.js';
import { shadowRelations, shadowUuid } from '../shared/deformer/shadow-visibility.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { checkHeadParameters } from './angles-step.ts';
import { layerPaths, readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { hairSource, headModels, headHairStep } from '../shared/nine-axis.ts';
import { hairRounds, type HairRound } from './hair-progress.ts';

export async function prepareHairSnapshot(taskRoot: string, catalog: Pick<StepSnapshot, 'canvas' | 'layers'>, artwork: string,
  mode: 'start' | 'resume' | 'verify'): Promise<RigToolContext> {
  const stage = headModels.stage(headHairStep);
  const { base, check, seed, initialized } = await openSnapshotStage(taskRoot, stage, catalog, checkHeadParameters);
  if (!initialized) {
    if (mode === 'verify') throw Error('缺少头发关键形组');
    await seed({ ...base, forms: new Map(base.forms).set(hairSource, createFormGroup(hairSource)) });
  }
  return { taskRoot, stepDir: taskRoot, kraPath: artwork, editableParameters: [], writableForms: stage.writableForms, assertEdit: check };
}

function hairRegion(path: string): HairRound | undefined {
  const segments = path.toLowerCase().split('/').map(segment => segment.trim().replace(/^\d+(?:\.\d+)?\s+/, ''));
  const index = segments.indexOf('hair');
  if (index < 0) return;
  switch (segments[index + 1]?.trim()) {
    case 'bangs': case 'front_hair': case 'front_side_hair': return 'front';
    case 'side_hair': return 'side';
    case 'back_hair': return 'back';
    default: return 'remaining';
  }
}

export function hairRoundScopes(snapshot: StepSnapshot, round: HairRound, shadows: unknown) {
  const paths = layerPaths(snapshot), layers = snapshot.layers;
  const required = new Set<string>(), editable = new Set<string>(), shown = new Set<string>();
  const currentIndex = hairRounds.indexOf(round);
  for (const layer of layers) {
    if (layer.nodeType !== 'paintlayer') continue;
    const path = paths.get(layer.uuid)!;
    const region = hairRegion(path);
    if (!region) {
      if (path.split('/').some(segment => /^(?:\d+(?:\.\d+)?\s+)?face$/i.test(segment.trim()))) shown.add(layer.uuid);
      continue;
    }
    if (hairRounds.indexOf(region) > currentIndex) continue;
    if (layer.effectiveVisible) required.add(layer.uuid);
    shown.add(layer.uuid);
    if (region === round || currentIndex >= hairRounds.indexOf('back')) editable.add(layer.uuid);
  }

  const byId = new Map(layers.map(l => [l.uuid, l]));
  function includes(group: string, target: string) {
    for (let id: string | null = target; id; id = byId.get(id)?.parentUuid ?? null) {
      if (id === group) return true;
    }
    return false;
  }
  const touches = (ends: string[] | undefined, group: Set<string>) =>
    ends?.some(id => [...group].some(target => includes(shadowUuid(id), target)));
  for (const relation of shadowRelations(shadows)) {
    const caster = relation.casterLayerUuids, receiver = relation.receiverLayerUuids;
    if (!touches(caster, shown) || !touches(receiver, shown) ||
      !(touches(caster, editable) || touches(receiver, editable))) continue;
    editable.add(shadowUuid(relation.shadowLayerUuid));
  }
  return { required, shown, protectedIds: layers.filter(layer => !editable.has(layer.uuid)).map(layer => layer.uuid) };
}

export async function prepareHairRound(context: RigToolContext, round: HairRound) {
  const [{ snapshot }, shadows] = await Promise.all([readRig(context), readShadowBindings(context.taskRoot)]);
  const { required, shown } = hairRoundScopes(snapshot, round, shadows);
  return { scope: context, canvas: snapshot.canvas, shown, async verify() {
    const { snapshot: output } = await readRig(context);
    context.assertEdit?.(output);
    if (round === 'xy' && required.size && !output.parameters.bindings.some(b => b.source === hairSource &&
        Object.values(b.keyforms).some(name => Object.keys(output.forms.get(hairSource)?.poses[name] ?? {}).length))) {
      throw Error('头发缺少已绑定的关键形');
    }
  } };
}
