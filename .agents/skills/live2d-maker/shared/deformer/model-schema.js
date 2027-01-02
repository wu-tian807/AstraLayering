export class DeformerValidationError extends Error {
  constructor(code, path, message) {
    super(path + ': ' + message);
    this.name = 'DeformerValidationError';
    this.code = code;
    this.path = path;
  }
}

export function fail(code, path, message) {
  throw new DeformerValidationError(code, path, message);
}

export function object(value, path) {
  if (!value || typeof value !== 'object' ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail('TYPE', path, 'expected a JSON object');
  }
  return value;
}

export function shape(required, optional = {}, extra) {
  return (value, path) => {
    const keys = Object.keys(object(value, path));
    for (const key of Object.keys(required)) {
      if (!keys.includes(key)) fail('REQUIRED', path + '.' + key, 'missing required field');
    }
    return Object.fromEntries(keys.map(key => {
      const field = path + '.' + key;
      const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : extra;
      if (!check) fail('UNKNOWN_FIELD', field, 'unexpected field');
      return [key, check(value[key], field)];
    }));
  };
}

export function text(value, path) {
  if (typeof value !== 'string') fail('TYPE', path, 'expected a string');
  return value;
}
export function id(value, path) {
  if (!text(value, path).trim()) fail('EMPTY_ID', path, 'expected a nonempty identifier');
  return value;
}
export function record(check) {
  return (value, path) => Object.fromEntries(Object.keys(object(value, path)).map(key => {
    const field = path + '[' + JSON.stringify(key) + ']';
    id(key, field);
    return [key, check(value[key], field, key)];
  }));
}
export function list(check) {
  return (value, path) => {
    if (!Array.isArray(value)) fail('TYPE', path, 'expected an array');
    const items = [];
    const length = value.length;
    for (let i = 0; i < length; i++) {
      const field = path + '[' + i + ']';
      if (!Object.hasOwn(value, i)) fail('REQUIRED', field, 'missing array element');
      items.push(check(value[i], field));
    }
    return items;
  };
}
export function oneOf(...values) {
  return (value, path) => {
    if (!values.includes(value)) fail('ENUM', path, 'expected one of ' + values.join(', '));
    return value;
  };
}
export function finite(value, path) {
  if (!Number.isFinite(value)) fail('NUMBER', path, 'expected a finite number');
  return value;
}
export function range(min, max) {
  return (value, path) => {
    finite(value, path);
    if (value < min || value > max) fail('RANGE', path, 'expected a value in [' + min + ', ' + max + ']');
    return value;
  };
}
export function positive(value, path) {
  if (finite(value, path) <= 0) fail('RANGE', path, 'expected a positive value');
  return value;
}
export function integer(value, path) {
  if (!Number.isSafeInteger(value)) fail('INTEGER', path, 'expected a safe integer');
  return value;
}
export function dimension(value, path) {
  return positive(integer(value, path), path);
}
export function tuple(size, check) {
  return (value, path) => {
    if (!Array.isArray(value) || value.length !== size) fail('LENGTH', path, 'expected ' + size + ' coordinates');
    return list(check)(value, path);
  };
}
export function unique(seen, key, path) {
  if (seen.has(key)) fail('DUPLICATE', path, 'duplicate identifier ' + key);
  seen.add(key);
}
export function identified(check) {
  return (value, path) => {
    const ids = new Set();
    return list((item, field) => {
      const result = check(item, field);
      unique(ids, result.id, field + '.id');
      return result;
    })(value, path);
  };
}
export function requireRef(table, key, path) {
  if (!table.has(key)) fail('REFERENCE', path, 'unknown identifier ' + key);
}
export const bool = oneOf(true, false);

export function layerCatalog(layers, paintOnly = false) {
  if (layers === undefined) return;
  const ids = new Set();
  for (const layer of layers) {
    if (typeof layer === 'string') ids.add(layer);
    else if (!paintOnly || !layer.nodeType || layer.nodeType === 'paintlayer') ids.add(layer.uuid);
  }
  return ids;
}

export const parameterFields = { id, min: finite, max: finite, default: finite };
export const metadata = { name: text, description: text, repeat: bool };

export function parameterSpec(value, path, parse) {
  const spec = parse(value, path);
  positive(spec.max - spec.min, path + '.max');
  range(spec.min, spec.max)(spec.default, path + '.default');
  return spec;
}

function orderedKeys(value, path) {
  const keys = list(finite)(value, path);
  if (!keys.length) fail('LENGTH', path, 'expected at least one key');
  for (let i = 1; i < keys.length; i++) {
    if (keys[i] <= keys[i - 1]) fail('ORDER', path + '[' + i + ']', 'keys must strictly increase');
  }
  return keys;
}
const axis = shape({ parameterId: id, keys: orderedKeys }, {
  interpolation: oneOf('linear', 'step'), outOfRange: oneOf('disable', 'clamp'),
});
export const constraint = shape({ parameterId: id, keys: orderedKeys, weights: list(range(0, Infinity)) });
export const gridFields = { source: id, axes: list(axis), keyforms: record(id) };

export function checkGrid(b, path, specs, neutralIndex) {
  if (!b.axes.length) fail('LENGTH', path + '.axes', 'expected at least one axis');
  const seen = new Set();
  let combinations = 1;
  for (const [i, a] of b.axes.entries()) {
    const field = path + '.axes[' + i + ']';
    unique(seen, a.parameterId, field + '.parameterId');
    requireRef(specs, a.parameterId, field + '.parameterId');
    const spec = specs.get(a.parameterId);
    a.keys.forEach((key, j) => range(spec.min, spec.max)(key, field + '.keys[' + j + ']'));
    combinations *= a.keys.length;
    a.interpolation ??= 'linear';
    a.outOfRange ??= 'disable';
  }
  const slots = Object.keys(b.keyforms);
  // Canonical, in-bounds, distinct tuples plus cardinality prove full coverage
  // without expanding an untrusted Cartesian product.
  for (const slot of slots) {
    const indices = slot.split(',');
    if (indices.length !== b.axes.length || indices.some((n, i) =>
      !/^(0|[1-9]\d*)$/.test(n) || Number(n) >= b.axes[i].keys.length)) {
      fail('KEYFORM_INDEX', path + '.keyforms[' + JSON.stringify(slot) + ']', 'invalid axis-index tuple');
    }
  }
  if (slots.length !== combinations) fail('COVERAGE', path + '.keyforms', 'incomplete Cartesian keyforms');
  checkDefaultSlots(b, specs, path, neutralIndex);
}

export function checkConstraints(constraints, path, specs) {
  for (const [i, c] of (constraints ?? []).entries()) {
    const field = path + '.constraints[' + i + ']';
    requireRef(specs, c.parameterId, field + '.parameterId');
    const spec = specs.get(c.parameterId);
    c.keys.forEach((key, j) => range(spec.min, spec.max)(key, field + '.keys[' + j + ']'));
    if (c.keys.length !== c.weights.length) fail('LENGTH', field + '.weights', 'expected one weight per key');
  }
}

// Each axis contributes at most two positive weights. Inspect the already
// validated tuples so this check never allocates another Cartesian product.
function defaultAxisSlots(axis, value) {
  const { keys } = axis;
  const hi = keys.findIndex(key => key >= value);
  if (hi >= 0 && keys[hi] === value) return { exact: true, weights: new Map([[hi, 1]]) };
  if (hi <= 0) {
    if (axis.outOfRange === 'disable') return null;
    return { weights: new Map([[hi === 0 ? 0 : keys.length - 1, 1]]) };
  }
  const t = axis.interpolation === 'step' ? 0 : (value - keys[hi - 1]) / (keys[hi] - keys[hi - 1]);
  return { weights: new Map([[hi - 1, 1 - t], [hi, t]]) };
}

function checkDefaultSlots(b, specs, path, neutralIndex) {
  const active = b.axes.map(a => defaultAxisSlots(a, specs.get(a.parameterId).default));
  if (active.some(axis => !axis) || active.every(axis => axis.exact)) return;
  let count = 0, activeIndex, allRest = true;
  for (const [slot, pose] of Object.entries(b.keyforms)) {
    const indices = slot.split(',').map(Number);
    let weight = 1, index = 0, stride = 1;
    for (const [i, key] of indices.entries()) {
      weight *= active[i].weights.get(key) ?? 0;
      if (weight === 0) break;
      // Cubism flattens key indices with the first axis varying fastest.
      index += key * stride;
      stride *= b.axes[i].keys.length;
    }
    if (weight > 0) {
      count++;
      activeIndex = index;
      if (pose !== 'rest') allRest = false;
    }
  }
  if (!allRest && !(count === 1 && activeIndex === neutralIndex)) {
    fail('DEFAULT', path + '.keyforms', 'non-neutral binding at the parameter defaults');
  }
}

export function checkSource(source, path) {
  const parts = source.split('/');
  if (source.includes('\\') || /^[A-Za-z]:/.test(source) || parts.some(p => !p || p === '.' || p === '..') ||
      (parts.length > 1 && (parts.at(-2) !== 'forms' || !/^.+\.json$/.test(parts.at(-1))))) {
    fail('SOURCE', path, 'expected a group ID or task-relative forms file');
  }
}

export const channelFields = {
  geometry: ['points', 'rotation'], visible: ['visible'], opacity: ['opacity'], drawOrder: ['drawOrder'],
  color: ['multiplyColor', 'screenColor'], glueIntensity: ['glueIntensity'],
};
const appearance = ['visible', 'opacity', 'multiplyColor', 'screenColor'];
const latticeFields = ['cols', 'rows', 'points'];
const allowedFields = {
  glue: new Set(['glueIntensity']),
  warp: new Set([...latticeFields, ...appearance]),
  rotation: new Set(['rotation', ...appearance]),
  mesh: new Set([...latticeFields, ...appearance, 'drawOrder']),
};

export function checkTargetFields(kind, fields, node, path) {
  for (const field of Object.keys(fields)) {
    if (!allowedFields[kind].has(field)) fail('TARGET_TYPE', path, kind + ' target ' + node + ' cannot write ' + field);
  }
}

export const own = (record, id) => record && Object.hasOwn(record, id) ? record[id] : undefined;

export function orderedForms({ axes, keyforms }, read) {
  const poses = [];
  for (const [tuple, key] of Object.entries(keyforms)) {
    let index = 0, stride = 1;
    for (const [axis, value] of tuple.split(',').entries()) {
      index += Number(value) * stride;
      stride *= axes[axis].keys.length;
    }
    poses[index] = key === 'rest' ? undefined : read(key);
  }
  return poses;
}
