// Offline comparison. Run with Node 24, a completed task and a local Cubism Core.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readRig } from '../.agents/skills/live2d-maker/shared/tools/rig-context.ts';
import { selectedLayers } from '../.agents/skills/live2d-maker/shared/tools/rig-preview.ts';
import { readShadowBindings } from '../.agents/skills/live2d-maker/shared/deformer/materials.ts';
import { createShadowVisibility } from '../.agents/skills/live2d-maker/shared/deformer/shadow-visibility.js';
import { createPaintEvaluator } from '../.agents/skills/live2d-maker/shared/deformer/evaluate.js';
import { paintStack } from '../.agents/skills/live2d-maker/shared/deformer/paint.js';
import { groupMaskDrawable } from '../.agents/skills/live2d-maker/shared/deformer/render.js';
import { createExpressionPlayer } from '../.agents/skills/live2d-maker/shared/deformer/expression.js';
import { evaluateMotion3Curve } from '../.agents/skills/live2d-maker/shared/deformer/motion.js';
import { createPhysicsRuntime, physicsCopies } from '../.agents/skills/live2d-maker/shared/deformer/physics.js';
import { coreBridgeCommand } from '../web/moc3.ts';

const [task, zip, core, output, krita, acceptance] = process.argv.slice(2);
if (!output) throw Error('Usage: node scripts/audit-moc3.mjs TASK ZIP CORE REPORT [KRITA] [ACCEPTANCE]');
const taskRoot = resolve(task);
const require = createRequire(new URL('../.agents/skills/live2d-maker/package.json', import.meta.url));
const { unzipSync } = require('fflate');
const sharp = require('sharp');
const bytes = readFileSync(zip), files = unzipSync(bytes);
const names = Object.keys(files).filter(k => k.endsWith('.model3.json'));
if (names.length !== 1) throw Error('Expected one model3.json');
const prefix = names[0].slice(0, -'.model3.json'.length);
const folder = prefix.slice(0, prefix.lastIndexOf('/') + 1);
const json = file => JSON.parse(Buffer.from(files[file]).toString());
const refs = json(names[0]).FileReferences, moc = files[folder + refs.Moc];
const textures = await Promise.all(refs.Textures.map(file =>
  sharp(files[folder + file]).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true })));
const vts = json(prefix + '.vtube.json'), physics = refs.Physics && json(folder + refs.Physics);
const { snapshot } = await readRig({ taskRoot, stepDir: taskRoot, krita });
const shadows = await readShadowBindings(taskRoot, taskRoot);
const selected = new Set(selectedLayers(snapshot, undefined, undefined, shadows));
const project = createShadowVisibility(snapshot.layers, shadows);
const evaluator = createPaintEvaluator({ ...snapshot, physics: undefined });
const specs = new Map(snapshot.parameters.parameters.map(p => [p.id, p]));
const copies = physicsCopies(physics, specs);
const defaults = Object.fromEntries([...specs].map(([k, p]) => [k, p.default]));
const report = { sha256: createHash('sha256').update(bytes).digest('hex'), frames: {}, parameters: specs.size,
  physicsGroups: physics?.PhysicsSettings.length ?? 0, copies, mappings: vts.ParameterSettings.length,
  hotkeys: vts.Hotkeys.length, expressions: [], motions: [], issues: [], layers: {}, host: {} };
const issue = (reason, detail) => report.issues.push({ reason, detail });
const frames = [];
function add(label, params, native = params) {
  const kind = label.split('/')[0];
  report.frames[kind] = (report.frames[kind] ?? 0) + 1;
  const values = { ...native };
  for (const [to, from] of copies) values[to] = values[from] ?? defaults[from];
  frames.push({ label, params, native: values });
}
add('default', {});
for (const [id, s] of specs) for (const value of [s.min, s.max]) add('endpoint/' + id + '/' + value, { [id]: value });
for (const binding of snapshot.parameters.bindings) {
  const combinations = binding.axes.reduce((list, axis) => list.flatMap(prev =>
    axis.keys.map(value => ({ ...prev, [axis.parameterId]: value }))), [{}]);
  for (const params of combinations) add('binding/' + binding.id + '/' + JSON.stringify(params), params);
}
for (const x of [-30, 0, 30]) for (const y of [-25, 0, 25]) for (const form of [-1, 0, 1]) {
  for (let i = 0; i <= 10; i++) {
    const params = { ParamAngleX: x, ParamAngleY: y, ParamEyeLOpen: i / 10, ParamEyeROpen: i / 10,
      ParamMouthOpenY: i / 10, ParamMouthForm: form };
    if (Object.keys(params).every(k => specs.has(k))) add('face/' + [x,y,form,i], params);
  }
}
function clamp(id, value) {
  const p = specs.get(id);
  return Math.min(p.max, Math.max(p.min, value));
}
// Independently decode the packaged expression as VTS 1.35.10 does at full weight.
if (snapshot.expressions) {
  const player = createExpressionPlayer(snapshot.expressions, snapshot.expressionDocs, snapshot.vtube);
  for (const { id } of snapshot.expressions.expressions) {
    const file = refs.Expressions.find(x => x.File.endsWith('/' + id + '.exp3.json')).File;
    const doc = json(folder + file);
    player.setActive([id], true);
    const result = { id, parameters: doc.Parameters.length, deviations: [] };
    report.expressions.push(result);
    for (const field of ['default', 'min', 'max']) {
      const base = Object.fromEntries([...specs].map(([k, p]) => [k, p[field]]));
      const expected = player.apply({ ...base }, defaults), actual = { ...base };
      for (const blend of ['Overwrite', 'Add', 'Multiply', 'VTS_Add']) {
        for (const { Id, Blend = 'Add', Value } of doc.Parameters) {
          if (Blend !== blend) continue;
          const p = specs.get(Id), cap = Math.max(Math.abs(p.min), Math.abs(p.max));
          if (blend === 'VTS_Add') actual[Id] += Math.max(-cap, Math.min(cap, Value));
          else if (blend === 'Multiply') actual[Id] *= Math.max(-100, Math.min(100, Value));
          else actual[Id] = clamp(Id, p.default + Value);
        }
      }
      for (const k of specs.keys()) {
        expected[k] = clamp(k, expected[k]);
        actual[k] = clamp(k, actual[k]);
        if (Math.abs(expected[k] - actual[k]) > 1e-5) result.deviations.push({ field, k, expected: expected[k], actual: actual[k] });
      }
      if (field === 'default') add('expression/' + id, expected, actual);
    }
    if (result.deviations.length) issue('expression', result);
  }
}
for (const [group, clips] of Object.entries(refs.Motions ?? {})) for (const { File } of clips) {
  const { Meta, Curves } = json(folder + File);
  const refsForFile = snapshot.motions?.motions.filter(ref =>
    group === 'Idle' ? ref.role === 'idle' : File.endsWith('/' + ref.id + '.motion3.json')) ?? [];
  if (!refsForFile.length) issue('unknown motion', File);
  if (refsForFile.length === 1) {
    const source = snapshot.animations.get(refsForFile[0].source);
    if (source.Meta.Duration !== Meta.Duration || JSON.stringify(source.Curves) !== JSON.stringify(Curves))
      issue('motion differs', File);
  }
  const sim = snapshot.physics && createPhysicsRuntime(snapshot.physics, snapshot.parameters);
  const count = Math.ceil(Meta.Duration * 60);
  report.motions.push({ group, File, frames: count + 1, curves: Curves.length });
  for (let i = 0; i <= count; i++) {
    const params = {};
    for (const c of Curves) {
      if (c.Target !== 'Parameter') throw Error('Unsupported motion target ' + c.Target);
      params[c.Id] = evaluateMotion3Curve(c, Math.min(i / 60, Meta.Duration), Meta.Duration, false, Meta.AreBeziersRestricted);
    }
    add('motion/' + File + '/' + i, sim ? sim.step(params, i ? 1 / 60 : 0) : params);
  }
}
for (const key of vts.Hotkeys) if (['ToggleExpression', 'TriggerAnimation'].includes(key.Action)) {
  if (Object.keys(files).filter(f => f.split('/').at(-1) === key.File).length !== 1) issue('hotkey', key.File);
}
const header = Buffer.alloc(4);
header.writeUInt32LE(moc.length);
function batch(rows) {
  const input = Buffer.concat([header, moc, Buffer.from(rows.map(f => JSON.stringify({params: f.native}) + '\n').join(''))]);
  const { python, args, env } = coreBridgeCommand(core);
  if (process.env.LD_LIBRARY_PATH !== undefined) env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH;
  const run = spawnSync(python, args, { input, env, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (run.status !== 0) throw run.error ?? Error(run.stderr.toString());
  let cursor = 0;
  function next() {
    const len = run.stdout.readUInt32LE(cursor);
    cursor += 4;
    const data = run.stdout.subarray(cursor, cursor + len);
    cursor += len;
    if (data.length !== len) throw Error('Truncated Core frame');
    return data;
  }
  const metadata = next();
  return { metadata, next };
}
const art = uuid => 'ArtMesh_' + uuid.replaceAll('-', '');
const layers = new Map(snapshot.layers.map(l => [art(l.uuid), l]));
const maskLayouts = new Map(), anchors = new Map();
function workbench(params) {
  const solved = evaluator.evaluate(params, { applyPhysics: false, includeHiddenGeometry: true, readonlyBuffers: true });
  const frame = project.apply(solved, { selected });
  const meshes = new Map(frame.drawables.map(d => [d.id, d]));
  const visible = new Map();
  function visit(nodes, alpha, clips) {
    for (const node of nodes) {
      if (node.children) {
        for (const mask of node.masks) anchors.set(mask, node.anchor);
        visit(node.children, alpha * node.opacity, clips.concat(node.masks.map(m => art(m.uuid))));
      } else visible.set(node.id, { alpha: alpha * node.opacity, clips, inherit: node.inherit });
    }
  }
  visit(paintStack(snapshot.layers, meshes), 1, []);
  for (const [mask, anchor] of anchors) {
    meshes.set(mask.uuid, groupMaskDrawable(mask, anchor, meshes.get(anchor?.uuid), maskLayouts));
  }
  return { meshes, visible };
}
// For trimmed meshes match the retained lattice points once at rest. Never
// treat an unmatched vertex as a successful comparison.
function correspondence(points, rest) {
  const result = new Int32Array(points.length / 2).fill(-1);
  if (rest.length === points.length && points.every((p, i) => Math.abs(p - rest[i]) < .01)) {
    return result.map((_, i) => 2 * i);
  }
  const grid = new Map();
  for (let i = 0; i < rest.length; i += 2) {
    const index = Math.round(rest[i] * 10) * 1e6 + Math.round(rest[i+1] * 10);
    grid.set(index, i);
  }
  for (let i = 0; i < points.length; i += 2) {
    const index = Math.round(points[i] * 10) * 1e6 + Math.round(points[i+1] * 10);
    for (const delta of [0,1,-1,1e6,-1e6]) {
      const j = grid.get(index + delta);
      if (j !== undefined && Math.hypot(points[i] - rest[j], points[i+1] - rest[j+1]) < .01) {
        result[i / 2] = j;
        break;
      }
    }
  }
  return result;
}
// Core uses the cropped mask boundary while the workbench has a full-canvas
// lattice. Sample the actual rest triangle at each additional boundary point.
function restTriangle(x, y, { positions: p, indices }) {
  for (let i = 0; i < indices.length; i += 3) {
    const a = 2*indices[i], b = 2*indices[i+1], c = 2*indices[i+2];
    const bx = p[b]-p[a], by = p[b+1]-p[a+1], cx = p[c]-p[a], cy = p[c+1]-p[a+1];
    const det = bx*cy - by*cx;
    if (Math.abs(det) < 1e-10) continue;
    const v = ((x-p[a])*cy - (y-p[a+1])*cx)/det;
    const w = ((y-p[a+1])*bx - (x-p[a])*by)/det;
    if (Math.min(1-v-w,v,w) >= -1e-5) return { a, b, c, u: 1-v-w, v, w };
  }
}
const omitted = new Set();
let md, table;
function setup(metadata, frame, buf) {
  md = JSON.parse(metadata);
  const ids = new Set(md.params);
  for (const k of specs.keys()) if (!ids.has(k)) issue('missing parameter', k);
  for (const k of ids) if (!specs.has(k) && !copies.some(([to]) => to === k)) issue('unresolved parameter', k);
  for (const mapping of vts.ParameterSettings) if (!ids.has(mapping.OutputLive2D)) issue('mapping', mapping.OutputLive2D);
  for (const group of physics?.PhysicsSettings ?? []) {
    for (const input of group.Input) if (!ids.has(input.Source.Id)) issue('physics input', input.Source.Id);
    for (const out of group.Output) if (!ids.has(out.Destination.Id)) issue('physics output', out.Destination.Id);
  }
  const meshes = new Set(md.drawables.map(d => d.id));
  const used = new Set(md.drawables.flatMap(d => d.masks));
  for (const id of used) if (!meshes.has(id)) issue('missing mask', id);
  for (const id of frame.meshes.keys()) if (!meshes.has(art(id))) omitted.add(id);
  report.omitted = Array.from(omitted, id => ({id, name: layers.get(art(id))?.name}));
  report.clipped = md.drawables.filter(d => d.masks.length).length;
  report.maskSources = used.size;
  const signature = d => d.textureId + '/' + JSON.stringify(d.uvs);
  const painted = new Map(md.drawables.filter(d => layers.has(d.id)).map(d => [signature(d), d.id]));
  const proxySource = new Map(md.drawables.filter(d => !layers.has(d.id)).map(d => [d.id, painted.get(signature(d))]));
  let offset = 44 * md.drawables.length;
  table = md.drawables.map((d, i) => {
    const layer = layers.get(d.id), mesh = frame.meshes.get(layer?.uuid);
    const start = offset;
    offset += 4 * d.uvs.length;
    const stats = report.layers[d.id] = { name: layer?.name, masks: d.masks, vertices: d.uvs.length / 2,
      sampled: 0, maxPx: 0, maxOpacity: 0, visibility: 0, order: 0, clip: 0 };
    if (!mesh) {
      if (!used.has(d.id)) issue('unknown mesh', d.id);
      stats.proxy = true;
      stats.receiver = proxySource.get(d.id);
      if (!stats.receiver) issue('unresolved mask proxy', d.id);
      return { i, stats };
    }
    const points = d.uvs.map((_, k) => md.origin[k%2] + (k%2 ? -1 : 1) * md.ppu * buf.readFloatLE(start + k*4));
    const indices = correspondence(points, mesh.positions);
    const triangles = new Map();
    const tex = textures[d.textureId], {width, height} = tex.info;
    const ink = new Uint8Array(indices.length);
    for (let j = 0; j < indices.length; j++) {
      const u = Math.floor(d.uvs[j*2]*width), v = Math.floor((1-d.uvs[j*2+1])*height);
      ink[j] = tex.data[v*width+u] ?? 0;
      if (indices[j] >= 0 || layer.nodeType !== 'transparencymask') continue;
      const t = restTriangle(points[2*j], points[2*j+1], mesh);
      if (t) triangles.set(j, t);
    }
    stats.interpolated = triangles.size;
    stats.unmatched = indices.reduce((sum, j) => sum + Number(j < 0), 0) - triangles.size;
    stats.paintedPx = 0;
    const receivers = new Set(d.masks.map(id => proxySource.get(id) ?? id));
    return { d, i, stats, layer, indices, start, mask: used.has(d.id), triangles, ink, receivers };
  });
}
function compare(row, buf, metadata) {
  const frame = workbench(row.params);
  if (!table) setup(metadata, frame, buf);
  for (const id of omitted) if (frame.visible.has(id)) {
    issue('missing visible mesh', { id, label: row.label });
    omitted.delete(id);
  }
  const n = table.length;
  if (buf.byteOffset % 4) buf = Buffer.from(buf);
  const floats = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  const integers = new Int32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  const rank = new Map();
  for (const { d, i, stats, layer, indices, start, mask, triangles, ink, receivers } of table) {
    const opacity = floats[i], shown = !!(integers[10*n+i] & 1) && opacity > 1e-5;
    if (stats.proxy) {
      if (shown) stats.visibility++;
      continue;
    }
    const mesh = frame.meshes.get(layer.uuid), state = frame.visible.get(layer.uuid);
    const alpha = state?.alpha ?? 0;
    if (shown !== (alpha > 1e-5)) {
      stats.visibility++;
      stats.visibilityAt ??= row.label;
    }
    if (Math.abs(opacity - alpha) > stats.maxOpacity) {
      stats.maxOpacity = Math.abs(opacity - alpha);
      stats.opacityAt = [row.label, alpha, opacity];
    }
    if (state && shown) {
      rank.set(layer.uuid, { order: integers[n+i], stats });
      const missing = state.clips.some(id => !d.masks.includes(id));
      const wrongSource = !state.clips.length && mesh.clip?.by?.some(id => !receivers.has(art(id)));
      const inverse = Boolean(mesh.clip?.invert) !== Boolean(d.flags & 8);
      if (missing || wrongSource || inverse || ((state.inherit || mesh.clip?.by?.length) && !d.masks.length)) {
        stats.clip++;
        stats.clipAt ??= row.label;
      }
    }
    if (!mesh || (!shown && !state && !mask)) continue;
    stats.sampled++;
    const xy = mesh.positions, base = start/4;
    let peak = stats.maxPx ** 2, at = -1;
    let paintedPeak = stats.paintedPx ** 2;
    for (let j = 0; j < indices.length; j++) {
      const k = indices[j];
      let x = md.origin[0] + floats[base+2*j] * md.ppu;
      let y = md.origin[1] - floats[base+2*j+1] * md.ppu;
      if (k >= 0) {
        x -= xy[k];
        y -= xy[k+1];
      } else {
        const t = triangles.get(j);
        if (!t) continue;
        x -= t.u*xy[t.a] + t.v*xy[t.b] + t.w*xy[t.c];
        y -= t.u*xy[t.a+1] + t.v*xy[t.b+1] + t.w*xy[t.c+1];
      }
      const dist = x*x + y*y;
      if (!Number.isFinite(dist)) throw Error('Non-finite vertex ' + d.id);
      if (ink[j] && dist > paintedPeak) paintedPeak = dist;
      if (dist > peak) { peak = dist; at = j; }
    }
    stats.paintedPx = Math.sqrt(paintedPeak);
    if (at >= 0 && Math.sqrt(peak) > stats.maxPx) {
      stats.maxPx = Math.sqrt(peak);
      stats.worst = [row.label, at];
    }
  }
  let previous;
  for (const id of frame.visible.keys()) {
    const curr = rank.get(id);
    if (!curr) continue;
    if (previous && previous.order > curr.order) {
      curr.stats.order++;
      curr.stats.orderAt ??= [row.label, previous.stats.name];
    }
    previous = curr;
  }
}
console.log(report.frames, report.issues);
for (let i = 0; i < frames.length; i += 64) {
  const rows = frames.slice(i, i+64), { metadata, next } = batch(rows);
  for (const row of rows) compare(row, next(), metadata);
  if (i % 256 === 0) console.log('frames', i + rows.length);
}
for (const [id, s] of Object.entries(report.layers)) {
  if (s.maxPx > 1 || s.maxOpacity > 1/255 || s.visibility || s.order || s.clip || s.unmatched) issue('mesh', id);
}
const checks = ['blinkAndMouth', 'expressionsAndRelease', 'motionAndRecovery', 'tracking', 'physics', 'turnAndMasks'];
const verified = acceptance ? JSON.parse(readFileSync(acceptance, 'utf8')) : {};
for (const k of checks) report.host[k] = verified.sha256 === report.sha256 && verified[k] === true;
report.ready = report.issues.length === 0 && Object.values(report.host).every(Boolean);
writeFileSync(output, JSON.stringify(report, null, 2));
console.log({ issues: report.issues.length, ready: report.ready });
if (!report.ready) process.exitCode = 1;
