import { STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import { resolveGroup } from '../../deformer/mutate.js';
import { authoredBindings } from '../../deformer/validate.js';
import type { ParameterBinding, StepSnapshot } from '../../deformer/types.js';
import { layerPaths, matchesPath } from '../rig-context.ts';
import { cornerCoverage } from '../keyform-edit.ts';
import { bindingCosts, bindingParameterIds, bindingTargetIds, bindingTargetsByNode, targetPathMap } from '../rig-bindings.ts';

type Section = 'layers' | 'deformers' | 'parameters' | 'forms';
export type BindingQuery = {
  pathPrefix?: string;
  bindingStatus?: 'all' | 'bound' | 'unbound';
  include?: Section[];
  targetIds?: string[];
  sources?: string[];
  parameterIds?: string[];
};

/** Index both drivers and weight controls. */
export function bindingsByParameter(snapshot: StepSnapshot) {
  const byParam = new Map<string, ParameterBinding[]>();
  for (const binding of snapshot.parameters.bindings) {
    for (const parameterId of bindingParameterIds(binding)) {
      const list = byParam.get(parameterId) ?? [];
      list.push(binding);
      byParam.set(parameterId, list);
    }
  }
  return byParam;
}

function expandBindingKeyforms(
  snapshot: StepSnapshot,
  binding: ParameterBinding,
  paths: Map<string, string>,
  bindingsByTarget: Map<string, Set<string>>,
) {
  let group;
  try { group = resolveGroup(snapshot.forms, binding.source); }
  catch { group = undefined; }
  const { keyforms: rawKeyforms, ...rest } = binding;
  const keyforms = Object.entries(rawKeyforms).map(([slot, pose]) => {
    const indices = slot.split(',').map(Number);
    const params = Object.fromEntries(binding.axes.map((axis, index) => [axis.parameterId, axis.keys[indices[index]]]));
    if (pose === 'rest') return { slot, params, pose };
    const nodes = group?.poses[pose] ?? {};
    const targets = Object.keys(nodes).map(id => {
      const others = [...(bindingsByTarget.get(id) ?? [])].filter(other => other !== binding.id);
      return { id, path: paths.get(id) ?? id, ...(others.length ? { otherBindings: others } : {}) };
    });
    return { slot, params, pose, targets };
  });
  return { ...rest, keyforms };
}

function deformerSummary(snapshot: StepSnapshot) {
  const { deformers, parents = {}, axis, layerOverrides, glues } = snapshot.deformers;
  return { deformers, parents, axis, layerOverrides, glues };
}

export function describeBindings(
  snapshot: StepSnapshot,
  { pathPrefix, bindingStatus, include, targetIds, sources, parameterIds }: BindingQuery,
) {
  const result: Record<string, unknown> = {};
  const { deformers, parents = {}, layerOverrides = {}, glues } = snapshot.deformers;
  const hasParamsFilter = Boolean(parameterIds?.length);
  if (hasParamsFilter) {
    const known = new Set(snapshot.parameters.parameters.map(spec => spec.id));
    for (const id of parameterIds!) {
      if (!known.has(id) && !STANDARD_PARAM_IDS.has(id)) throw Error('Unknown parameter: ' + id);
    }
  }

  const sections = new Set<Section>(include);
  if (!include) {
    if (pathPrefix || bindingStatus || targetIds) sections.add('layers');
    if (targetIds) sections.add('deformers');
    if (targetIds || sources || hasParamsFilter) sections.add('parameters');
    if (targetIds || sources) sections.add('forms');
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
  if (targetIds && snapshot.parameters.version === 2) result.costs = bindingCosts(snapshot, relevant);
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
    let groups = [...snapshot.forms].filter(([, group]) => !targetIds && !sources || namedGroups.has(group)
      || Object.values(group.poses).some(pose => Object.keys(pose).some(id => relevant.has(id))));
    const selected = new Set(groups.map(([, group]) => group));
    let bindings = targetIds || sources
      ? snapshot.parameters.bindings.filter(binding => selected.has(resolveGroup(snapshot.forms, binding.source)))
      : snapshot.parameters.bindings;

    if (hasParamsFilter) {
      const requestedParams = new Set(parameterIds);
      bindings = bindings.filter(binding =>
        bindingParameterIds(binding).some(id => requestedParams.has(id))
        && (!targetIds || bindingTargetIds(snapshot, binding).some(id => relevant.has(id))));
      const matchedGroups = new Set(bindings.map(binding => {
        try { return resolveGroup(snapshot.forms, binding.source); }
        catch { return undefined; }
      }).filter(Boolean));
      groups = groups.filter(([, group]) => matchedGroups.has(group));
    }

    if (sections.has('parameters')) {
      Object.assign(result, cornerCoverage(snapshot, bindings));
      if (hasParamsFilter) {
        const involvedParams = new Set(parameterIds);
        for (const binding of bindings) {
          for (const id of bindingParameterIds(binding)) involvedParams.add(id);
        }
        const paths = targetPathMap(snapshot);
        const bindingsByTarget = bindingTargetsByNode(snapshot);
        result.parameters = snapshot.parameters.parameters.filter(spec => involvedParams.has(spec.id));
        const expanded = bindings.map(binding => expandBindingKeyforms(snapshot, binding, paths, bindingsByTarget));
        if (snapshot.parameters.version === 1) result.bindings = expanded;
        else result.slots = Object.fromEntries(expanded.map(b => [b.id, b.keyforms]));
      } else {
        const paramIds = new Set(bindings.flatMap(bindingParameterIds));
        result.parameters = targetIds || sources
          ? snapshot.parameters.parameters.filter(spec => paramIds.has(spec.id))
          : snapshot.parameters.parameters;
        if (snapshot.parameters.version === 1) result.bindings = bindings;
      }
      if (snapshot.parameters.version === 2) Object.assign(result, authoredBindings(bindings));
    }
    if (sections.has('forms')) {
      result.forms = groups.map(([source, group]) => ({
        source, id: group.id, poses: Object.keys(group.poses),
        ...(targetIds || sources ? { authored: Object.fromEntries(Object.entries(group.poses)
          .map(([pose, nodes]) => [pose, Object.keys(nodes).filter(id => !targetIds || relevant.has(id))])) } : {}),
      }));
    }
  }
  return result;
}
