import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { readShadowBindings, sha256 } from '../../deformer/materials.ts';
import { equalJson } from '../../deformer/mutate.js';
import { readStepTable } from '../../deformer/snapshot.js';
import type { StepSnapshot } from '../../deformer/types.js';
import { writeAtomic } from '../../write-atomic.ts';
import { canonical, readRig, stepPath } from '../rig-context.ts';
import { compileGroups, type PhysicsContext } from './author.ts';

type RecordSet = ReturnType<typeof compileGroups>['records'];
type Entry = RecordSet[number];
type Rig = Awaited<ReturnType<typeof readRig>>;

function path(dir: string, physics: unknown, form: unknown) {
  return join(dir, 'workspace', 'physics', 'sources', sha256(canonical({ physics, form })) + '.json');
}

// An inherited source can be partially superseded. Only expose a recipe when
// its native groups, outputs and bindings still match the active snapshot.
function signature(snapshot: StepSnapshot, source: string, entry: Entry) {
  const groups = snapshot.physics?.groups.filter(g => entry.native.includes(g.id)) ?? [];
  const outputs = new Set(groups.flatMap(g => g.outputs.map(o => o.param)));
  const parameters = snapshot.parameters.parameters.filter(p => outputs.has(p.id));
  const bindings = snapshot.parameters.bindings.filter(b => entry.bindings.includes(b.id) && b.source === source)
    .map(({ source: _, ...binding }) => binding);
  return sha256(canonical({ groups, parameters, bindings }));
}

function signed(snapshot: StepSnapshot, source: string, records: RecordSet) {
  return records.map(entry => ({ ...entry, signature: signature(snapshot, source, entry) }));
}

export async function saveRecipes(context: PhysicsContext, snapshot: StepSnapshot, records: RecordSet) {
  const { source } = context;
  await writeAtomic(path(stepPath(context), snapshot.physics, snapshot.forms.get(source)),
    JSON.stringify(signed(snapshot, source, records)));
}

async function readJson(file: string) {
  return readFile(file, 'utf8').then(JSON.parse, error => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function sourceRecords(context: PhysicsContext, rig: Rig, source: string): Promise<ReturnType<typeof signed> | undefined> {
  const local = source === context.source;
  const dir = local ? stepPath(context) : join(context.taskRoot, posix.dirname(posix.dirname(source)));
  const physics = local ? rig.snapshot.physics : await readStepTable(context.taskRoot, dir, 'physics');
  const file = path(dir, physics, rig.snapshot.forms.get(source));
  const records = await readJson(file);
  if (records) return records;

  // Original Step09 workspaces keyed recipes by the entire authoring revision.
  // Never guess the latest file or use a recipe from a different revision.
  const legacyDir = dirname(dirname(file));
  const files = await readdir(legacyDir).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  if (!files.some(name => /^[a-f0-9]{64}\.json$/.test(name))) return;
  const original = local ? rig : await readRig({ ...context, stepDir: dir, kraPath: undefined });
  const legacy = await readJson(join(legacyDir, original.revision + '.json'));
  if (!legacy) return;
  const name = local ? source : posix.basename(source, '.json');
  const ranges = new Map(original.snapshot.physics?.groups.map(g => [g.id, g.normalization.angle.maximum]));
  const compiled = compileGroups({ ...context, source: name, targets: undefined, base: original.snapshot }, legacy,
    await readShadowBindings(context.taskRoot, dir), ranges);
  return signed(original.snapshot, name, compiled.records);
}

export async function readRecipes(context: PhysicsContext, rig: Rig) {
  const { snapshot } = rig;
  const outputs = new Set(snapshot.physics?.groups.flatMap(g => g.outputs.map(o => o.param)));
  const sources = new Set(snapshot.parameters.bindings.filter(b => b.mode === 'blend' &&
    b.axes.some(a => outputs.has(a.parameterId)) && (b.source === context.source || b.source.includes('/forms/'))).map(b => b.source));
  const editable = new Map<string, Entry & { source: string }>();
  const local: Entry[] = [];
  let missing = false;
  for (const source of sources) {
    const records = await sourceRecords(context, rig, source);
    if (!records && source === context.source) missing = true;
    for (const entry of records ?? []) {
      if (signature(snapshot, source, entry) !== entry.signature) {
        if (source === context.source) missing = true;
        continue;
      }
      const { group, native, bindings, angleRange } = entry;
      if (source === context.source) local.push({ group, native, bindings, angleRange });
      if (group.primitives.every(p => !context.targets || context.targets.has(p.partId))) {
        editable.set(group.id, { group, native, bindings, source, angleRange });
      }
    }
  }
  return { editable, local, missing };
}

type Rows = Pick<Entry, 'native' | 'bindings'>;

// Preserve full replacement for old runs missing the local recipe. A changed
// inherited group cannot be attributed safely without its authoring records.
export function localRows(context: PhysicsContext, snapshot: StepSnapshot, targets: Set<string>): Rows {
  const upstream = new Map(context.base.physics?.groups.map(g => [g.id, g]));
  const groups = snapshot.physics!.groups;
  const poses = Object.values(snapshot.forms.get(context.source)?.poses ?? {});
  if ([...upstream.values()].some(g => !equalJson(g, groups.find(current => current.id === g.id))) ||
      poses.some(pose => Object.keys(pose).some(id => !targets.has(id)))) {
    throw Error('Cannot replace protected physics. Restore the matching workspace.');
  }
  return { native: groups.filter(g => !upstream.has(g.id)).map(g => g.id),
    bindings: snapshot.parameters.bindings.filter(b => b.source === context.source).map(b => b.id) };
}

// Detach only generated rows owned by the edited groups. Other rig edits made
// since stage preparation and every upstream file remain intact.
export function detach(snapshot: StepSnapshot, entries: Rows[], source: string) {
  const native = new Set(entries.flatMap(e => e.native)), bindings = new Set(entries.flatMap(e => e.bindings));
  const outputs = new Set(snapshot.physics!.groups.filter(g => native.has(g.id)).flatMap(g => g.outputs.map(o => o.param)));
  const parameters = { ...snapshot.parameters, parameters: snapshot.parameters.parameters.filter(p => !outputs.has(p.id)),
    bindings: snapshot.parameters.bindings.filter(b => !bindings.has(b.id)) };
  const forms = new Map(snapshot.forms);
  const local = forms.get(source);
  if (local) {
    const poses = new Set(parameters.bindings.filter(b => b.source === source).flatMap(b => Object.values(b.keyforms)));
    forms.set(source, { ...local, poses: Object.fromEntries(Object.entries(local.poses).filter(([id]) => poses.has(id))) });
  }
  for (const key of forms.keys()) {
    if (key !== source && key.includes('/forms/') && !parameters.bindings.some(b => b.source === key)) forms.delete(key);
  }
  const physics = { ...snapshot.physics!, groups: snapshot.physics!.groups.filter(g => !native.has(g.id)) };
  return { ...snapshot, parameters, physics, forms };
}
