import { buildParameterCatalog, PARAMETER_GROUPS, type CatalogEntry } from '../../deformer/parameter-catalog.js';
import { readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { describeBindings, type BindingQuery } from './bindings.ts';

type Args = BindingQuery & { group?: keyof typeof PARAMETER_GROUPS; includeReadOnly?: boolean };

function describe({ spec, role, physicsInput, mappings, reason }: CatalogEntry) {
  return {
    id: spec.id, name: spec.name, range: [spec.min, spec.max], default: spec.default, role,
    physicsInput: physicsInput ? true : undefined,
    vtube: mappings.length ? mappings.map(m => m.Input) : undefined, readOnly: reason,
  };
}

export function createInspectParametersTool(context: RigToolContext, lockedIds: readonly string[] = []) {
  return rigTool<Args>('inspect_paramaters', async ({ group, includeReadOnly, ...query }) => {
    const { snapshot, revision } = await readRig(context);
    if (query.include || query.sources || query.targetIds || query.pathPrefix || query.bindingStatus) {
      return { revision, ...describeBindings(snapshot, query) };
    }
    const { groups, signals, inactive } = buildParameterCatalog(snapshot, lockedIds);
    const result: Record<string, unknown> = { revision };
    for (const { key, items } of groups) {
      if (group && group !== key) continue;
      const rows = items.filter(entry => includeReadOnly || !entry.reason);
      if (rows.length || group) result[key] = rows.map(describe);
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
