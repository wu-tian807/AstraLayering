import { readShadowBindings } from '../../deformer/materials.ts';
import type { PhysicsGroupDef, StepSnapshot } from '../../deformer/types.js';
import { matchesPath, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { bindingParameterIds, bindingTargetIds, targetPathMap } from '../rig-bindings.ts';
import { physicsParts, type PhysicsContext } from '../edit_physics/author.ts';

export type PhysicsInspectArgs = {
  groupIds?: string[];
  inputParams?: string[];
  outputParams?: string[];
  targetIds?: string[];
  pathPrefix?: string;
  detail?: 'summary' | 'full';
  includeCandidates?: boolean;
};

type OutputBindingSummary = {
  bindings: string[];
  targets: { id: string; path: string }[];
};

type DownstreamEntry = {
  bindings?: string[];
  targets?: { id: string; path: string }[];
  feedsGroups?: string[];
};

/** 建立参数到下游绑定与图层/变形器目标的反查表（同时覆盖 axes 与 constraints）。 */
export function buildPhysicsOutputMap(snapshot: StepSnapshot): Map<string, OutputBindingSummary> {
  const paths = targetPathMap(snapshot);
  const byParam = new Map<string, { bindings: Set<string>; targets: Map<string, string> }>();
  const ensure = (param: string) => {
    let entry = byParam.get(param);
    if (!entry) {
      entry = { bindings: new Set(), targets: new Map() };
      byParam.set(param, entry);
    }
    return entry;
  };
  for (const binding of snapshot.parameters.bindings) {
    const targetIds = bindingTargetIds(snapshot, binding);
    for (const parameterId of bindingParameterIds(binding)) {
      const entry = ensure(parameterId);
      entry.bindings.add(binding.id);
      for (const id of targetIds) entry.targets.set(id, paths.get(id) ?? id);
    }
  }
  const result = new Map<string, OutputBindingSummary>();
  for (const [param, entry] of byParam) {
    result.set(param, {
      bindings: [...entry.bindings],
      targets: [...entry.targets.entries()].map(([id, path]) => ({ id, path })),
    });
  }
  return result;
}

/** 按物理求解顺序计算某组输出的实际下游物理组；若后续组以 100% 权重覆写同参数则停止传播。 */
function downstreamPhysicsGroups(groups: readonly PhysicsGroupDef[], groupIndex: number, param: string): string[] {
  const consumers: string[] = [];
  for (let i = groupIndex + 1; i < groups.length; i++) {
    const candidate = groups[i];
    if (candidate.inputs.some(input => input.param === param)) consumers.push(candidate.id);
    if (candidate.outputs.some(output => output.param === param && output.weight >= 100)) break;
  }
  return consumers;
}

function buildDownstream(
  group: PhysicsGroupDef,
  outputMap: Map<string, OutputBindingSummary>,
  allGroups: readonly PhysicsGroupDef[],
  groupIndex: number,
  full: boolean,
): Record<string, DownstreamEntry> | undefined {
  const downstream: Record<string, DownstreamEntry> = {};
  const seen = new Set<string>();
  for (const { param } of group.outputs) {
    if (seen.has(param)) continue;
    seen.add(param);
    const info = outputMap.get(param);
    const feedsGroups = downstreamPhysicsGroups(allGroups, groupIndex, param);
    const entry: DownstreamEntry = {
      ...(full && info?.bindings.length ? { bindings: info.bindings } : {}),
      ...(info?.targets.length ? { targets: info.targets } : {}),
      ...(feedsGroups.length ? { feedsGroups } : {}),
    };
    if (Object.keys(entry).length) downstream[param] = entry;
  }
  return Object.keys(downstream).length ? downstream : undefined;
}

/** 保持与 edit_physics 一致的纯可编辑结构（inputs / normalization / pendulum / outputs）；只读拓扑单列于 downstream。 */
export function describePhysicsGroup(
  group: PhysicsGroupDef,
  outputMap: Map<string, OutputBindingSummary>,
  detail: 'summary' | 'full',
  allGroups: readonly PhysicsGroupDef[],
  groupIndex: number,
) {
  const downstream = buildDownstream(group, outputMap, allGroups, groupIndex, detail === 'full');
  const editableOutputs = group.outputs.map(({ type: _type, ...out }) => out);
  if (detail === 'summary') {
    return {
      id: group.id,
      ...(group.name !== undefined ? { name: group.name } : {}),
      inputs: group.inputs,
      pendulumLinks: Math.max(0, group.vertices.length - 1),
      outputs: editableOutputs,
      ...(downstream ? { downstream } : {}),
    };
  }
  const { vertices, outputs: _outputs, ...rest } = group;
  return {
    ...rest,
    pendulum: vertices.slice(1).map(({ radius, mobility, delay, acceleration }) =>
      ({ length: radius, mobility, delay, acceleration })),
    outputs: editableOutputs,
    ...(downstream ? { downstream } : {}),
  };
}

function isPhysicsContext(context: RigToolContext | PhysicsContext): context is PhysicsContext {
  return 'base' in context && 'source' in context && 'drivers' in context;
}

export function createInspectPhysicsTool(context: RigToolContext | PhysicsContext) {
  return rigTool<PhysicsInspectArgs>('inspect_physics', async (args = {}) => {
    const { snapshot, revision } = await readRig(context);
    const physics = snapshot.physics ?? { version: 2 as const, kind: 'physics3' as const, fps: 60, groups: [] };
    const outputMap = buildPhysicsOutputMap(snapshot);
    const hasFilter = Boolean(args.groupIds?.length || args.inputParams?.length || args.outputParams?.length
      || args.targetIds?.length || args.pathPrefix);
    const detail = args.detail ?? (hasFilter ? 'full' : 'summary');

    const groupIdSet = args.groupIds ? new Set(args.groupIds) : undefined;
    if (groupIdSet) {
      const known = new Set(physics.groups.map(group => group.id));
      for (const id of groupIdSet) if (!known.has(id)) throw Error('Unknown physics group: ' + id);
    }
    const inputSet = args.inputParams ? new Set(args.inputParams) : undefined;
    const outputSet = args.outputParams ? new Set(args.outputParams) : undefined;
    const targetSet = args.targetIds ? new Set(args.targetIds) : undefined;
    const prefix = args.pathPrefix;

    const matched = physics.groups.flatMap((group, index) => {
      if (groupIdSet && !groupIdSet.has(group.id)) return [];
      if (inputSet && !group.inputs.some(input => inputSet.has(input.param))) return [];
      if (outputSet && !group.outputs.some(output => outputSet.has(output.param))) return [];
      if (targetSet || prefix) {
        const targets = group.outputs.flatMap(output => outputMap.get(output.param)?.targets ?? []);
        if (targetSet && !targets.some(target => targetSet.has(target.id))) return [];
        if (prefix && !targets.some(target => matchesPath(target.path, prefix))) return [];
      }
      return [describePhysicsGroup(group, outputMap, detail, physics.groups, index)];
    });

    const result: Record<string, unknown> = {
      revision,
      fps: physics.fps,
      groupCount: physics.groups.length,
      ...(isPhysicsContext(context) ? { source: context.source, drivers: context.drivers } : {}),
      groups: matched,
    };
    if (args.includeCandidates && isPhysicsContext(context)) {
      const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
      result.canvas = snapshot.canvas;
      result.candidates = physicsParts({ ...context, base: snapshot }, shadows).candidates;
    }
    return result;
  });
}
