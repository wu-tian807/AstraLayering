// Offline comparison. Run with Node 24, a completed task and a local Cubism Core.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { crc32, inflateRawSync } from 'node:zlib';
import { loadStepSnapshot } from '../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import { kraLayers } from '../.agents/skills/live2d-maker/shared/kra-catalog.ts';
import { parseXml } from '../.agents/skills/live2d-maker/shared/xml.ts';
import { selectedLayers } from '../.agents/skills/live2d-maker/shared/tools/rig-preview.ts';
import { loadRigMaterials, readShadowBindings } from '../.agents/skills/live2d-maker/shared/deformer/materials.ts';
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
const { kraPath, kraHash, layers: artwork, canvas } = await loadRigMaterials(taskRoot, taskRoot, { krita });
const snapshot = await loadStepSnapshot(taskRoot, taskRoot, artwork, { canvas });
const shadows = await readShadowBindings(taskRoot);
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
// V2 owns tracks per object. Sample each distinct grid and delta once,
// regardless of the number of meshes using the same keys.
function sampleTracks(doc) {
  if (doc.version === 1) return doc.bindings;
  const tracks = new Map();
  for (const [id, object] of Object.entries(doc.objects)) {
    if (object.grid) tracks.set(JSON.stringify(object.grid.axes), { id, axes: object.grid.axes });
    for (const [parameterId, blend] of Object.entries(object.blendShapes ?? {})) {
      for (const { value } of blend.deltas) {
        tracks.set(JSON.stringify([parameterId, value]), { id, axes: [{ parameterId, keys: [value] }] });
      }
    }
  }
  return tracks.values();
}
for (const binding of sampleTracks(snapshot.parameters)) {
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
  visit(paintStack(snapshot.layers, meshes, snapshot.deformers.layerOverrides), 1, []);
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
function decompressLzf(input, expectedLen) {
  const out = new Uint8Array(expectedLen);
  let ip = 0, op = 0;
  while (ip < input.length) {
    const ctrl = input[ip++];
    if (ctrl < 32) {
      const len = ctrl + 1;
      if (ip + len > input.length || op + len > expectedLen) return null;
      for (let i = 0; i < len; i++) out[op++] = input[ip++];
    } else {
      let len = ctrl >> 5;
      let ref = op - ((ctrl & 0x1f) << 8) - 1;
      if (len === 7) {
        if (ip >= input.length) return null;
        len += input[ip++];
      }
      if (ip >= input.length) return null;
      ref -= input[ip++];
      len += 2;
      if (ref < 0 || op + len > expectedLen) return null;
      for (let i = 0; i < len; i++) out[op++] = out[ref++];
    }
  }
  return op === expectedLen ? out : null;
}

function openVerifiedZip(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0 || buf.readUInt16LE(eocd + 8) !== total) return null;
  if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff || cdOff + cdSize > eocd) return null;
  const entries = new Map(), duplicates = new Set();
  let pos = cdOff;
  for (let i = 0; i < total; i++) {
    if (pos + 46 > cdOff + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) return null;
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) return null;
    if (pos + 46 + nameLen + extraLen + commentLen > cdOff + cdSize) return null;
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replaceAll('\\', '/');
    if (entries.has(name)) duplicates.add(name);
    else entries.set(name, { flags, method, crc, compSize, uncompSize, localOff });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  if (pos !== cdOff + cdSize) return null;
  return {
    read(name, maxBytes = 64 * 1024 * 1024) {
      if (duplicates.has(name)) return null;
      const e = entries.get(name);
      if (!e || (e.flags & 1) || e.uncompSize > maxBytes || e.localOff + 30 > cdOff) return null;
      if (buf.readUInt32LE(e.localOff) !== 0x04034b50 ||
        buf.readUInt16LE(e.localOff + 6) !== e.flags ||
        buf.readUInt16LE(e.localOff + 8) !== e.method) return null;
      if (!(e.flags & 8) && (
        buf.readUInt32LE(e.localOff + 14) !== e.crc ||
        buf.readUInt32LE(e.localOff + 18) !== e.compSize ||
        buf.readUInt32LE(e.localOff + 22) !== e.uncompSize)) return null;
      const lName = buf.readUInt16LE(e.localOff + 26);
      const lExtra = buf.readUInt16LE(e.localOff + 28);
      const start = e.localOff + 30 + lName + lExtra;
      if (start + e.compSize > cdOff) return null;
      const localName = buf.subarray(e.localOff + 30, e.localOff + 30 + lName).toString('utf8').replaceAll('\\', '/');
      if (localName !== name) return null;
      const raw = buf.subarray(start, start + e.compSize);
      let data;
      try {
        data = e.method === 0 ? raw : e.method === 8 ? inflateRawSync(raw, { maxOutputLength: maxBytes }) : null;
      } catch {
        return null;
      }
      if (!data || data.length !== e.uncompSize || crc32(data) !== e.crc) return null;
      return data;
    },
  };
}

function isKraTileDataEmpty(buf) {
  let pos = 0;
  const readLine = () => {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) return null;
    const end = nl > pos && buf[nl - 1] === 13 ? nl - 1 : nl;
    const line = Buffer.from(buf.subarray(pos, end)).toString('utf8');
    pos = nl + 1;
    return line;
  };
  if (readLine() !== 'VERSION 2') return false;
  if (readLine() !== 'TILEWIDTH 64' || readLine() !== 'TILEHEIGHT 64' || readLine() !== 'PIXELSIZE 4') return false;
  const count = Number(readLine()?.match(/^DATA (\d+)$/)?.[1]);
  if (!Number.isSafeInteger(count) || count < 0) return false;
  const pixels = 64 * 64, expectedLen = pixels * 4;
  for (let i = 0; i < count; i++) {
    const tileHeader = readLine()?.match(/^-?\d+,-?\d+,LZF,(\d+)$/);
    if (!tileHeader) return false;
    const size = Number(tileHeader[1]);
    if (size < 1 || pos + size > buf.length) return false;
    const payload = buf.subarray(pos, pos + size);
    pos += size;
    if (payload[0] === 0) {
      if (payload.length - 1 !== expectedLen) return false;
      for (let p = 0; p < pixels; p++) if (payload[1 + p * 4 + 3]) return false;
    } else if (payload[0] === 1) {
      const tile = decompressLzf(payload.subarray(1), expectedLen);
      if (!tile) return false;
      const alphaOffset = 3 * pixels;
      for (let p = 0; p < pixels; p++) if (tile[alphaOffset + p]) return false;
    } else return false;
  }
  return pos === buf.length;
}

// Inspect the authoritative saved KRA directly instead of trusting derived texture
// caches or sidecars. Fail closed (non-empty) on any missing, unsupported, or corrupt entry.
function findEmptyKraPaintLayers(sourceKraPath, expectedHash, layerUuids) {
  const empty = new Set();
  if (!layerUuids.length) return empty;
  const kraBytes = readFileSync(sourceKraPath);
  if (createHash('sha256').update(kraBytes).digest('hex') !== expectedHash) {
    throw Error('KRA changed while auditing omitted layers');
  }
  const archive = openVerifiedZip(kraBytes);
  const maindoc = archive?.read('maindoc.xml', 4_000_000);
  if (!maindoc) return empty;
  const xml = maindoc.toString('utf8');
  const dom = parseXml(xml);
  const docName = dom.getElementsByTagName('IMAGE')[0]?.getAttribute('name');
  if (!docName) return empty;
  const layerPrefix = `${docName}/layers/`;
  const catalog = kraLayers(xml, dom);
  const maskedParents = new Set();
  for (const meta of catalog.values()) {
    if (meta.parent && meta.visible !== '0' && meta.nodetype?.endsWith('mask') && meta.nodetype !== 'selectionmask') {
      maskedParents.add(meta.parent);
    }
  }
  for (const layerUuid of layerUuids) {
    const meta = catalog.get(layerUuid);
    if (!meta || meta.nodetype !== 'paintlayer' || meta.colorspacename !== 'RGBA' || meta.keyframes) continue;
    if (maskedParents.has(layerUuid) || !meta.filename || /[\\/]/.test(meta.filename)) continue;
    const defaultPixel = archive.read(`${layerPrefix}${meta.filename}.defaultpixel`, 16);
    if (!defaultPixel || defaultPixel.length !== 4 || defaultPixel[3] !== 0) continue;
    const tileData = archive.read(`${layerPrefix}${meta.filename}`);
    if (tileData && isKraTileDataEmpty(tileData)) empty.add(layerUuid);
  }
  return empty;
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
  const missingUuids = [...frame.meshes.keys()].filter(layerUuid => !meshes.has(art(layerUuid)));
  const emptyPaintLayers = findEmptyKraPaintLayers(kraPath, kraHash, missingUuids);
  for (const layerUuid of missingUuids) if (!emptyPaintLayers.has(layerUuid)) omitted.add(layerUuid);
  report.omitted = missingUuids.map(layerUuid => ({
    id: layerUuid,
    name: layers.get(art(layerUuid))?.name,
    ...(emptyPaintLayers.has(layerUuid) ? { empty: true } : {}),
  }));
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
