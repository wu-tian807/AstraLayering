import { randomUUID } from 'node:crypto';
import { createShadowVisibility } from '../shared/deformer/shadow-visibility.js';
import type { Vec2, KraLayerSnapshot } from '../shared/deformer/types.js';
import type { Mesh } from './ir-builder.ts';
import type { Deformer } from './poses.ts';
import type { Parameter } from './physics-bake.ts';
import type { Diagnostic, Shadow } from './sources.ts';

type Model = { meshes: Mesh[]; deformers: Deformer[]; parameters: Parameter[] };
type Gate = { parameter: string; keys: number[]; on: boolean[] };
const gateKey = ({ parameter, keys, on }: Gate) => JSON.stringify([parameter, keys, on]);
const runtime = (uuid: string) => 'ArtMesh_' + uuid.replaceAll('-', '');

export const canAppear = (mesh: Mesh) => mesh.opacity > 0 || mesh.forms.some(f => (f.opacity ?? 0) > 0)
  || mesh.morphs.some(m => m.opacityDeltas?.some(d => d > 0));

// Factor out switches that suppress a complete slice of the opacity grid.
// A geometry axis, or a zero at just one corner of a joint grid, isn't a switch.
function switches(mesh: Mesh, warn: (mesh: Mesh) => void): Gate[] {
  const gates: Gate[] = [];
  for (const [index, axis] of mesh.axes.entries()) {
    const visible = new Set(mesh.forms.filter(f => (f.opacity ?? mesh.opacity) > 0).map(f => f.keys[index]));
    if (!visible.size || visible.size === axis.keys.length) continue;
    gates.push({ ...axis, on: axis.keys.map(k => visible.has(k)) });
  }
  const axes = new Map(mesh.axes.map((axis, i) => [axis.parameter, i]));
  const jointZero = mesh.forms.some(f => (f.opacity ?? mesh.opacity) === 0
    && gates.every(g => at(g, f.keys[axes.get(g.parameter)!])));
  if (jointZero && mesh.forms.some(f => (f.opacity ?? mesh.opacity) > 0)) warn(mesh);
  const opacity = mesh.morphs.filter(m => m.opacityDeltas);
  for (const morph of opacity) {
    const on = morph.opacityDeltas!.map(delta => mesh.opacity + delta > 1e-7);
    if (!on.includes(false) || !on.includes(true)) continue;
    // Several additive reveal channels are alternatives, not an intersection.
    if (morph.constraints?.length || (!mesh.opacity && (opacity.length > 1 || gates.length))) {
      warn(mesh);
      continue;
    }
    gates.push({ parameter: morph.parameter, keys: morph.keys, on });
  }
  return gates;
}

// Core samples mask geometry even if its ArtMesh opacity is zero. A tiny
// parent lattice gates the final silhouette, including all physics deltas.
// Keep full size throughout a fade, collapsing only at the hidden endpoint.
function switchKeys(gate: Gate) {
  const states = [...gate.keys];
  for (let i = 1; i < gate.keys.length; i++) {
    if (gate.on[i] === gate.on[i - 1]) continue;
    const a = gate.keys[i - 1], b = gate.keys[i];
    const edge = Math.fround(gate.on[i] ? a + (b - a) * .0001 : b - (b - a) * .0001);
    if (edge > Math.fround(a) && edge < Math.fround(b)) states.push(edge);
  }
  return states;
}

function at(gate: Gate, value: number) {
  const i = gate.keys.findIndex(key => key >= value);
  if (i < 0) return gate.on.at(-1)!;
  if (!i || gate.keys[i] === value) return gate.on[i];
  return gate.on[i - 1] || gate.on[i];
}

// Each endpoint requires all its switches. A shared caster needs any one
// endpoint. Only combine the remaining axes after common controls are factored out.
// Keep painted shadows full-size and multiply their authored opacity through a
// parent. Only a mask-only mesh needs a geometric cutoff in Cubism Core.
function weight(gate: Gate, value: number) {
  const i = gate.keys.findIndex(key => key >= value);
  if (i < 0) return Number(gate.on.at(-1));
  if (!i || value === gate.keys[i]) return Number(gate.on[i]);
  const t = (value - gate.keys[i - 1]) / (gate.keys[i] - gate.keys[i - 1]);
  return gate.on[i] === gate.on[i - 1] ? Number(gate.on[i]) : gate.on[i] ? t : 1 - t;
}

function wrap(model: Model, mesh: Mesh, alternatives: Gate[][], maskOnly = false) {
  const groups = Map.groupBy(alternatives.flat(), g => g.parameter);
  const parameters = [...groups.keys()].map(id => model.parameters.find(p => p.id === id)!);
  if (parameters.length > 1 && parameters.some(p => p.kind === 'blend_shape')) return false;
  const id = randomUUID();
  const parent = model.deformers.find(d => d.id === mesh.parentId);
  const surface = parent?.kind === 'warp' ? parent : undefined;
  let x0 = Infinity, x1 = -Infinity, top = Infinity, bottom = -Infinity;
  for (const [x, y] of mesh.vertices) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  // Core transforms a child Warp's controls through its parent. A unit
  // quad would interpolate only the four corners of a curved receiver.
  const columns = surface?.columns ?? 1, rows = surface?.rows ?? 1;
  if (surface) x0 = 0;
  const y0 = surface ? 0 : bottom;
  const dx = surface ? 1 : Math.max(1e-6, x1 - x0);
  const dy = surface ? 1 : -Math.max(1e-6, bottom - top);
  const lattice = Array.from({ length: (columns + 1) * (rows + 1) }, (_, i): Vec2 =>
    [x0 + dx * (i % (columns + 1)) / columns, y0 + dy * Math.floor(i / (columns + 1)) / rows]);
  const collapsed = lattice.map(() => lattice[0]);
  const axes = [...groups].map(([parameter, gates], index) => {
    const p = parameters[index];
    const keys = [...new Set([p.minimum, p.default_value, p.maximum, ...gates.flatMap(g => maskOnly ? switchKeys(g) : g.keys)])].sort((a, b) => a - b);
    return { parameter, keys, native: keys, index };
  });
  if (axes.reduce((n, a) => n * a.keys.length, 1) > 4096) return false;
  let grid: { keys: number[]; positions: Vec2[]; opacity?: number }[] = [{ keys: [], positions: lattice }];
  for (const axis of axes) grid = axis.keys.flatMap(key => grid.map(form => ({
    keys: [...form.keys, key], positions: lattice,
  })));
  const index = new Map(axes.map((axis, i) => [axis.parameter, i]));
  for (const form of grid) {
    const value = (g: Gate) => form.keys[index.get(g.parameter)!];
    if (maskOnly) {
      if (!alternatives.some(list => list.every(g => at(g, value(g))))) form.positions = collapsed;
    } else {
      form.opacity = Math.max(...alternatives.map(list => list.reduce((w, g) => w * weight(g, value(g)), 1)));
    }
  }
  if (grid.every(f => f.positions === lattice && (f.opacity ?? 1) === 1)) return true;
  const parameter = parameters[0];
  const keys = axes[0].keys;
  const warp: Extract<Deformer, { kind: 'warp' }> = {
    id, runtimeId: 'Warp_' + id.replaceAll('-', ''), partId: mesh.partId, parentId: mesh.parentId,
    name: mesh.name + ' · ' + parameter.runtime_id, kind: 'warp', columns, rows, quad: surface ? surface.quad : true,
    axes, forms: grid,
  };
  if (parameter.kind === 'blend_shape') {
    const baseIndex = keys.indexOf(parameter.default_value);
    const { positions: rest, opacity } = grid[baseIndex];
    warp.axes = [];
    warp.forms = [{ keys: [], positions: rest, opacity }];
    warp.morphs = [{ parameter: parameter.id, keys, baseIndex,
      ...(maskOnly ? {} : { opacityDeltas: grid.map(form => form.opacity! - opacity!) }),
      deltas: grid.map(form => form.positions.map(([x, y], i) => [x - rest[i][0], y - rest[i][1]])) }];
  }
  const local = ([x, y]: Vec2): Vec2 => [(x - x0) / dx, (y - y0) / dy];
  mesh.vertices = mesh.vertices.map(local);
  for (const form of mesh.forms) form.positions = form.positions.map(local);
  for (const m of mesh.morphs) m.positions = m.positions.map(points => points.map(([x, y]) => [x / dx, y / dy]));
  model.deformers.push(warp);
  mesh.parentId = id;
  return true;
}

export function lowerShadowMasks(model: Model, layers: KraLayerSnapshot[], shadows: Shadow[], diagnostics: Diagnostic[],
  inherited = new Map<string, string[]>()) {
  if (!shadows.length) return;
  const { relations } = createShadowVisibility(layers, { shadows });
  const byRuntime = new Map(model.meshes.map(m => [m.runtimeId, m]));
  const masks = new Map<string, string>();
  const endpoints = (ids: string[] | null) => (ids ?? []).flatMap(id => byRuntime.get(runtime(id)) ?? []);
  for (const link of relations) {
    const shadow = byRuntime.get(runtime(link.id));
    if (!shadow) continue;
    const targets = endpoints(link.receiver);
    const receivers = targets.filter(canAppear);
    const casters = endpoints(link.caster).filter(canAppear);
    const absent = new Set(targets.filter(m => !canAppear(m)).map(m => m.id));
    const clippedBefore = shadow.clipBy.length;
    shadow.clipBy = shadow.clipBy.filter(id => !absent.has(id));
    if ((clippedBefore && !shadow.clipBy.length && !shadow.invertMask) || (link.caster && !casters.length) || (link.receiver && !receivers.length)) {
      shadow.opacity = 0;
      for (const form of shadow.forms) form.opacity = 0;
      for (const morph of shadow.morphs) delete morph.opacityDeltas;
      continue;
    }
    const warned = new Set<string>();
    const warn = (mesh: Mesh) => {
      if (warned.has(mesh.id)) return;
      warned.add(mesh.id);
      diagnostics.push({ severity: 'info', code: 'SHADOW_INDEPENDENT_SOURCES', objectId: shadow.id,
        message: shadow.name + ' 的显隐组合需要复核，请检查 ' + mesh.name + ' 隐藏时的投影。' });
    };
    // A painted shadow may already carry the same switch as the caster
    // and mask. A second parent would square the fade between its keys.
    const applied = new Set(switches(shadow, warn).map(gateKey));
    const requireAny = (sources: Mesh[]) => {
      if (!sources.length) return;
      const sets = sources.map(source => switches(source, warn).filter(g => !applied.has(gateKey(g))));
      const common = new Set<string>();
      for (const gate of sets[0]) {
        const key = gateKey(gate);
        if (!sets.every(list => list.some(g => gateKey(g) === key))) continue;
        common.add(key);
        if (applied.has(key)) continue;
        if (!wrap(model, shadow, [[gate]])) warn(sources[0]);
        applied.add(key);
      }
      const rest = sets.map(list => list.filter(g => !common.has(gateKey(g))));
      if (rest.every(list => list.length) && !wrap(model, shadow, rest)) warn(sources[0]);
    };
    requireAny(casters);
    const clipped = receivers.filter(m => shadow.clipBy.includes(m.id));
    if (!clipped.length || receivers.length === 1) {
      // Alpha inheritance restricts a shared projection to its own paint
      // scope. Both eyes may be receivers, but each isolated group can go dark.
      const bases = inherited.get(shadow.id);
      const local = !clipped.length && bases?.length ? receivers.filter(m => bases.includes(m.id)) : [];
      requireAny(local.length && local.length === bases?.length ? local : receivers);
      continue;
    }
    // One union, one shadow draw. Reuse the receiver's atlas region and
    // the same proxy across shadows. Never deform the actual painted sleeve.
    for (const receiver of clipped) {
      const gates = switches(receiver, warn);
      if (!gates.length) continue;
      let id = masks.get(receiver.id);
      if (!id) {
        id = randomUUID();
        const mask = structuredClone(receiver);
        Object.assign(mask, { id, runtimeId: 'ArtMesh_' + id.replaceAll('-', ''), name: receiver.name + ' · 投影裁切',
          clipBy: [], invertMask: false, opacity: 0 });
        for (const f of mask.forms) f.opacity = 0;
        for (const m of mask.morphs) delete m.opacityDeltas;
        for (const gate of gates) if (!wrap(model, mask, [[gate]], true)) warn(receiver);
        model.meshes.push(mask);
        masks.set(receiver.id, id);
      }
      shadow.clipBy = shadow.clipBy.map(item => item === receiver.id ? id! : item);
    }
  }
}
