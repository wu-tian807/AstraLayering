import { standardParameter } from '../../deformer/parameter-defaults.ts';
import type { ParameterSpec } from '../../deformer/types.js';
import { parameterDescription, buildParameterCatalog, PARAMETER_GROUPS, standardParameterIds, type CatalogEntry } from '../../deformer/parameter-catalog.js';
import { readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { describeBindings, parameterBindingSummaries, type BindingQuery, type ParameterBindingSummary } from './bindings.ts';

type Args = BindingQuery & { group?: keyof typeof PARAMETER_GROUPS; includeReadOnly?: boolean };

function describe({ spec, role, keys, physicsInput, mappings, reason }: CatalogEntry, bindings?: ParameterBindingSummary[]) {
  return {
    id: spec.id, name: spec.name, description: parameterDescription(spec), range: [spec.min, spec.max], default: spec.default, role,
    keys: keys.size ? [...keys.keys()].sort((a, b) => a - b) : undefined,
    physicsInput: physicsInput ? true : undefined,
    vtube: mappings.length ? mappings.map(m => m.Input) : undefined, readOnly: reason,
    bindings: bindings?.length ? bindings : undefined,
  };
}

export function createInspectParametersTool(context: RigToolContext, lockedIds: readonly string[] = []) {
  return rigTool<Args>('inspect_paramaters', async ({ group, includeReadOnly, ...query }) => {
    const { snapshot, revision } = await readRig(context);
    const { parameters } = snapshot.parameters;
    const describeSpec = (spec: ParameterSpec) => ({ ...spec, description: parameterDescription(spec) });
    const standard = standardParameterIds(group);
    const suggestions = (ids: string[]) => ids.filter(id => !parameters.some(p => p.id === id))
      .flatMap(id => {
        const spec = standardParameter(id, parameters);
        return spec ? [describeSpec(spec)] : [];
      });
    const existingForms = [...snapshot.forms.keys()].sort();
    if (query.include || query.sources || query.targetIds || query.parameterIds || query.pathPrefix || query.bindingStatus) {
      const details = describeBindings(snapshot, query);
      if (Array.isArray(details.parameters)) {
        details.parameters = details.parameters.map(describeSpec);
        if (!query.parameterIds?.length) details.standard = standard;
        details.suggestions = suggestions(query.parameterIds ?? Object.values(standard).flat());
      }
      return { revision, ...details };
    }
    const { views, signals, inactive, positionMovement } = buildParameterCatalog(snapshot, lockedIds);
    const bindingMap = parameterBindingSummaries(snapshot);
    const result: Record<string, unknown> = { revision, forms: existingForms };
    if (group !== 'vtube') {
      result.standard = standard;
      result.suggestions = suggestions(Object.values(standard).flat());
    }
    if (group && group !== 'vtube') result[group] = [];
    for (const { key, items } of views[includeReadOnly ? 'all' : 'inputs'].groups) {
      if (!group || group === key) result[key] = items.map(item => describe(item, bindingMap.get(item.spec.id)));
    }
    if (!group || group === 'vtube') {
      result.vtube = Object.fromEntries(Array.from(signals, ([input, settings]) => [input, settings.map(m =>
        group === 'vtube' ? { target: m.OutputLive2D, input: [m.InputRangeLower, m.InputRangeUpper],
          output: [m.OutputRangeLower, m.OutputRangeUpper], smoothing: m.Smoothing } : m.OutputLive2D)]));
      if (positionMovement.Use || (group === 'vtube' && snapshot.vtube?.ModelPositionMovement)) {
        result.positionMovement = positionMovement;
      }
      if (inactive.length) result.inactive = inactive;
    }
    return result;
  });
}
