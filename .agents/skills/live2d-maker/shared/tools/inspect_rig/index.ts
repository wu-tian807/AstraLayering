import { readShadowBindings } from '../../deformer/materials.ts';
import type { StepSnapshot } from '../../deformer/types.js';
import { layerPaths, matchesPath, readRig, rigTool, type RigToolContext } from '../rig-context.ts';

type Section = 'layers' | 'deformers' | 'parameters' | 'forms' | 'shadows';
type InspectArgs = { pathPrefix?: string; bindingStatus?: 'all' | 'bound' | 'unbound'; include?: Section[] };

export function deformerSummary(snapshot: StepSnapshot) {
  const { deformers, parents = {}, axis, layerOverrides, glues } = snapshot.deformers;
  return { deformers, parents, axis, layerOverrides, glues };
}

export function createInspectRigTool(context: RigToolContext) {
  return rigTool<InspectArgs>('inspect_rig', async ({ pathPrefix, bindingStatus = 'all', include }) => {
    const { revision, canvas, kraPath, snapshot } = await readRig(context);
    const has = (section: Section) => !include || include.includes(section);
    const result: Record<string, unknown> = { revision, canvas, kraPath };
    if (has('layers')) {
      const paths = layerPaths(snapshot);
      result.layers = snapshot.layers.flatMap(layer => {
        const path = paths.get(layer.uuid)!;
        const parentDeformer = Object.hasOwn(snapshot.deformers.parents ?? {}, layer.uuid)
          ? snapshot.deformers.parents![layer.uuid] : null;
        if ((pathPrefix && !matchesPath(path, pathPrefix)) ||
          (bindingStatus === 'bound' && !parentDeformer) || (bindingStatus === 'unbound' && parentDeformer)) return [];
        return [{ ...layer, path, parentDeformer }];
      });
    }
    if (has('deformers')) Object.assign(result, deformerSummary(snapshot));
    if (has('parameters')) {
      result.parameters = snapshot.parameters.parameters;
      result.bindings = snapshot.parameters.bindings;
    }
    if (has('forms')) {
      result.forms = [...snapshot.forms].map(([source, group]) => ({
        source, id: group.id, poses: Object.keys(group.poses),
      }));
    }
    if (has('shadows')) result.shadows = await readShadowBindings(context.taskRoot, context.stepDir) ?? null;
    return result;
  });
}
