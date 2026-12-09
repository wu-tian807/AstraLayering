import { constants, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertStepPolicy, equalJson, resolveGroup, validateSnapshot } from './mutate.js';
import { DeformerValidationError, validateFormGroup, validateParameters } from './validate.js';

export { assertStepPolicy };
export const STEP_FILES = Object.freeze({
  deformers: 'deformers.json', parameters: 'parameters.json', physics: 'physics.json', vtube: 'vtube.json', formsDir: 'forms',
});

function fail(code, path, message) { throw new DeformerValidationError(code, path, message); }
const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
const fileKey = path => caseInsensitive ? path.toLowerCase() : path;
function inside(base, path) {
  const rel = relative(base, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
function rejectTraversal(path) {
  if (path.includes('\0') || path.split(/[\\/]/).includes('..')) fail('PATH', path, 'invalid path component');
}

async function layout(taskRoot, stepDir) {
  rejectTraversal(taskRoot);
  rejectTraversal(stepDir);
  const lexicalRoot = resolve(taskRoot);
  if (!(await lstat(lexicalRoot)).isDirectory()) fail('PATH', taskRoot, 'expected a task directory');
  const root = await realpath(lexicalRoot), requested = resolve(lexicalRoot, stepDir);
  const step = inside(lexicalRoot, requested) ? join(root, relative(lexicalRoot, requested)) : requested;
  if (!inside(root, step)) fail('PATH', stepDir, 'step outside task');
  return { root, step, formsDir: join(step, STEP_FILES.formsDir) };
}

function formPath({ root, step, formsDir }, source) {
  if (typeof source !== 'string' || !source.trim()) fail('SOURCE', 'forms', 'expected source identifier');
  rejectTraversal(source);
  const parts = source.split('/');
  if (source.includes('\\') || /^[A-Za-z]:/.test(source) || parts.some(p => !p || p === '.') ||
      (parts.length > 1 && (parts.at(-2) !== 'forms' || !/^.+\.json$/.test(parts.at(-1))))) {
    fail('SOURCE', source, 'expected a group ID or relative forms file');
  }
  if (parts.length === 1) return join(formsDir, source + '.json');
  return join(parts.length === 2 ? step : root, source);
}

// Inspect each existing ancestor, including dangling links. Missing descendants
// are allowed only while planning a save or looking up an optional document.
async function inspect(root, path, kind, optional = false) {
  if (!inside(root, path)) fail('PATH', path, 'outside task');
  const parts = relative(root, path).split(sep).filter(Boolean);
  let current = root;
  for (let i = -1; i < parts.length; i++) {
    if (i >= 0) current = join(current, parts[i]);
    let stat;
    try { stat = await lstat(current); }
    catch (error) {
      if (optional && error.code === 'ENOENT') return false;
      throw error;
    }
    const directory = i < parts.length - 1 || kind === 'directory';
    if (directory ? !stat.isDirectory() : !stat.isFile()) {
      fail('PATH', current, directory ? 'expected a plain directory' : 'expected a regular file');
    }
  }
  if (!inside(root, await realpath(path))) fail('PATH', path, 'resolved outside task');
  return true;
}

async function readDocument(root, path, optional = false) {
  if (!await inspect(root, path, 'file', optional)) return undefined;
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (optional && error.code === 'ENOENT') return undefined; throw error; }
  try {
    if (!(await file.stat()).isFile()) fail('PATH', path, 'expected a regular file');
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}
function inferCanvas(layers) {
  let width = 1, height = 1;
  for (const { bbox } of layers) if (bbox) {
    width = Math.max(width, Math.ceil(bbox[2]));
    height = Math.max(height, Math.ceil(bbox[3]));
  }
  return [width, height];
}

export async function loadStepSnapshot(taskRoot, stepDir, layers, { canvas = inferCanvas(layers) } = {}) {
  const paths = await layout(taskRoot, stepDir), { root, step } = paths;
  await inspect(root, step, 'directory');
  const read = (key, optional) => readDocument(root, join(step, STEP_FILES[key]), optional);
  const [deformers, paramDoc, physics, vtube] = await Promise.all([
    read('deformers'), read('parameters'), read('physics', true), read('vtube', true),
  ]);
  const parameters = validateParameters(paramDoc), forms = new Map(), byFile = new Map();
  for (const { source } of parameters.bindings) {
    const path = formPath(paths, source);
    if (!byFile.has(path)) byFile.set(path, await readDocument(root, path));
    forms.set(source, byFile.get(path));
  }
  return validateSnapshot({ canvas: [...canvas], layers: structuredClone(layers), deformers, parameters, forms,
    ...(physics !== undefined && { physics }), ...(vtube !== undefined && { vtube }),
  });
}

async function atomicWrite(root, path, json) {
  await inspect(root, dirname(path), 'directory');
  await inspect(root, path, 'file', true);
  const temp = join(dirname(path), '.tmp.' + randomUUID());
  const file = await open(temp, 'wx');
  try {
    try { await file.writeFile(json, 'utf8'); }
    finally { await file.close(); }
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function saveStepSnapshot(taskRoot, stepDir, snapshot, { writableForms, upstream, policy } = {}) {
  if (policy !== undefined && !upstream) fail('POLICY', 'policy', 'policy requires an upstream snapshot');
  if (upstream && policy) assertStepPolicy(upstream, snapshot, policy);
  const checked = validateSnapshot(snapshot);
  const paths = await layout(taskRoot, stepDir), { root, step, formsDir } = paths;
  await inspect(root, step, 'directory', true);
  const writes = new Map(), removals = [], byFile = new Map();
  const writable = writableForms && new Set(writableForms.map(entry => fileKey(formPath(paths, entry))));
  for (const [source, doc] of checked.forms) {
    const path = formPath(paths, source), key = fileKey(path);
    if (byFile.has(key) && !equalJson(doc, byFile.get(key))) fail('POLICY', source, 'conflicting aliases of one file');
    byFile.set(key, doc);
    if (!inside(formsDir, path) || (writable && !writable.has(key))) {
      const existing = await readDocument(root, path, true);
      if (existing === undefined || !equalJson(validateFormGroup(existing), doc)) {
        fail('POLICY', source, 'read-only form is missing or differs from disk');
      }
    } else {
      await inspect(root, path, 'file', true);
      writes.set(path, doc);
    }
  }
  for (const { source } of checked.parameters.bindings) {
    if (!equalJson(byFile.get(fileKey(formPath(paths, source))), resolveGroup(checked.forms, source))) {
      fail('REFERENCE', source, 'binding would resolve to a different or missing file on reload');
    }
  }
  for (const key of ['deformers', 'parameters', 'physics', 'vtube']) {
    const path = join(step, STEP_FILES[key]);
    const exists = await inspect(root, path, 'file', true);
    if (checked[key] !== undefined) writes.set(path, checked[key]);
    else if (exists) removals.push(path);
  }
  // Complete all permission checks and serialization before creating directories.
  const files = Array.from(writes, ([path, doc]) => [path, JSON.stringify(doc, null, 2) + '\n']);
  for (const dir of new Set(files.map(([path]) => dirname(path)))) {
    if (!await inspect(root, dir, 'directory', true)) await mkdir(dir, { recursive: true });
    await inspect(root, dir, 'directory');
  }
  for (const [path, json] of files) await atomicWrite(root, path, json);
  for (const path of removals) {
    if (await inspect(root, path, 'file', true)) await unlink(path);
  }
}
