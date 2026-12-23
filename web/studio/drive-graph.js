import { t } from '../i18n.js';
// Pure structural drive graph connecting motion tracks, parameters, and cascading physics3 groups.
// Follows Live2D Cubism / VTube Studio runtime semantics:
// - Standing active drivers = ParamBreath + idle motion curves (propagated through physics cascades).
// - Trigger clips are tracked separately for impact lookup without misclassifying passive physics as active.

export const PHYSICS_KIND_META = Object.freeze({
  passive: Object.freeze({ get short() { return t('driveGraph.passive'); }, get label() { return t('driveGraph.passiveLabel'); }, chip: 'chip-passive' }),
  active: Object.freeze({ get short() { return t('driveGraph.active'); }, get label() { return t('driveGraph.activeLabel'); }, chip: 'chip-active' }),
  mixed: Object.freeze({ get short() { return t('catalog.mixed'); }, get label() { return t('driveGraph.mixedLabel'); }, chip: 'chip-mixed' }),
});

function collectMotionCurves(motions, animations, descriptors) {
  const byMotion = new Map();
  const idleParamSources = new Map([['ParamBreath', [t('catalog.breath')]]]);
  const triggerParamSources = new Map();
  const refs = motions?.motions ?? [];
  for (const ref of refs) {
    const doc = animations instanceof Map ? animations.get(ref.source) : animations?.[ref.source];
    const compiled = descriptors?.find(d => d.id === ref.id);
    const params = [...(compiled?.params ?? [])];
    if (!compiled && doc?.Curves) {
      const seen = new Set();
      for (const curve of doc.Curves) {
        if (curve.Target !== 'Parameter' || seen.has(curve.Id)) continue;
        seen.add(curve.Id);
        params.push(curve.Id);
      }
    }
    byMotion.set(ref.id, { ref, params });
    const label = `${ref.name || ref.id}(${t(ref.role === 'idle' ? 'driveGraph.idle' : 'driveGraph.trigger')})`;
    const bucket = ref.role === 'idle' ? idleParamSources : triggerParamSources;
    for (const id of params) {
      const list = bucket.get(id) ?? [];
      if (!list.includes(label)) list.push(label);
      bucket.set(id, list);
    }
  }
  return { byMotion, idleParamSources, triggerParamSources };
}

function mergeKind(current, next) {
  return !current || current === next ? next : 'mixed';
}

export function buildDriveGraph({ descriptors = null, motions = null, animations = null, physics = null } = {}) {
  const groups = physics?.groups ?? [];
  const groupById = new Map(groups.map(g => [g.id, g]));
  const { byMotion, idleParamSources, triggerParamSources } = collectMotionCurves(motions, animations, descriptors);

  const groupKinds = new Map();
  const groupInputs = new Map();
  const directReaders = new Map();
  const downstreamEdges = new Map(groups.map(g => [g.id, new Set()]));
  const writers = new Map();
  const overwritten = new Set();

  // PhysicsRuntime reads each group's inputs before applying its outputs, in file order.
  for (const g of groups) {
    let groupKind;
    const inputs = [];
    for (const { param, weight = 100 } of g.inputs ?? []) {
      if (weight === 0) {
        inputs.push({ param, kind: 'passive', sources: [], triggerSources: [] });
        continue;
      }
      const sources = [];
      const triggerSources = [];
      if (!overwritten.has(param)) {
        if (!directReaders.has(param)) directReaders.set(param, new Set());
        directReaders.get(param).add(g.id);
        sources.push(...(idleParamSources.get(param) ?? []));
        triggerSources.push(...(triggerParamSources.get(param) ?? []));
      }
      let kind = sources.length ? 'active' : undefined;
      for (const upstream of writers.get(param) ?? []) {
        downstreamEdges.get(upstream.id).add(g.id);
        sources.push(t('driveGraph.upstream', { value: upstream.name || upstream.id }));
        kind = mergeKind(kind, groupKinds.get(upstream.id));
      }
      kind ??= 'passive';
      inputs.push({ param, kind, sources, triggerSources });
      groupKind = mergeKind(groupKind, kind);
    }
    groupInputs.set(g.id, inputs);
    groupKinds.set(g.id, groupKind ?? 'passive');

    // Partial writes blend with the current value. Only a full write cuts earlier paths.
    for (const { param, weight = 100 } of g.outputs ?? []) {
      if (weight === 0) continue;
      if (!writers.has(param)) writers.set(param, new Set());
      if (weight >= 100) {
        writers.get(param).clear();
        overwritten.add(param);
      }
      writers.get(param).add(g);
    }
  }

  const groupsForParams = params => {
    const directIds = new Set();
    for (const param of params) {
      for (const id of directReaders.get(param) ?? []) directIds.add(id);
    }
    const downstreamIds = new Set();
    const queue = [...directIds];
    while (queue.length) {
      const current = queue.shift();
      for (const next of downstreamEdges.get(current) ?? []) {
        if (directIds.has(next) || downstreamIds.has(next)) continue;
        downstreamIds.add(next);
        queue.push(next);
      }
    }
    const toRefs = ids => groups.filter(g => ids.has(g.id)).map(g => ({
      id: g.id,
      name: g.name || g.id,
      kind: groupKinds.get(g.id) ?? 'passive',
    }));
    const direct = toRefs(directIds);
    const downstream = toRefs(downstreamIds);
    return { direct, downstream, all: [...direct, ...downstream] };
  };

  const motionGroups = new Map();
  for (const [id, { params }] of byMotion) motionGroups.set(id, groupsForParams(params));

  return {
    groupKinds,
    kindOfGroup(id) { return groupKinds.get(id) ?? 'passive'; },
    inputsOfGroup(id) { return groupInputs.get(id) ?? []; },
    groupsOfMotion(id) { return motionGroups.get(id) ?? { direct: [], downstream: [], all: [] }; },
    groupsForParams,
    groupById,
    counts() {
      const counts = { all: groups.length, passive: 0, active: 0, mixed: 0 };
      for (const g of groups) counts[groupKinds.get(g.id) ?? 'passive']++;
      return counts;
    },
  };
}
