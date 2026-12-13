import { readShadowBindings } from '../../deformer/materials.ts';
import { validateSnapshot } from '../../deformer/mutate.js';
import { createPhysicsRuntime } from '../../deformer/physics.js';
import type { StepSnapshot } from '../../deformer/types.js';
import { editRig, readRig, rigTool } from '../rig-context.ts';
import { labeledSheet, previewSize, readCrop, renderRigFrames, savePreview, selectedLayers, type Crop } from '../rig-preview.ts';
import { compileGroups, physicsParts, type Group, type PhysicsContext } from './author.ts';
import { detach, localRows, readRecipes, saveRecipes } from './recipes.ts';

type Key = { time: number; params: Record<string, number> };
type Args = { action: 'inspect' | 'set' | 'replace' | 'preview'; revision: string; groups?: Group[]; remove?: string[];
  motion: Key[]; samples?: number; crop?: Crop; size?: number; only?: string[] };

type Peak = { percent: number; time: number; clippedFrames: number };

export function sampleMotion(snapshot: StepSnapshot, keys: Key[], samples?: number, peaks?: Record<string, Peak>) {
  if (!Array.isArray(keys) || keys.length < 2 || keys.length > 16 || keys[0].time !== 0) {
    throw Error('Expected 2–16 motion keys starting at 0 seconds');
  }
  const solver = createPhysicsRuntime(snapshot.physics!, snapshot.parameters);
  const outputs = new Set(snapshot.physics!.groups.flatMap(g => g.outputs.map(o => o.param)));
  const specs = snapshot.parameters.parameters.filter(p => !outputs.has(p.id));
  let previous = Object.fromEntries(specs.map(p => [p.id, p.default])), last = 0;
  const duration = Math.round(keys.at(-1)!.time * 60);
  if (samples !== undefined && (!Number.isInteger(samples) || samples < 2 || samples > 16 || samples > duration + 1)) {
    throw Error('Expected 2–16 distinct samples within motion duration');
  }
  const chosen = new Set(samples ? Array.from({ length: samples }, (_, i) => Math.round(duration * i / (samples - 1))) :
    keys.map(k => Math.round(k.time * 60)));
  const result: { label: string; params: Record<string, number> }[] = [];
  const limits = new Map(snapshot.parameters.parameters.map(p => [p.id, p.max]));
  function collect(frame: number, params: Record<string, number>) {
    if (chosen.has(frame)) result.push({ label: (frame / 60).toFixed(2) + ' s', params });
    if (!peaks) return;
    // Read raw output angles before output clamping, including between the displayed frames.
    for (const [i, state] of solver.snapshot().groups.entries()) {
      for (const [j, out] of snapshot.physics!.groups[i].outputs.entries()) {
        if (!out.param.startsWith('ParamSwing_')) continue;
        const value = Math.abs(state.outputs[j] * out.scale) / limits.get(out.param)!;
        const peak = peaks[out.param] ??= { percent: 0, time: 0, clippedFrames: 0 };
        if (value > 1) peak.clippedFrames++;
        if (value * 100 > peak.percent) {
          peak.percent = value * 100;
          peak.time = frame / 60;
        }
      }
    }
  }
  for (const [i, { time, params }] of keys.entries()) {
    const tick = Math.round(time * 60);
    if (!Number.isFinite(time) || time > 12 || (i && tick <= last) || !params || typeof params !== 'object' || Array.isArray(params)) {
      throw Error('Expected increasing motion keys, at least one frame apart, up to 12 seconds');
    }
    for (const [id, value] of Object.entries(params)) {
      const spec = specs.find(p => p.id === id);
      if (!spec || !Number.isFinite(value) || value < spec.min || value > spec.max) throw Error('Invalid input: ' + id);
    }
    const target = { ...previous, ...params };
    if (!i) collect(0, solver.stabilize(target));
    for (let frame = last + 1; frame <= tick; frame++) {
      const t = (frame - last) / (tick - last);
      const values = solver.step(Object.fromEntries(specs.map(({ id }) => [id, previous[id] + t * (target[id] - previous[id])])), 1 / 60);
      collect(frame, values);
    }
    previous = target;
    last = tick;
  }
  return result;
}

export function createEditPhysicsTool(context: PhysicsContext) {
  return rigTool<Args>('edit_physics', async (args, signal) => {
    const rig = await readRig(context), { snapshot, revision } = rig;
    const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
    if (args.action === 'preview') {
      const peaks: Record<string, Peak> = {};
      const frames = sampleMotion(snapshot, args.motion, args.samples, peaks);
      for (const value of Object.values(peaks)) {
        value.percent = +value.percent.toFixed(1);
        value.time = +value.time.toFixed(3);
      }
      const selection = selectedLayers(snapshot, args.only, undefined, shadows);
      const crop = readCrop(snapshot, args.crop), size = previewSize(crop, args.size);
      // Already simulated. Stabilizing each sample again would erase inertia.
      const posed = { ...rig, snapshot: { ...snapshot, physics: undefined } };
      const images = await renderRigFrames(posed, frames, selection, crop, size, signal, shadows);
      const sheet = await labeledSheet(images.map(f => f.png), frames.map(f => f.label), size);
      return { revision, peaks, savedPath: await savePreview(context, sheet, undefined, 'motion', signal), crop, size };
    }
    const { editable, local, missing } = await readRecipes(context, rig);
    const ranges = new Map([...editable].map(([id, e]) => [id, e.angleRange]));
    const owned = new Set([...editable.values()].flatMap(e => e.native));
    const locked = snapshot.physics!.groups.filter(g => !owned.has(g.id));
    const drivers = (model: StepSnapshot) => {
      const outputs = new Set(model.physics?.groups.flatMap(g => g.outputs.map(o => o.param)));
      return model.parameters.parameters.filter(p => !outputs.has(p.id));
    };
    if (args.action === 'inspect') {
      return { revision, canvas: snapshot.canvas, drivers: context.drivers, angleRange: context.angleRange,
        parameters: drivers(snapshot), candidates: physicsParts({ ...context, base: snapshot }, shadows).candidates,
        groups: [...editable.values()].map(e => e.group), angleRanges: Object.fromEntries(ranges),
        inherited: [...editable.values()].filter(e => e.source !== context.source).map(e => e.group.id),
        readOnly: locked.map(g => g.id), missingRecipe: missing };
    }
    if (args.action !== 'replace' && args.action !== 'set') throw Error('Unknown edit_physics action');
    if (args.revision !== revision) throw Error('Stale revision, inspect physics again');
    const edits = args.groups ?? [], remove = args.remove ?? [];
    if (!Array.isArray(edits) || !Array.isArray(remove) || !(edits.length || remove.length) ||
        new Set([...edits.map(g => g.id), ...remove]).size !== edits.length + remove.length) throw Error('Expected distinct group IDs');
    if (missing && args.action !== 'replace') throw Error('Local recipe unavailable. Restore its workspace or replace all local groups.');
    for (const id of remove) if (!editable.has(id)) throw Error('Unknown or read-only group: ' + id);
    const changed = new Set([...edits.map(g => g.id), ...remove]);
    if (args.action === 'replace') for (const e of local) if (editable.has(e.group.id)) changed.add(e.group.id);
    const rows = [...editable.values()].filter(e => changed.has(e.group.id));
    const recovery = missing ? [localRows(context, snapshot,
      new Set(physicsParts({ ...context, base: snapshot }, shadows).candidates.flatMap(c => [c.uuid, ...c.shadows])))] : [];
    const base = detach(snapshot, [...rows, ...recovery], context.source);
    const available = new Set(drivers(base).map(p => p.id));
    for (const g of edits) {
      if (base.physics.groups.some(other => other.id === g.id)) throw Error('Read-only physics group: ' + g.id);
      if (g.inputs?.some(i => !available.has(i.param))) throw Error('Unknown driver or physics output used as input: ' + g.id);
    }
    const { snapshot: next, records } = compileGroups({ ...context, base }, edits, shadows, ranges);
    const outputs = new Set(base.physics.groups.flatMap(g => g.outputs.map(o => o.param)));
    const occupied = new Set(base.parameters.bindings.filter(b => b.mode === 'blend' &&
      b.axes.some(a => outputs.has(a.parameterId)))
      .flatMap(b => Object.values(b.keyforms).flatMap(name => Object.keys(base.forms.get(b.source)?.poses[name] ?? {}))));
    for (const { group } of records) for (const p of group.primitives) {
      if (occupied.has(p.partId)) throw Error('Physics target already bound: ' + p.partId);
    }
    const checked = validateSnapshot(next);
    const retained = local.filter(e => !changed.has(e.group.id));
    // The content-addressed recipe can be staged before the native snapshot.
    // An interrupted or stale edit cannot replace the active recipe.
    await saveRecipes(context, checked, [...retained, ...records]);
    const groups = [...editable.keys()].filter(id => !changed.has(id)).concat(edits.map(g => g.id));
    return editRig(context, revision, signal, () => ({
      snapshot: checked, result: { groups, nativeGroups: checked.physics!.groups.length },
    }));
  });
}
