import {
  fail, shape, id, list, oneOf, range, integer, identified,
  requireRef, layerCatalog, parameterFields, metadata, parameterSpec, constraint, gridFields,
  checkGrid, checkConstraints, checkSource, channelFields, checkTargetFields, own, orderedForms,
} from './model-schema.js';

// Read-only compatibility for the original untyped parameter document.
// Owners and the neutral pose of a weighted binding are inferred here only.
const legacyParameter = shape(parameterFields, metadata);
const binding = shape({ id, ...gridFields, mode: oneOf('primary', 'blend') }, {
  baseKeyIndex: integer, constraints: list(constraint),
});
const parse = shape({
  version: oneOf(1), kind: oneOf('parameters'), parameters: identified((value, path) => parameterSpec(value, path, legacyParameter)), bindings: identified(binding),
});

function checkTargets(b, form, owners, targetKinds, layers, path) {
  for (const pose of new Set(Object.values(b.keyforms))) {
    if (pose === 'rest') continue;
    if (!Object.hasOwn(form.poses, pose)) fail('REFERENCE', path + '.keyforms', 'missing pose ' + pose + ' in ' + b.source);
    for (const [node, fields] of Object.entries(form.poses[pose])) {
      if (targetKinds || layers) {
        const kind = targetKinds ? (targetKinds.get(node) ?? 'mesh') : (layers.has(node) ? 'mesh' : undefined);
        if (kind === 'mesh' && layers) requireRef(layers, node, path + '.keyforms');
        if (kind) checkTargetFields(kind, fields, node, path + '.keyforms.' + pose);
      }
      if (b.mode !== 'primary') continue;
      if (!owners.has(node)) owners.set(node, new Map());
      const claimed = owners.get(node);
      for (const [channel, keys] of Object.entries(channelFields)) {
        if (!keys.some(key => Object.hasOwn(fields, key))) continue;
        const owner = claimed.get(channel);
        if (owner !== undefined && owner !== b.id) {
          fail('PRIMARY_CONFLICT', path + '.keyforms', node + '.' + channel + ' already driven by ' + owner);
        }
        claimed.set(channel, b.id);
      }
    }
  }
}

export function validate(doc, resolve, kinds, layers) {
  const result = parse(doc, '$');
  const specs = new Map(result.parameters.map(p => [p.id, p]));
  const catalog = layerCatalog(layers);
  const owners = new Map();
  for (const [i, b] of result.bindings.entries()) {
    const path = '$.bindings[' + i + ']';
    checkSource(b.source, path + '.source');
    if (b.baseKeyIndex !== undefined || b.constraints !== undefined) {
      if (b.mode !== 'blend') fail('MODE', path, 'baseKeyIndex and constraints require blend mode');
      if (b.baseKeyIndex !== undefined) range(0, Object.keys(b.keyforms).length - 1)(b.baseKeyIndex, path + '.baseKeyIndex');
    }
    checkGrid(b, path, specs, b.baseKeyIndex);
    checkConstraints(b.constraints, path, specs);
    if (resolve) checkTargets(b, resolve(b.source, path + '.source'), owners, kinds, catalog, path);
  }
  return result;
}

export function* grids(doc, resolve) {
  for (const binding of doc.bindings) {
    const poses = resolve(binding.source)?.poses;
    if (!poses) continue;
    const targets = new Set(Object.values(binding.keyforms).flatMap(name => Object.keys(own(poses, name) ?? {})));
    for (const id of targets) yield [id, binding];
  }
}

export function tables(doc) {
  return doc.bindings;
}

export function visitTables(doc, visit) {
  for (const b of doc.bindings) visit(b.id, b.axes, b);
}

export const controlLattices = false;
export const groupMasks = false;

export function tracks({ bindings }, lookup, only, add) {
  for (const b of bindings) {
    const group = lookup(b.source);
    const poses = orderedForms(b, name => own(group, name));
    const ids = only === undefined ? new Set(poses.flatMap(p => Object.keys(p ?? {}))) : [only];
    for (const id of ids) {
      add(id, b, poses.map(p => own(p, id)), b.mode === 'blend', own(poses[b.baseKeyIndex], id));
    }
  }
}
