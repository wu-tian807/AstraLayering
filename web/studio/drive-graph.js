// Pure structural drive graph connecting motion tracks, parameters, and cascading physics3 groups.
// Follows Live2D Cubism / VTube Studio runtime semantics:
// - Standing active drivers = ParamBreath + idle motion curves (propagated through physics cascades).
// - Trigger clips are tracked separately for impact lookup without misclassifying passive physics as active.

export const PHYSICS_KIND_META = Object.freeze({
  passive: Object.freeze({ short: '无源', label: '无源物理（头身/五官驱动）', chip: 'chip-passive' }),
  active: Object.freeze({ short: '有源', label: '有源物理（呼吸/待机驱动）', chip: 'chip-active' }),
  mixed: Object.freeze({ short: '混合', label: '无源 + 有源混合', chip: 'chip-mixed' }),
});

function collectMotionCurves(motions, animations) {
  const byMotion = new Map();
  const idleParamSources = new Map([['ParamBreath', ['呼吸']]]);
  const triggerParamSources = new Map();
  const refs = motions?.motions ?? [];
  for (const ref of refs) {
    const doc = animations instanceof Map ? animations.get(ref.source) : animations?.[ref.source];
    const params = [];
    if (doc?.Curves) {
      const seen = new Set();
      for (const curve of doc.Curves) {
        if (curve.Target !== 'Parameter' || seen.has(curve.Id)) continue;
        seen.add(curve.Id);
        params.push(curve.Id);
      }
    }
    byMotion.set(ref.id, { ref, params });
    const label = `${ref.name || ref.id}(${ref.role === 'idle' ? 'idle' : 'trigger'})`;
    const bucket = ref.role === 'idle' ? idleParamSources : triggerParamSources;
    for (const id of params) {
      const list = bucket.get(id) ?? [];
      if (!list.includes(label)) list.push(label);
      bucket.set(id, list);
    }
  }
  return { byMotion, idleParamSources, triggerParamSources };
}

export function buildDriveGraph({ motions = null, animations = null, physics = null } = {}) {
  const groups = physics?.groups ?? [];
  const groupById = new Map(groups.map(g => [g.id, g]));
  const { byMotion, idleParamSources, triggerParamSources } = collectMotionCurves(motions, animations);

  // Map each physics output parameter to its owning physics group.
  const outputOwner = new Map();
  for (const g of groups) {
    for (const out of g.outputs ?? []) outputOwner.set(out.param, g.id);
  }

  // Propagate standing passive vs active flags along physics group cascades.
  const flagsByGroup = new Map(groups.map(g => [g.id, { passive: false, active: false }]));
  for (let pass = 0; pass <= groups.length; pass++) {
    let changed = false;
    for (const g of groups) {
      const flags = flagsByGroup.get(g.id);
      const prevP = flags.passive, prevA = flags.active;
      for (const inp of g.inputs ?? []) {
        const owner = outputOwner.get(inp.param);
        if (owner && owner !== g.id) {
          const upstream = flagsByGroup.get(owner);
          if (upstream?.passive) flags.passive = true;
          if (upstream?.active) flags.active = true;
        } else if (idleParamSources.has(inp.param)) {
          flags.active = true;
        } else {
          flags.passive = true;
        }
      }
      if (flags.passive !== prevP || flags.active !== prevA) changed = true;
    }
    if (!changed) break;
  }

  const groupKinds = new Map();
  const groupInputs = new Map();
  // Build downstream adjacency (groupA -> groupB when groupB reads groupA's output).
  const downstreamEdges = new Map(groups.map(g => [g.id, new Set()]));
  for (const g of groups) {
    const flags = flagsByGroup.get(g.id);
    const kind = flags.active && flags.passive ? 'mixed' : flags.active ? 'active' : 'passive';
    groupKinds.set(g.id, kind);
    groupInputs.set(g.id, (g.inputs ?? []).map(inp => {
      const owner = outputOwner.get(inp.param);
      if (owner && owner !== g.id) {
        downstreamEdges.get(owner)?.add(g.id);
        const up = flagsByGroup.get(owner);
        const upKind = up?.active && up?.passive ? 'mixed' : up?.active ? 'active' : 'passive';
        return { param: inp.param, kind: upKind, sources: [`上游 ${owner}`], triggerSources: [] };
      }
      if (idleParamSources.has(inp.param)) {
        return {
          param: inp.param,
          kind: 'active',
          sources: [...idleParamSources.get(inp.param)],
          triggerSources: [...(triggerParamSources.get(inp.param) ?? [])],
        };
      }
      return {
        param: inp.param,
        kind: 'passive',
        sources: [],
        triggerSources: [...(triggerParamSources.get(inp.param) ?? [])],
      };
    }));
  }

  const groupsForParams = params => {
    const paramSet = new Set(params);
    const directIds = new Set();
    for (const g of groups) {
      if ((g.inputs ?? []).some(inp => paramSet.has(inp.param))) directIds.add(g.id);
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
