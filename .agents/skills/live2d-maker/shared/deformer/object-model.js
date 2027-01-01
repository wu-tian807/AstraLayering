import {
  fail, shape, id, record, list, oneOf, finite,
  range, unique, identified, requireRef, layerCatalog, parameterFields, metadata, parameterSpec,
  constraint, gridFields, checkGrid, checkConstraints, checkSource, checkTargetFields, own, orderedForms,
} from './model-schema.js';

// Current object-owned grids and single-axis BlendShape deltas.
const typedParameter = shape({ ...parameterFields, kind: oneOf('ordinary', 'blend_shape') }, metadata);
const objectParameters = shape({
  version: oneOf(2), kind: oneOf('parameters'),
  parameters: identified((value, path) => parameterSpec(value, path, typedParameter)),
  objects: record(shape({}, {
    grid: shape(gridFields),
    blendShapes: record(shape({
      source: id, deltas: list(shape({ value: finite, pose: id })),
    }, { constraints: list(constraint) })),
  })),
});
function checkObject(node, { grid, blendShapes }, specs, resolve, kinds, layers) {
  const path = '$.objects[' + JSON.stringify(node) + ']';
  const kind = kinds?.get(node) ?? (layers?.has(node) ? 'mesh' : undefined);
  if (kinds && layers && !kind) fail('REFERENCE', path, 'unknown object ' + node);
  function checkForms(source, names, field, additive) {
    checkSource(source, field + '.source');
    if (!resolve) return;
    const group = resolve(source, field + '.source');
    for (const name of new Set(names)) {
      if (name === 'rest') continue;
      if (!Object.hasOwn(group.poses, name)) fail('REFERENCE', field, 'missing pose ' + name + ' in ' + source);
      const pose = group.poses[name];
      if (!Object.hasOwn(pose, node)) continue;
      const fields = pose[node];
      if (kind) checkTargetFields(kind, fields, node, field);
      if (additive && (fields.visible !== undefined || fields.glueIntensity !== undefined ||
          fields.rotation?.reflectX || fields.rotation?.reflectY)) {
        fail('BLEND_CHANNEL', field, 'switches, reflections and Glue require ordinary keys');
      }
    }
  }
  if (grid) {
    checkGrid(grid, path + '.grid', specs);
    for (const [i, axis] of grid.axes.entries()) {
      if (specs.get(axis.parameterId).kind !== 'ordinary') {
        fail('PARAMETER_KIND', path + '.grid.axes[' + i + ']', axis.parameterId + ' is not an ordinary axis');
      }
    }
    checkForms(grid.source, Object.values(grid.keyforms), path + '.grid', false);
  }
  for (const [driver, shape] of Object.entries(blendShapes ?? {})) {
    const field = path + '.blendShapes[' + JSON.stringify(driver) + ']';
    requireRef(specs, driver, field);
    const spec = specs.get(driver);
    if (spec.kind !== 'blend_shape') fail('PARAMETER_KIND', field, driver + ' requires a dedicated blend_shape parameter');
    let previous = -Infinity;
    for (const { value } of shape.deltas) {
      range(spec.min, spec.max)(value, field);
      if (value === 0) fail('DEFAULT', field, 'zero is always rest');
      if (value <= previous) fail('ORDER', field, 'delta keys must strictly increase');
      previous = value;
    }
    checkConstraints(shape.constraints, field, specs);
    const controllers = new Set();
    for (const [i, c] of (shape.constraints ?? []).entries()) {
      const key = field + '.constraints[' + i + ']';
      unique(controllers, c.parameterId, key);
      if (c.parameterId === driver || c.weights.some(w => w > 1)) {
        fail('CONSTRAINT', key, 'use a different parameter and weights in [0,1]');
      }
    }
    checkForms(shape.source, shape.deltas.map(d => d.pose), field, true);
  }
}

export function validate(doc, resolve, kinds, layers, poseIds) {
  const result = objectParameters(doc, '$');
  const specs = new Map(result.parameters.map(p => [p.id, p]));
  for (const [i, spec] of result.parameters.entries()) {
    if (spec.kind !== 'blend_shape') continue;
    const path = '$.parameters[' + i + ']';
    if (poseIds.has(spec.id)) fail('PARAMETER_KIND', path, spec.id + ' is an ordinary pose parameter');
    if (spec.default !== 0) fail('DEFAULT', path, spec.id + ' requires a zero BlendShape base');
  }
  const catalog = layerCatalog(layers, true);
  for (const [node, object] of Object.entries(result.objects)) {
    checkObject(node, object, specs, resolve, kinds, catalog);
  }
  return result;
}

// Shapes omit their fixed neutral key. Sampling and display include it.
export function blendAxis(parameterId, { deltas }) {
  const keys = [0, ...deltas.map(d => d.value)].sort((a, b) => a - b);
  return { parameterId, keys, interpolation: 'linear', outOfRange: 'clamp' };
}

export function* objectAxes({ grid, blendShapes }) {
  if (grid) yield* grid.axes;
  for (const [id, shape] of Object.entries(blendShapes ?? {})) yield blendAxis(id, shape);
}
export function* grids(doc) {
  for (const [id, { grid }] of Object.entries(doc.objects)) if (grid) yield [id, grid];
}

export function* objectTables({ grid, blendShapes }) {
  if (grid) yield grid;
  yield* Object.values(blendShapes ?? {});
}

export function* tables(doc) {
  for (const object of Object.values(doc.objects)) yield* objectTables(object);
}

export function visitTables(doc, visit) {
  for (const [id, object] of Object.entries(doc.objects)) {
    if (object.grid) visit(id, object.grid.axes, object.grid);
    for (const [driver, shape] of Object.entries(object.blendShapes ?? {})) visit(id, [blendAxis(driver, shape)], shape);
  }
}

export const controlLattices = true;
export const groupMasks = true;

export function tracks(parameters, lookup, only, add) {
  for (const id of only === undefined ? Object.keys(parameters.objects) : [only]) {
    const object = own(parameters.objects, id);
    if (!object) continue;
    if (object.grid) {
      const group = lookup(object.grid.source);
      add(id, object.grid, orderedForms(object.grid, key => own(own(group, key), id)));
    }
    for (const [parameterId, shape] of Object.entries(object.blendShapes ?? {})) {
      const group = lookup(shape.source);
      const axis = blendAxis(parameterId, shape);
      const forms = shape.deltas.map(({ pose }) => own(own(group, pose), id));
      forms.splice(axis.keys.indexOf(0), 0, undefined);
      add(id, { axes: [axis], constraints: shape.constraints }, forms, true);
    }
  }
}
