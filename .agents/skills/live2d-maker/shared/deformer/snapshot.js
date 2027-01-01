import { constants, lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { equalJson, resolveGroup } from './mutate.js';
import { validateModel } from './model-validation.js';
import { DeformerValidationError, animationSource, expressionSource, validateExpression3Document, validateExpressionDocument, validateFormGroup, validateMotion3Document, validateMotionDocument, validateParameters, validateSnapshot } from './validate.js';

import { formSources, formTables, requireAuthoringParameters } from './parameter-catalog.js';

export const STEP_FILES = Object.freeze({
  deformers: 'deformers.json', parameters: 'parameters.json', physics: 'physics.json', vtube: 'vtube.json',
  motions: 'motions.json', expressions: 'expressions.json', formsDir: 'forms', animationsDir: 'animations', expressionsDir: 'expressions',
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
  return { root, step, formsDir: join(step, STEP_FILES.formsDir), animationsDir: join(step, STEP_FILES.animationsDir),
    expressionsDir: join(step, STEP_FILES.expressionsDir) };
}

// Binding sources can be local IDs, local forms/*.json or task-relative files.
// Use the same interpretation for loading, inheritance and dependency lists.
export function stepFormSource(stepDir, source) {
  rejectTraversal(stepDir);
  if (isAbsolute(stepDir) || /^[A-Za-z]:/.test(stepDir)) fail('PATH', stepDir, 'expected a task-relative step');
  if (typeof source !== 'string' || !source.trim()) fail('SOURCE', 'forms', 'expected source identifier');
  rejectTraversal(source);
  const parts = source.split('/');
  if (source.includes('\\') || /^[A-Za-z]:/.test(source) || parts.some(p => !p || p === '.') ||
      (parts.length > 1 && (parts.at(-2) !== 'forms' || !/^.+\.json$/.test(parts.at(-1))))) {
    fail('SOURCE', source, 'expected a group ID or relative forms file');
  }
  const step = stepDir.split(sep).join('/');
  if (parts.length === 1) return posix.join(step, STEP_FILES.formsDir, source + '.json');
  return parts.length === 2 ? posix.join(step, source) : source;
}

export function stepAnimationSource(stepDir, source) {
  rejectTraversal(stepDir);
  if (isAbsolute(stepDir) || /^[A-Za-z]:/.test(stepDir)) fail('PATH', stepDir, 'expected a task-relative step');
  const parts = animationSource(source).split('/');
  const step = stepDir.split(sep).join('/');
  if (parts.length === 1) return posix.join(step, STEP_FILES.animationsDir, source + '.motion3.json');
  return parts.length === 2 ? posix.join(step, source) : source;
}

function animationPath({ root, step }, source) {
  return join(root, stepAnimationSource(relative(root, step), source));
}

function inheritMotions(fromStep, snapshot) {
  const animations = new Map();
  const manifest = snapshot.motions ?? { version: 1, kind: 'motions', motions: [] };
  const motions = manifest.motions.map(ref => {
    const source = stepAnimationSource(fromStep, ref.source);
    if (source.startsWith('animations/')) fail('SOURCE', source, 'root-local animation has no step owner');
    const doc = snapshot.animations?.get(ref.source);
    if (animations.has(source) && !equalJson(animations.get(source), doc)) fail('POLICY', source, 'conflicting animation aliases');
    animations.set(source, doc);
    return { ...ref, source };
  });
  return { motions: { ...manifest, motions }, animations };
}

export function stepExpressionSource(stepDir, source) {
  rejectTraversal(stepDir);
  if (isAbsolute(stepDir) || /^[A-Za-z]:/.test(stepDir)) fail('PATH', stepDir, 'expected a task-relative step');
  const parts = expressionSource(source).split('/');
  const step = stepDir.split(sep).join('/');
  if (parts.length === 1) return posix.join(step, STEP_FILES.expressionsDir, source + '.exp3.json');
  return parts.length === 2 ? posix.join(step, source) : source;
}

function expressionPath({ root, step }, source) {
  return join(root, stepExpressionSource(relative(root, step), source));
}

function inheritExpressions(fromStep, snapshot) {
  const expressionDocs = new Map();
  const manifest = snapshot.expressions ?? { version: 1, kind: 'expressions', expressions: [] };
  const expressions = manifest.expressions.map(ref => {
    const source = stepExpressionSource(fromStep, ref.source);
    if (source.startsWith('expressions/')) fail('SOURCE', source, 'root-local expression has no step owner');
    const doc = snapshot.expressionDocs?.get(ref.source);
    if (expressionDocs.has(source) && !equalJson(expressionDocs.get(source), doc)) fail('POLICY', source, 'conflicting expression aliases');
    expressionDocs.set(source, doc);
    return { ...ref, source };
  });
  return { expressions: { ...manifest, expressions }, expressionDocs };
}

function formPath({ root, step }, source) {
  return join(root, stepFormSource(relative(root, step), source));
}

// Cross a step boundary once. Only bound groups travel with the snapshot.
// An inherited source always points to the original author, even after more hops.
export async function inheritStepSnapshot(taskRoot, fromStep, snapshot) {
  const parameters = validateParameters(requireAuthoringParameters(snapshot.parameters));
  const { root, step } = await layout(taskRoot, fromStep);
  await inspect(root, step, 'directory');
  const forms = new Map();
  for (const table of formTables(parameters)) {
    const source = stepFormSource(relative(root, step), table.source);
    if (step === root && source.startsWith('forms/')) fail('SOURCE', source, 'cannot reference a root-local form from another step');
    const group = resolveGroup(snapshot.forms, table.source);
    if (forms.has(source) && !equalJson(forms.get(source), group)) fail('POLICY', source, 'conflicting aliases of one file');
    forms.set(source, group);
    table.source = source;
  }
  return validateSnapshot({
    ...snapshot,
    ...inheritMotions(relative(root, step), snapshot),
    ...inheritExpressions(relative(root, step), snapshot),
    parameters,
    forms,
  });
}

// Read a single optional table safely when recovering a partially published step.
export async function readStepTable(taskRoot, stepDir, key) {
  const { root, step } = await layout(taskRoot, stepDir);
  return readDocument(root, join(step, STEP_FILES[key]), true);
}

// Task-relative dependencies for delivery, recovery and revision tracking.
export async function stepFormFiles(taskRoot, stepDir) {
  const parameters = await readStepTable(taskRoot, stepDir, 'parameters');
  if (parameters === undefined) return [];
  const sources = Array.from(formSources(validateParameters(parameters)), source => stepFormSource(stepDir, source));
  return [...new Set(sources)];
}

export async function stepMotionFiles(taskRoot, stepDir) {
  const manifest = await readStepTable(taskRoot, stepDir, 'motions');
  if (manifest === undefined) return [];
  const sources = validateMotionDocument(manifest).motions.map(ref => stepAnimationSource(stepDir, ref.source));
  return [posix.join(stepDir, STEP_FILES.motions), ...new Set(sources)];
}

export async function readStepAnimation(taskRoot, stepDir, source) {
  const paths = await layout(taskRoot, stepDir);
  return readDocument(paths.root, animationPath(paths, source), true);
}

export async function stepExpressionFiles(taskRoot, stepDir) {
  const manifest = await readStepTable(taskRoot, stepDir, 'expressions');
  if (manifest === undefined) return [];
  const sources = validateExpressionDocument(manifest).expressions.map(ref => stepExpressionSource(stepDir, ref.source));
  return [posix.join(stepDir, STEP_FILES.expressions), ...new Set(sources)];
}

export async function readStepExpression(taskRoot, stepDir, source) {
  const paths = await layout(taskRoot, stepDir);
  return readDocument(paths.root, expressionPath(paths, source), true);
}

export async function readStepForm(taskRoot, stepDir, source) {
  const paths = await layout(taskRoot, stepDir);
  const group = await readDocument(paths.root, formPath(paths, source), true);
  return group === undefined ? undefined : validateFormGroup(group);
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
    return JSON.parse((await file.readFile('utf8')).replace(/^\uFEFF/, ''));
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

// Display and export can open either on-disk format.
export function loadStepSnapshot(taskRoot, stepDir, layers, options) {
  return readSnapshot(taskRoot, stepDir, layers, validateParameters, options).then(validateSnapshot);
}

function authoringParameters(doc) {
  return validateParameters(requireAuthoringParameters(doc));
}

export function loadAuthoringSnapshot(taskRoot, stepDir, layers, options) {
  return readSnapshot(taskRoot, stepDir, layers, authoringParameters, options).then(validateSnapshot);
}

export function validateModelFiles(taskRoot, stepDir, layers, canvas) {
  return readSnapshot(taskRoot, stepDir, layers, authoringParameters, { canvas, includeLocalForms: true }).then(validateModel);
}

async function readSnapshot(taskRoot, stepDir, layers, parseParameters, { canvas = inferCanvas(layers), allowEmpty = false, includeLocalForms = false, allowedFiles } = {}) {
  const paths = await layout(taskRoot, stepDir), { root, step } = paths;
  await inspect(root, step, 'directory', allowEmpty);
  // Published snapshots can sit beside uncommitted tables and unrelated clips.
  const readFile = (path, optional = false) => {
    if (allowedFiles && !allowedFiles.has(relative(root, path).split(sep).join('/'))) {
      if (optional) return;
      fail('PATH', path, 'file is missing from the published snapshot');
    }
    return readDocument(root, path, optional);
  };
  const read = (key, optional) => readFile(join(step, STEP_FILES[key]), optional);
  const [deformers, paramDoc, physics, vtube, motionDoc, exprDoc] = await Promise.all([
    read('deformers', allowEmpty), read('parameters', allowEmpty), read('physics', true), read('vtube', true), read('motions', true), read('expressions', true),
  ]);
  const parameters = parseParameters(allowEmpty && deformers === undefined && paramDoc === undefined
    ? { version: 2, kind: 'parameters', parameters: [], objects: {} } : paramDoc);
  const tree = allowEmpty && deformers === undefined ? { version: 3, kind: 'deformer-tree', deformers: [] } : deformers;
  const forms = new Map(), byFile = new Map();
  const sources = formSources(parameters);
  if ((includeLocalForms || (allowedFiles && parameters.version === 2)) && await inspect(root, paths.formsDir, 'directory', true)) {
    const entries = await readdir(paths.formsDir);
    const referenced = new Set(Array.from(sources, source => fileKey(formPath(paths, source))));
    for (const name of entries.sort()) {
      const path = join(paths.formsDir, name);
      if (allowedFiles && !allowedFiles.has(relative(root, path).split(sep).join('/'))) continue;
      if (name.endsWith('.json') && !referenced.has(fileKey(path))) sources.add(name.slice(0, -5));
    }
  }
  for (const source of sources) {
    const path = formPath(paths, source);
    const key = fileKey(path);
    if (!byFile.has(key)) byFile.set(key, await readFile(path));
    forms.set(source, byFile.get(key));
  }
  const motions = motionDoc === undefined ? { version: 1, kind: 'motions', motions: [] } : validateMotionDocument(motionDoc);
  const animations = new Map();
  for (const { source } of motions.motions) {
    const path = animationPath(paths, source), key = fileKey(path);
    if (!byFile.has(key)) byFile.set(key, await readFile(path));
    animations.set(source, byFile.get(key));
  }
  const expressions = exprDoc === undefined ? { version: 1, kind: 'expressions', expressions: [] } : validateExpressionDocument(exprDoc);
  const expressionDocs = new Map();
  for (const { source } of expressions.expressions) {
    const path = expressionPath(paths, source), key = fileKey(path);
    if (!byFile.has(key)) byFile.set(key, await readFile(path));
    expressionDocs.set(source, byFile.get(key));
  }
  return { motions, animations, expressions, expressionDocs, canvas: [...canvas], layers: structuredClone(layers), deformers: tree, parameters, forms,
    ...(physics !== undefined && { physics }), ...(vtube !== undefined && { vtube }),
  };
}

async function stageWrite(root, path, json) {
  await inspect(root, dirname(path), 'directory');
  await inspect(root, path, 'file', true);
  const temp = join(dirname(path), '.tmp.' + randomUUID());
  const file = await open(temp, 'wx');
  try {
    try { await file.writeFile(json, 'utf8'); }
    finally { await file.close(); }
    return temp;
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

// A v2 Warp has one control lattice across ordinary keys, deltas and drafts.
// Source IDs and their path aliases may name the same form group.
export function* warpLattices(snapshot, id) {
  if (!snapshot.deformers.deformers.some(d => d.id === id && d.kind === 'warp')) return;
  for (const group of new Set(snapshot.forms.values())) {
    for (const [pose, entries] of Object.entries(group.poses)) {
      if (Object.hasOwn(entries, id) && entries[id].points) yield { group, pose, form: entries[id] };
    }
  }
}

export async function saveStepSnapshot(taskRoot, stepDir, snapshot, { beforeWrite, writeMotions, writeExpressions } = {}) {
  const checked = validateModel(snapshot);
  const paths = await layout(taskRoot, stepDir), { root, step, formsDir } = paths;
  await inspect(root, step, 'directory', true);
  const writes = new Map(), removals = [], byFile = new Map();
  for (const [source, doc] of checked.forms) {
    const path = formPath(paths, source), key = fileKey(path);
    if (byFile.has(key) && !equalJson(doc, byFile.get(key))) fail('POLICY', source, 'conflicting aliases of one file');
    byFile.set(key, doc);
    if (!inside(formsDir, path)) {
      const existing = await readDocument(root, path, true);
      if (existing === undefined || !equalJson(validateFormGroup(existing), doc)) {
        fail('POLICY', source, 'read-only form is missing or differs from disk');
      }
    } else {
      await inspect(root, path, 'file', true);
      writes.set(path, doc);
    }
  }
  for (const source of formSources(checked.parameters)) {
    if (!equalJson(byFile.get(fileKey(formPath(paths, source))), resolveGroup(checked.forms, source))) {
      fail('REFERENCE', source, 'binding would resolve to a different or missing file on reload');
    }
  }
  for (const [source, doc] of checked.animations ?? []) {
    const path = animationPath(paths, source), key = fileKey(path);
    if (byFile.has(key) && !equalJson(doc, byFile.get(key))) fail('POLICY', source, 'conflicting animation aliases');
    byFile.set(key, doc);
    if (!inside(paths.animationsDir, path)) {
      const existing = await readDocument(root, path, true);
      if (existing === undefined || !equalJson(validateMotion3Document(existing), doc)) {
        fail('POLICY', source, 'read-only animation is missing or differs from disk');
      }
    } else {
      await inspect(root, path, 'file', true);
      writes.set(path, doc);
    }
  }
  for (const [source, doc] of checked.expressionDocs ?? []) {
    const path = expressionPath(paths, source), key = fileKey(path);
    if (byFile.has(key) && !equalJson(doc, byFile.get(key))) fail('POLICY', source, 'conflicting expression aliases');
    byFile.set(key, doc);
    if (!inside(paths.expressionsDir, path)) {
      const existing = await readDocument(root, path, true);
      if (existing === undefined || !equalJson(validateExpression3Document(existing), doc)) {
        fail('POLICY', source, 'read-only expression is missing or differs from disk');
      }
    } else {
      await inspect(root, path, 'file', true);
      writes.set(path, doc);
    }
  }
  for (const key of ['parameters', 'physics', 'vtube', 'motions', 'expressions', 'deformers']) {
    const path = join(step, STEP_FILES[key]);
    const exists = await inspect(root, path, 'file', true);
    if (key === 'motions') {
      if (!exists && !writeMotions && !checked.motions?.motions.length) continue;
      if (!checked.motions && writeMotions) checked.motions = { version: 1, kind: 'motions', motions: [] };
    }
    if (key === 'expressions') {
      if (!exists && !writeExpressions && !checked.expressions?.expressions.length) continue;
      if (!checked.expressions && writeExpressions) checked.expressions = { version: 1, kind: 'expressions', expressions: [] };
    }
    if (checked[key] !== undefined) writes.set(path, checked[key]);
    else if (exists) removals.push(path);
  }
  // Complete all permission checks and serialization before creating directories.
  const files = [];
  for (const [path, doc] of writes) {
    const existing = await readDocument(root, path, true).catch(error => {
      if (!(error instanceof SyntaxError)) throw error;
    });
    if (equalJson(existing, doc)) continue;
    files.push([path, JSON.stringify(doc, null, 2) + '\n']);
  }
  if (beforeWrite) await beforeWrite(files.map(([path]) => relative(root, path).split(sep).join('/')));
  for (const dir of new Set(files.map(([path]) => dirname(path)))) {
    if (!await inspect(root, dir, 'directory', true)) await mkdir(dir, { recursive: true });
    await inspect(root, dir, 'directory');
  }
  const staged = new Map();
  try {
    for (const [path, json] of files) staged.set(path, await stageWrite(root, path, json));
    for (const [path, temp] of staged) {
      await rename(temp, path);
      staged.delete(path);
    }
    for (const path of removals) {
      if (await inspect(root, path, 'file', true)) await unlink(path);
    }
  } finally {
    await Promise.all([...staged.values()].map(temp => unlink(temp).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    })));
  }
}
