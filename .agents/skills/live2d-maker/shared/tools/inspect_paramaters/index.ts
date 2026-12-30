import type { ParameterSpec } from '../../deformer/types.js';
import { parameterDescription, buildParameterCatalog, standardParameterIds, type CatalogEntry, type ParameterGroup } from '../../deformer/parameter-catalog.js';
import { parameterTool, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { parameterTargets, summarizeBindings } from '../rig-bindings.ts';
import { describeBindings, type BindingQuery } from './bindings.ts';

type Args = BindingQuery & { group?: ParameterGroup; includeReadOnly?: boolean };

function describe({ spec, role, keys, physicsInput, reason }: CatalogEntry, targets: ReturnType<typeof parameterTargets>) {
  const use = targets.get(spec.id);
  return {
    id: spec.id, kind: spec.kind, name: spec.name, description: parameterDescription(spec), range: [spec.min, spec.max], default: spec.default, role,
    keys: keys.size ? [...keys.keys()].sort((a, b) => a - b) : undefined,
    physicsInput: physicsInput ? true : undefined,
    readOnly: reason,
    ...(use && (use.bindings.length ? summarizeBindings(use.bindings, true) : { targetIds: [...use.targetIds] })),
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
    const targets = parameterTargets(snapshot);
    const result: Record<string, unknown> = { revision, parameterVersion: snapshot.parameters.version, forms: existingForms, standard };
    if (group) result[group] = [];
    for (const { key, items } of views[includeReadOnly ? 'all' : 'inputs'].groups) {
      if (!group || group === key) result[key] = items.map(item => describe(item, targets));
    }
    return result;
  }), { descriptionFile: 'description.v1.md' });
}
