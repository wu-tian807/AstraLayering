import type { ParameterBinding, ParameterSpec } from '../../deformer/types.js';
import { parameterDescription, buildParameterCatalog, standardParameterIds, type CatalogEntry, type ParameterGroup } from '../../deformer/parameter-catalog.js';
import { parameterTool, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { summarizeBindings } from '../rig-bindings.ts';
import { describeBindings, bindingsByParameter, type BindingQuery } from './bindings.ts';

type Args = BindingQuery & { group?: ParameterGroup; includeReadOnly?: boolean };

function describe({ spec, role, keys, physicsInput, reason }: CatalogEntry, version: 1 | 2, bindings?: ParameterBinding[]) {
  return {
    id: spec.id, kind: spec.kind, name: spec.name, description: parameterDescription(spec), range: [spec.min, spec.max], default: spec.default, role,
    keys: keys.size ? [...keys.keys()].sort((a, b) => a - b) : undefined,
    physicsInput: physicsInput ? true : undefined,
    readOnly: reason,
    ...(bindings?.length && summarizeBindings(bindings, version, true)),
  };
}

export function createInspectParametersTool(context: RigToolContext, lockedIds: readonly string[] = []) {
  return parameterTool(context, rigTool<Args>('inspect_paramaters', async ({ group, includeReadOnly, ...query }) => {
    const { snapshot, revision } = await readRig(context);
    const describeSpec = (spec: ParameterSpec) => ({ ...spec, description: parameterDescription(spec) });
    const standard = standardParameterIds(group);
    const existingForms = [...snapshot.forms.keys()].sort();
    if (query.include || query.sources || query.targetIds || query.parameterIds || query.pathPrefix || query.bindingStatus) {
      const details = describeBindings(snapshot, query);
      if (Array.isArray(details.parameters)) {
        details.parameters = details.parameters.map(describeSpec);
        if (!query.parameterIds?.length) details.standard = standard;
      }
      return { revision, ...('parameters' in details ? { parameterVersion: snapshot.parameters.version } : {}), ...details };
    }
    const { views } = buildParameterCatalog(snapshot, lockedIds);
    const bindingMap = bindingsByParameter(snapshot);
    const result: Record<string, unknown> = { revision, parameterVersion: snapshot.parameters.version, forms: existingForms, standard };
    if (group) result[group] = [];
    for (const { key, items } of views[includeReadOnly ? 'all' : 'inputs'].groups) {
      if (!group || group === key) result[key] = items.map(item => describe(item, snapshot.parameters.version, bindingMap.get(item.spec.id)));
    }
    return result;
  }), { descriptionFile: 'description.v1.md' });
}
