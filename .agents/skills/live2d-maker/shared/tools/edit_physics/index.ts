import { readShadowBindings } from '../../deformer/materials.ts';
import { createPhysicsRuntime } from '../../deformer/physics.js';
import { createRigEvaluator } from '../../deformer/evaluate.js';
import type { StepSnapshot, PhysicsGroupDef } from '../../deformer/types.js';
import { editRig, readRig, rigTool } from '../rig-context.ts';
import { labeledSheet, previewSize, readCrop, renderRigFrames, savePreview, selectedLayers, type Crop } from '../rig-preview.ts';
import { authorPhysics, physicsParts, type Group, type PhysicsContext } from './author.ts';

type Key = { time: number; params: Record<string, number> };
type Args = { action: 'inspect' | 'set' | 'replace' | 'preview'; revision: string; groups?: Group[]; native?: (Partial<PhysicsGroupDef> & { id: string })[]; remove?: string[];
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
  function collect(frame: number, raw: Record<string, number>) {
    const solved = frame ? solver.step(raw, 1 / 60) : solver.stabilize(raw);
    if (chosen.has(frame)) {
      const params = { ...raw };
      for (const id of outputs) params[id] = solved[id];
      result.push({ label: (frame / 60).toFixed(2) + ' s', params });
    }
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
    if (!i) collect(0, target);
    for (let frame = last + 1; frame <= tick; frame++) {
      const t = (frame - last) / (tick - last);
      collect(frame, Object.fromEntries(specs.map(({ id }) => [id, previous[id] + t * (target[id] - previous[id])])));
    }
    previous = target;
    last = tick;
  }
  return result;
}

// Compare each sampled mesh with the same pose after settling. This also
// works before a later step has authored the primary motion of the body.
export function motionOffsets(snapshot: StepSnapshot, frames: ReturnType<typeof sampleMotion>, selection: string[]) {
  const evaluator = createRigEvaluator(snapshot);
  const outputs = new Set(snapshot.physics!.groups.flatMap(g => g.outputs.map(o => o.param)));
  const selected = new Set(selection);
  function centers(params: Record<string, number>) {
    const result = new Map<string, number[]>();
    const frame = evaluator.evaluate(params, { applyPhysics: false, readonlyBuffers: true });
    for (const { id, positions, enabled, visible } of frame.drawables) {
      if (!selected.has(id) || !enabled || !visible || !positions.length) continue;
      const center = [0, 1].map(axis => {
        let min = Infinity, max = -Infinity;
        for (let i = axis; i < positions.length; i += 2) {
          min = Math.min(min, positions[i]);
          max = Math.max(max, positions[i]);
        }
        return (min + max) / 2;
      });
      result.set(id, center);
    }
    return result;
  }
  const offsets: Record<string, (number[] | null)[]> = {};
  for (const [i, { params }] of frames.entries()) {
    const raw = Object.fromEntries(Object.entries(params).filter(([id]) => !outputs.has(id)));
    const rest = centers(evaluator.stabilize(raw));
    for (const [id, xy] of centers(params)) {
      const ref = rest.get(id);
      if (ref) (offsets[id] ??= Array(frames.length).fill(null))[i] = xy.map((v, j) => +(v - ref[j]).toFixed(2));
    }
  }
  return { times: frames.map(f => parseFloat(f.label)), offsets };
}

export function createEditPhysicsTool(context: PhysicsContext, readOnly = false) {
  const tool = rigTool<Args>('edit_physics', async (args, signal) => {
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
      const motion = args.only?.length ? motionOffsets(snapshot, frames, selectedLayers(snapshot, args.only)) : undefined;
      return { revision, peaks, motion, savedPath: await savePreview(context, sheet, undefined, 'motion', signal), crop, size };
    }
    const current = snapshot.physics?.groups ?? [];
    if (args.action === 'inspect') {
      return { revision, canvas: snapshot.canvas, drivers: context.drivers, angleRange: context.angleRange,
        parameters: snapshot.parameters.parameters, candidates: physicsParts({ ...context, base: snapshot }, shadows).candidates,
        native: current };
    }
    if (readOnly) throw Error('此步骤只允许 inspect 和 preview');
    if (args.action !== 'replace' && args.action !== 'set') throw Error('Unknown edit_physics action');
    if (args.revision !== revision) throw Error('Stale revision, inspect physics again');
    const edits = args.groups ?? [], native = args.native ?? [], remove = args.remove ?? [];
    if (!Array.isArray(edits) || !Array.isArray(native) || !Array.isArray(remove) || !(edits.length || native.length || remove.length) ||
        new Set([...edits.map(g => g.id), ...native.map(g => g.id), ...remove]).size !== edits.length + native.length + remove.length) {
      throw Error('Expected distinct group IDs');
    }
    return editRig(context, revision, signal, ({ snapshot }) => {
      const next = updatePhysics(context, snapshot, edits, native, remove, args.action === 'replace', shadows);
      return { snapshot: next, result: { groups: next.physics!.groups.map(g => g.id), nativeGroups: next.physics!.groups.length } };
    });
  });
  if (!readOnly) return tool;
  const properties = tool.inputSchema.properties as Record<string, unknown>;
  return { ...tool, inputSchema: { ...tool.inputSchema, properties: {
    action: { type: 'string', enum: ['inspect', 'preview'] },
    motion: properties.motion, samples: properties.samples, crop: properties.crop, size: properties.size, only: properties.only,
  } } };
}

// Native patches change only the supplied fields. In particular, adding inputs
// never resamples a mesh, changes a group's order or needs an authoring recipe.
export function updatePhysics(context: PhysicsContext, snapshot: StepSnapshot, edits: Group[],
  native: (Partial<PhysicsGroupDef> & { id: string })[], remove: string[], replace: boolean, shadows: unknown) {
  const current = new Map(snapshot.physics?.groups.map(g => [g.id, g]));
  const keep = new Set(context.base.physics?.groups.map(g => g.id));
  const drop = new Set(remove);
  for (const id of remove) if (!current.has(id)) throw Error('Unknown group: ' + id);
  if (replace) for (const id of current.keys()) if (!keep.has(id)) drop.add(id);
  for (const { id } of edits) if (current.has(id)) drop.add(id);

  // Primitive compilation emits one main chain and named secondary filters.
  // Only remove companions that actually produce their own generated parameter.
  for (const id of [...drop]) {
    if (!current.get(id)?.outputs.some(o => o.param === 'ParamSwing_' + id + '_0')) continue;
    const lift = 'ParamLift_' + id + '_';
    for (const g of current.values()) {
      if ((g.id === 'ParamShapeLag_' + id || g.id === 'ParamSideLag_' + id ||
          g.id.startsWith(lift) && /^\d+$/.test(g.id.slice(lift.length))) &&
          g.outputs.some(o => o.param === g.id)) drop.add(g.id);
    }
  }
  for (const patch of native) {
    const prior = current.get(patch.id);
    if (!prior) throw Error('Unknown native group: ' + patch.id);
    current.set(patch.id, { ...prior, ...patch });
    drop.delete(patch.id);
  }
  const removed = new Set<string>();
  for (const id of drop) {
    for (const output of current.get(id)!.outputs) removed.add(output.param);
    current.delete(id);
  }
  for (const g of current.values()) for (const o of g.outputs) removed.delete(o.param);
  const physics = { version: 2 as const, kind: 'physics3' as const, ...snapshot.physics, groups: [...current.values()] };
  if (!edits.length && !removed.size) return { ...snapshot, physics };

  const bindings = snapshot.parameters.bindings.filter(b =>
    b.mode !== 'blend' || !b.axes.some(a => removed.has(a.parameterId)));
  const forms = new Map(snapshot.forms);
  const used = new Set(bindings.map(b => b.source));
  for (const b of snapshot.parameters.bindings) {
    if (!used.has(b.source) && b.source.includes('/forms/')) forms.delete(b.source);
  }
  const local = forms.get(context.source);
  if (local) {
    const poses = new Set(bindings.filter(b => b.source === context.source).flatMap(b => Object.values(b.keyforms)));
    forms.set(context.source, { ...local, poses: Object.fromEntries(Object.entries(local.poses).filter(([id]) => poses.has(id))) });
  }
  const parameters = { ...snapshot.parameters, bindings,
    parameters: snapshot.parameters.parameters.filter(p => !removed.has(p.id)) };
  const next = authorPhysics({ ...context, base: { ...snapshot, physics, parameters, forms } }, edits, shadows);
  if (!replace && edits.some(g => drop.has(g.id))) {
    // The solver reads outputs in file order. A local rebuild must not move
    // a driver behind its consumers. The compiler emits each chain followed
    // by its filters, including any new filters added by this edit.
    const order = new Map(snapshot.physics!.groups.map((g, i) => [g.id, i]));
    const chains = new Set(edits.map(g => g.id));
    const groups = next.physics!.groups;
    const end = order.size;
    let slot = end;
    for (const g of groups.slice(current.size)) {
      if (chains.has(g.id)) slot = order.get(g.id) ?? end;
      order.set(g.id, slot);
    }
    groups.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }
  return next;
}
