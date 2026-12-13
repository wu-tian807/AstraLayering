import { readShadowBindings } from '../../deformer/materials.ts';
import { resolveGroup } from '../../deformer/mutate.js';
import type { StepSnapshot } from '../../deformer/types.js';
import { layerPaths, matchesPath, readRig, rigTool, type RigToolContext } from '../rig-context.ts';

type Section = 'layers' | 'deformers' | 'parameters' | 'forms' | 'shadows';
type InspectArgs = { pathPrefix?: string; bindingStatus?: 'all' | 'bound' | 'unbound'; include?: Section[];
  targetIds?: string[]; sources?: string[] };

function deformerSummary(snapshot: StepSnapshot) {
  const { deformers, parents = {}, axis, layerOverrides, glues } = snapshot.deformers;
  return { deformers, parents, axis, layerOverrides, glues };
}

export function createInspectRigTool(context: RigToolContext) {
  return rigTool<InspectArgs>('inspect_rig', async ({ pathPrefix, bindingStatus, include, targetIds, sources }) => {
    const { revision, canvas, kraPath, snapshot } = await readRig(context);
    const result: Record<string, unknown> = { revision, canvas, kraPath };
    const { deformers, parents = {}, layerOverrides = {}, glues } = snapshot.deformers;
    const sections = new Set<Section>(include);
    if (!include) {
      if (pathPrefix || bindingStatus || targetIds) sections.add('layers');
      if (targetIds) sections.add('deformers');
      if (targetIds || sources) {
        sections.add('parameters');
        sections.add('forms');
      }
      if (!sections.size) return { ...result, counts: {
        layers: snapshot.layers.length, deformers: deformers.length, parameters: snapshot.parameters.parameters.length,
        bindings: snapshot.parameters.bindings.length, forms: snapshot.forms.size,
      } };
    }
    const requested = new Set(targetIds), relevant = new Set(requested), clipIds = new Set<string>();
    if (targetIds) {
      const byId = new Map(deformers.map(node => [node.id, node]));
      const layers = new Map(snapshot.layers.map(layer => [layer.uuid, layer]));
      for (const id of requested) {
        if (!layers.has(id) && !byId.has(id)) throw Error('Unknown rig target: ' + id);
        for (let node = byId.get(id) ?? byId.get(parents[id]!); node; node = byId.get(node.parent!)) relevant.add(node.id);
        for (const clip of layerOverrides[id]?.clip?.by ?? layers.get(id)?.alphaInheritedFrom ?? []) clipIds.add(clip);
      }
    }
    if (sections.has('layers')) {
      const paths = layerPaths(snapshot);
      result.layers = snapshot.layers.flatMap(layer => {
        const path = paths.get(layer.uuid)!;
        const parentDeformer = Object.hasOwn(snapshot.deformers.parents ?? {}, layer.uuid)
          ? snapshot.deformers.parents![layer.uuid] : null;
        if ((targetIds && !requested.has(layer.uuid) && !clipIds.has(layer.uuid)) || (pathPrefix && !matchesPath(path, pathPrefix)) ||
          (bindingStatus === 'bound' && !parentDeformer) || (bindingStatus === 'unbound' && parentDeformer)) return [];
        return [{ ...layer, path, parentDeformer, ...(targetIds && layer.nodeType === 'paintlayer'
          ? { mesh: layerOverrides[layer.uuid]?.mesh ?? [2, 2], clipBy: layerOverrides[layer.uuid]?.clip?.by ?? layer.alphaInheritedFrom } : {}) }];
      });
    }
    if (sections.has('deformers')) Object.assign(result, targetIds ? {
      axis: snapshot.deformers.axis, deformers: deformers.filter(node => relevant.has(node.id)),
      parents: Object.fromEntries(Object.entries(parents).filter(([id]) => relevant.has(id))),
      layerOverrides: Object.fromEntries(Object.entries(layerOverrides).filter(([id]) => relevant.has(id))),
      glues: glues?.filter(glue => relevant.has(glue.meshA) || relevant.has(glue.meshB)),
    } : deformerSummary(snapshot));
    if (sections.has('parameters') || sections.has('forms')) {
      const namedGroups = new Set(sources?.map(source => resolveGroup(snapshot.forms, source)));
      const groups = [...snapshot.forms].filter(([, group]) => !targetIds && !sources || namedGroups.has(group)
        || Object.values(group.poses).some(pose => Object.keys(pose).some(id => relevant.has(id))));
      if (sections.has('parameters')) {
        const selected = new Set(groups.map(([, group]) => group));
        const bindings = targetIds || sources ? snapshot.parameters.bindings.filter(binding =>
          selected.has(resolveGroup(snapshot.forms, binding.source))) : snapshot.parameters.bindings;
        const paramIds = new Set(bindings.flatMap(binding => [
          ...binding.axes.map(axis => axis.parameterId), ...(binding.constraints ?? []).map(item => item.parameterId),
        ]));
        result.parameters = targetIds || sources ? snapshot.parameters.parameters.filter(spec => paramIds.has(spec.id)) : snapshot.parameters.parameters;
        result.bindings = bindings;
      }
      if (sections.has('forms')) {
        result.forms = groups.map(([source, group]) => ({
          source, id: group.id, poses: Object.keys(group.poses),
          ...(targetIds || sources ? { authored: Object.fromEntries(Object.entries(group.poses)
            .map(([pose, nodes]) => [pose, Object.keys(nodes).filter(id => !targetIds || relevant.has(id))])) } : {}),
        }));
      }
    }
    if (sections.has('shadows')) result.shadows = await readShadowBindings(context.taskRoot, context.stepDir) ?? null;
    return result;
  });
}
