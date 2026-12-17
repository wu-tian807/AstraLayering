import { buildParameterCatalog, PARAMETER_GROUPS, standardParameterIds, type CatalogEntry } from '../../deformer/parameter-catalog.js';
import { readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { describeBindings, parameterBindingSummaries, type BindingQuery, type ParameterBindingSummary } from './bindings.ts';

type Args = BindingQuery & { group?: keyof typeof PARAMETER_GROUPS; includeReadOnly?: boolean };

function describe({ spec, role, physicsInput, mappings, reason }: CatalogEntry, bindings?: ParameterBindingSummary[]) {
  return {
    id: spec.id, name: spec.name, range: [spec.min, spec.max], default: spec.default, role,
    physicsInput: physicsInput ? true : undefined,
    vtube: mappings.length ? mappings.map(m => m.Input) : undefined, readOnly: reason,
    bindings: bindings?.length ? bindings : undefined,
  };
}

export function createInspectParametersTool(context: RigToolContext, lockedIds: readonly string[] = []) {
  return rigTool<Args>('inspect_paramaters', async ({ group, includeReadOnly, ...query }) => {
    const { snapshot, revision } = await readRig(context);
    if (query.include || query.sources || query.targetIds || query.parameterIds || query.pathPrefix || query.bindingStatus) {
      const details = describeBindings(snapshot, query);
      if (details.parameters && !query.parameterIds?.length) details.standard = standardParameterIds(group);
      return { revision, ...details };
    }
    const { views, signals, inactive } = buildParameterCatalog(snapshot, lockedIds);
    const bindingMap = parameterBindingSummaries(snapshot);
    const result: Record<string, unknown> = { revision };
    if (group !== 'vtube') result.standard = standardParameterIds(group);
    if (group && group !== 'vtube') result[group] = [];
    for (const { key, items } of views[includeReadOnly ? 'all' : 'inputs'].groups) {
      if (!group || group === key) result[key] = items.map(item => describe(item, bindingMap.get(item.spec.id)));
    }
    if (!group || group === 'vtube') {
      result.vtube = Object.fromEntries(Array.from(signals, ([input, settings]) => [input, settings.map(m =>
        group === 'vtube' ? { target: m.OutputLive2D, input: [m.InputRangeLower, m.InputRangeUpper],
          output: [m.OutputRangeLower, m.OutputRangeUpper], smoothing: m.Smoothing } : m.OutputLive2D)]));
      if (inactive.length) result.inactive = inactive;
    }
    return result;
  });
}
