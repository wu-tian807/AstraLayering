import { randomUUID } from 'node:crypto';
import { constants } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { createRigEvaluator, topologicalOrder } from '../shared/deformer/evaluate.js';
import { resolveGroup, rigGeometry } from '../shared/deformer/mutate.js';
import type { Bbox, EvaluatedDrawable, ParameterBinding, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { buildParameterCatalog, FACE_PARAM_GROUPS, PARAMETER_GROUPS } from '../shared/deformer/parameter-catalog.js';
import { groupMaskGeometry, inverseWarpPoint, warpPointUV } from '../shared/deformer/uv-grid.js';
import type { Mesh } from './ir-builder.ts';
import type { Bounds, Triangle } from './mesh-trim.ts';
import { rigPhysics, type Morph, type Parameter } from './physics-bake.ts';
import type { Deformer, Mode } from './poses.ts';
import { gridSamples, gridWeighted, splitPhysicsBindings } from './rig-constraints.ts';
import type { Diagnostic } from './sources.ts';

export type BakeTarget = { mesh: Mesh; bounds: Bounds; paintBounds: Bounds; hidden: boolean; groupMask: boolean; anchor?: string };
type SampleAxis = { parameter: Parameter; keys: number[]; constraints?: Morph['constraints'] };
type Pose = Record<string, number>;
type Frame = Map<string, EvaluatedDrawable>;

// Rebase one sample on the view-only surface. Start at its known rest UV.
// Small displacements converge quickly. Use the shared inverse for larger bends.
function localUV(surface: Vec2[], columns: number, rows: number, target: Vec2, index: number): Vec2 {
  const initialUV: Vec2 = [(index % (columns + 1)) / columns, Math.floor(index / (columns + 1)) / rows];
  let [u, v] = initialUV;
  for (let step = 0; step < 16; step++) {
    const [x, y] = warpPointUV(surface, columns, rows, u, v);
    const dx = target[0] - x, dy = target[1] - y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 1e-6) return [u, v];
    u += dx;
    v += dy;
  }
  return inverseWarpPoint([0, 0, 1, 1], surface, columns, rows, ...target, { initialUV });
}

function bbox([x, y, w, h]: Bounds): Bbox {
  return [x, y, x + w, y + h];
}

function* samples(axes: SampleAxis[], depth = axes.length - 1, keys: number[] = []): Generator<number[]> {
  if (depth < 0) {
    yield [...keys];
    return;
  }
  for (const value of axes[depth].keys) {
    keys[depth] = value;
    yield* samples(axes, depth - 1, keys);
  }
}

function parameterGroups(snapshot: StepSnapshot) {
  const { groups, byId } = buildParameterCatalog(snapshot);
  const result: { id: string; name: string; members: string[] }[] = [];
  function add(key: string, name: string, members: string[]) {
    if (members.length) result.push({ id: 'Group_' + key, name, members });
  }
  for (const { key, label, items } of groups) {
    if (key === 'face') {
      for (const { id, label, ids } of FACE_PARAM_GROUPS) add(id, label, ids.filter(id => byId.has(id)));
    } else if (key === 'other') {
      const controls = items.filter(item => !item.reason);
      add('vtube', PARAMETER_GROUPS.vtube, controls.filter(i => i.mappings.length).map(i => i.spec.id));
      add('other', label, controls.filter(i => !i.mappings.length).map(i => i.spec.id));
      add('physics', '物理输出', items.filter(i => i.reason).map(i => i.spec.id));
    } else {
      add(key, label, items.map(i => i.spec.id));
    }
  }
  return result;
}

// A shared, uniformly subdivided grid must include every source knot line.
function commonDivisions(a: number, b: number) {
  let x = a, y = b;
  while (y) [x, y] = [y, x % y];
  return a / x * b;
}

export function prepareRigPoses(source: StepSnapshot, diagnostics: Diagnostic[], mode: Mode) {
  const deformers: Deformer[] = [];
  const primaryIds = new Set(source.parameters.bindings.filter(track => track.mode === 'primary')
    .flatMap(track => track.axes.map(axis => axis.parameterId)));
  // All axes of a joint grid must remain ordinary Cubism parameters.
  const multiAxisBlendIds = new Set(source.parameters.bindings.filter(track => track.mode === 'blend' && track.axes.length > 1)
    .flatMap(track => track.axes.map(axis => axis.parameterId)));
  const ordinary = new Set([...primaryIds, ...multiAxisBlendIds]);
  const snapshot = splitPhysicsBindings(source, ordinary);
  const outputs = new Set(snapshot.physics?.groups.flatMap(group => group.outputs.map(output => output.param)));
  const specs = snapshot.parameters.parameters;
  const bindings = snapshot.parameters.bindings;
  const blendIds = new Set(bindings.filter(track => track.mode === 'blend')
    .flatMap(track => track.axes.map(axis => axis.parameterId)));
  // Independent opacity tracks on the same ArtMesh are additive. Keeping them all
  // on the primary grid multiplies unrelated key counts (e.g. sleeve shadows).
  // Parent opacity is multiplicative, so it still needs ordinary sampled forms.
  const meshes = new Set(snapshot.layers.filter(l => l.nodeType === 'paintlayer').map(l => l.uuid));
  const opacityByMesh = new Map<string, Set<string>>();
  const appearanceParamIds = new Set<string>();
  const tracksByNode = new Map<string, Set<ParameterBinding>>();
  const geometryTracks = new Map<string, Set<ParameterBinding>>();
  const visibilityNodes = new Set<string>();
  const appearanceAxes = new Map<string, Set<string>>();
  const targetsByBinding = new Map<ParameterBinding, Set<string>>();
  for (const binding of bindings) {
    const targets = new Set<string>();
    targetsByBinding.set(binding, targets);
    const group = resolveGroup(snapshot.forms, binding.source);
    for (const name of new Set(Object.values(binding.keyforms))) {
      for (const [id, form] of Object.entries(group.poses[name] ?? {})) {
        targets.add(id);
        if (!tracksByNode.has(id)) tracksByNode.set(id, new Set());
        tracksByNode.get(id)!.add(binding);
        if (form.points || form.rotation || form.glueIntensity !== undefined) {
          if (!geometryTracks.has(id)) geometryTracks.set(id, new Set());
          geometryTracks.get(id)!.add(binding);
        }
        if (form.visible !== undefined) visibilityNodes.add(id);
        if (form.visible !== undefined || form.opacity !== undefined || form.drawOrder !== undefined
          || form.multiplyColor || form.screenColor) {
          if (!appearanceAxes.has(id)) appearanceAxes.set(id, new Set());
          for (const { parameterId } of binding.axes) {
            appearanceAxes.get(id)!.add(parameterId);
          }
        }
        if (binding.mode !== 'blend') continue;
        if (form.visible !== undefined || form.drawOrder !== undefined || form.multiplyColor || form.screenColor ||
          (form.opacity !== undefined && !meshes.has(id))) {
          for (const axis of binding.axes) appearanceParamIds.add(axis.parameterId);
        } else if (form.opacity !== undefined) {
          if (!opacityByMesh.has(id)) opacityByMesh.set(id, new Set());
          for (const axis of binding.axes) opacityByMesh.get(id)!.add(axis.parameterId);
        }
      }
    }
  }
  const separateOpacity = new Set([...opacityByMesh.values()].filter(ids => ids.size > 1).flatMap(ids => [...ids]));
  for (const track of bindings) {
    if (track.constraints?.length && track.axes.length === 1) separateOpacity.add(track.axes[0].parameterId);
  }
  for (const ids of opacityByMesh.values()) {
    for (const id of ids) if (!separateOpacity.has(id)) appearanceParamIds.add(id);
  }
  const definitions = new Map(snapshot.deformers.deformers.map(node => [node.id, node]));
  // A constrained rotation needs its weight in local space, before the next
  // joint rotates. Use the joint's own existing grid when it covers every
  // controlling axis. Leave shared mesh/physics BlendShapes unchanged.
  const localConstraints = new Set<ParameterBinding>();
  if (mode === 'hybrid' && !snapshot.deformers.glues?.length) {
    const shared = new Set<string>();
    for (const [id, tracks] of tracksByNode) {
      if (definitions.get(id)?.kind === 'rotation') continue;
      for (const track of tracks) for (const axis of track.axes) shared.add(axis.parameterId);
    }
    for (const [track, targets] of targetsByBinding) {
      if (!track.constraints?.length || track.axes.length !== 1 || !targets.size) continue;
      const driver = track.axes[0].parameterId;
      if (shared.has(driver)) continue;
      const covered = track.constraints.every(c => ordinary.has(c.parameterId) && [...targets].every(id =>
        [...tracksByNode.get(id)!].some(t => t.axes.some(a => a.parameterId === c.parameterId))));
      if (covered) localConstraints.add(track);
    }
    for (const track of localConstraints) ordinary.add(track.axes[0].parameterId);
  }
  const parameters = specs.map((spec): Parameter => ({
    id: randomUUID(), runtime_id: spec.id, name: spec.name ?? spec.id,
    minimum: spec.min, maximum: spec.max, default_value: spec.default, repeat: spec.repeat,
    // Cubism BlendShapes use a neutral key at zero. An ordinary key grid can
    // retain the source parameter's nonzero default and its geometry or appearance.
    kind: spec.default === 0 && blendIds.has(spec.id) && !ordinary.has(spec.id) && !appearanceParamIds.has(spec.id)
      ? 'blend_shape' : undefined,
  }));
  const byParameter = new Map(parameters.map(parameter => [parameter.runtime_id, parameter]));
  const layers = new Map(snapshot.layers.map(layer => [layer.uuid, layer]));
  const glueByMesh = new Map<string, typeof glues>();
  const glues = snapshot.deformers.glues ?? [];
  for (const glue of glues) {
    for (const id of [glue.meshA, glue.meshB]) {
      if (!glueByMesh.has(id)) glueByMesh.set(id, []);
      glueByMesh.get(id)!.push(glue);
    }
  }
  const maskSources = new Set(Object.values(snapshot.deformers.layerOverrides ?? {}).flatMap(override => override.clip?.by ?? []));
  const animatedVisibility = new Set(snapshot.layers.filter(layer => visibilityNodes.has(layer.uuid)).map(layer => layer.uuid));
  if (mode === 'fit') diagnostics.push({ severity: 'loss', code: 'RIG_V3_FIT_UNSUPPORTED',
    message: 'v3 快照使用 ArtMesh 烘焙，Warp 拟合仅适用于旧版九轴模型。' });
  // Sample full-strength deltas. Cubism applies the live constraint once,
  // including when its weight at the controlling parameter's default is zero.
  const samplingBindings = bindings.map(track => {
    if (!track.constraints?.length) return track;
    if (track.axes.length !== 1 || byParameter.get(track.axes[0].parameterId)?.kind !== 'blend_shape') {
      // Grid constraints are sampled by the original evaluator, exactly once.
      if (gridWeighted(track) || localConstraints.has(track)) return track;
      diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_CONSTRAINT', objectId: track.id,
        message: `${track.id} 无法作为原生单轴 BlendShape 保留约束。` });
      return track;
    }
    return { ...track, constraints: [] };
  });
  if (Object.values(snapshot.deformers.layerOverrides ?? {}).some(override => override.textureRepeat)) {
    diagnostics.push({ severity: 'loss', code: 'RIG_V3_TEXTURE_REPEAT', message: '贴图图集使用 Clamp，省略 v3 贴图重复设置。' });
  }

  const parents = (id: string) => definitions.get(id)?.parent ?? snapshot.deformers.parents?.[id];
  const roots = new Map<string, { id: string; point: (x: number, y: number) => Vec2 }>();
  function nativeParent(id: string, active: typeof roots) {
    for (let p = parents(id); p; p = parents(p)) if (active.has(p)) return active.get(p);
  }
  function relevantTracks(id: string, appearance?: Set<string>, paramDepth?: Map<string, number>, active = roots,
    geometryOnly = false) {
    const index = geometryOnly ? geometryTracks : tracksByNode;
    const visited = new Set<string>();
    const tracks = new Set<ParameterBinding>();
    const pending: [string, number][] = [[id, 0]];
    while (pending.length) {
      const [node, depth] = pending.pop()!;
      if (visited.has(node)) continue;
      visited.add(node);
      if (appearance && !geometryOnly) for (const axis of appearanceAxes.get(node) ?? []) appearance.add(axis);
      for (const binding of index.get(node) ?? []) {
        tracks.add(binding);
        if (paramDepth) {
          for (const { parameterId } of binding.axes) {
            paramDepth.set(parameterId, Math.max(paramDepth.get(parameterId) ?? 0, depth));
          }
        }
      }
      const parent = parents(node);
      if (parent && !active.has(parent)) pending.push([parent, depth + 1]);
      for (const glue of glueByMesh.get(node) ?? []) pending.push([glue.id, depth], [glue.meshA, depth], [glue.meshB, depth]);
    }
    return [...tracks];
  }

  function axesFor(id: string, tracks = relevantTracks(id)) {
    const byId = Map.groupBy(tracks.flatMap(track => track.axes.map(axis => ({
      keys: byParameter.get(axis.parameterId)!.kind === 'blend_shape' ? axis.keys : gridSamples(track, axis),
      parameterId: axis.parameterId, outOfRange: axis.outOfRange, constraints: track.constraints ?? [],
    }))), axis => axis.parameterId);
    return [...byId].map(([runtimeId, axes]): SampleAxis => {
      const parameter = byParameter.get(runtimeId)!;
      // Corrective tracks may introduce their own transition keys between primary poses.
      const keys = new Set(axes.flatMap(axis => axis.keys));
      for (const track of tracks) if (localConstraints.has(track)) {
        for (const c of track.constraints!) if (c.parameterId === runtimeId) for (const k of c.keys) keys.add(k);
      }
      keys.add(parameter.default_value);
      // Core hides an ArtMesh outside its key table, even when the source
      // binding clamps. Sample both endpoints through the source evaluator.
      if (keys.size > 1 || axes.some(axis => axis.outOfRange === 'disable')) {
        keys.add(parameter.minimum);
        keys.add(parameter.maximum);
      }
      const result: SampleAxis = { parameter, keys: [...keys].sort((a, b) => a - b) };
      if (parameter.kind === 'blend_shape' && axes.some(axis => axis.constraints.length)) {
        const constraints = axes[0].constraints;
        if (axes.some(axis => !isDeepStrictEqual(axis.constraints, constraints))) {
          diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_CONSTRAINT', objectId: id,
            message: `${id} 上的 ${runtimeId} 使用了不同的约束，不能合并为同一个 BlendShape。` });
        } else {
          result.constraints = constraints.map(c => ({
            parameter: byParameter.get(c.parameterId)!.id, keys: c.keys, weights: c.weights,
          }));
        }
      }
      return result;
    }).filter(axis => axis.keys.length > 1);
  }

  // Sample each joint once in its parent's rest space. Baking a chain
  // into additive per-mesh offsets loses rotation of child translations.
  function extractNativeDeformers(targets: Map<string, BakeTarget>) {
    if (mode !== 'hybrid' || glues.length) return;
    const children = new Map<string, number>();
    for (const [id, target] of targets) {
      for (let p = parents(target.anchor ?? id); p; p = parents(p)) {
        children.set(p, (children.get(p) ?? 0) + 1);
      }
    }
    // Definitions can be authored child first. Stop at the first ancestor
    // that must stay baked. Never skip a moving node or apply a parent twice.
    for (const def of topologicalOrder(snapshot.deformers.deformers)) {
      if (!children.has(def.id) || appearanceAxes.has(def.id)) continue;
      let ancestor = def.parent;
      while (ancestor && !tracksByNode.has(ancestor) && definitions.get(ancestor)?.kind === 'rotation') {
        ancestor = definitions.get(ancestor)!.parent;
      }
      const parent = ancestor ? roots.get(ancestor) : undefined;
      if (ancestor && (!parent || definitions.get(ancestor)?.kind !== 'rotation')) continue;
      const tracks = [...tracksByNode.get(def.id) ?? []];
      if (!tracks.length || tracks.some(track => (track.constraints?.length && !localConstraints.has(track))
        || track.axes.some(axis => axis.interpolation === 'step'))) continue;
      const authored = tracks.flatMap(track => {
        const { poses } = resolveGroup(snapshot.forms, track.source);
        return [...new Set(Object.values(track.keyforms))].map(name => poses[name]?.[def.id]).filter(Boolean);
      });
      if (authored.some(f => f.rotation?.reflectX || f.rotation?.reflectY)) continue;
      const axes = axesFor(def.id);
      const ordinary = axes.filter(a => a.parameter.kind !== 'blend_shape');
      const additive = axes.filter(a => a.parameter.kind === 'blend_shape');
      if (!axes.length || ordinary.some(a => a.parameter.default_value !== 0) ||
        ordinary.reduce((n, a) => n * a.keys.length, 1) > 4096) continue;

      const local = { ...snapshot, physics: undefined, parameters: { ...snapshot.parameters, bindings: tracks },
        deformers: { ...snapshot.deformers, deformers: [{ ...def, parent: null }] } };
      const space = (values: Pose) => rigGeometry(local, values).deformerSpace(def.id);
      const id = randomUUID();
      const common = { id, name: def.name?.trim() || def.id, parentId: parent?.id ?? '', partId: '',
        axes: ordinary.map(({ parameter, keys }, index) => ({ parameter: parameter.id, keys, native: keys, index })) };
      function sample<T>(read: (s: ReturnType<typeof space>) => T, subtract: (a: T, b: T) => T) {
        const rest = read(space({}));
        const forms = Array.from(samples(ordinary), keys => {
          const pose = Object.fromEntries(ordinary.map((a, i) => [a.parameter.runtime_id, keys[i]]));
          return { keys, value: read(space(pose)) };
        });
        const morphs = additive.map(({ parameter, keys }) => ({
          parameter: parameter.id, keys, baseIndex: keys.indexOf(parameter.default_value),
          deltas: keys.map(v => subtract(read(space({ [parameter.runtime_id]: v })), rest)),
        }));
        return { forms, morphs };
      }
      if (def.kind === 'rotation') {
        const { forms, morphs } = sample(s => {
          const [x, y] = s.point(def.pivot);
          const origin: Vec2 = parent?.point(x, y) ?? [x - snapshot.canvas[0] / 2, snapshot.canvas[1] / 2 - y];
          return { origin, angle: -s.angle(def.pivot), scale: s.scale };
        }, (a, b) => ({
          origin: [a.origin[0] - b.origin[0], a.origin[1] - b.origin[1]] as Vec2,
          angle: a.angle - b.angle, scale: a.scale - b.scale,
        }));
        if (forms.some(f => Math.abs(f.value.angle) >= 180)) continue;
        roots.set(def.id, { id, point: (x, y) => [x - def.pivot[0], def.pivot[1] - y] });
        deformers.push({ ...common, runtimeId: 'Rotation_' + id.replaceAll('-', ''), kind: 'rotation',
          forms: forms.map(({ keys, value }) => ({ keys, ...value })), morphs });
      } else {
        // A blended lattice offset belongs on the parent controls, not in
        // the child's (possibly rotated) UV frame. Preserve all knot lines.
        // Keep a single, unshared top-level grid directly editable on its mesh.
        if (def.quad === false || (!parent && !additive.length && children.get(def.id) === 1)) continue;
        const columns = authored.reduce((n, f) => commonDivisions(n, f.cols ?? 1), 1);
        const rows = authored.reduce((n, f) => commonDivisions(n, f.rows ?? 1), 1);
        // Avoid turning mutually prime resolutions into a huge editable cage.
        const largest = Math.max(...authored.map(f => ((f.cols ?? 1) + 1) * ((f.rows ?? 1) + 1)));
        if ((columns + 1) * (rows + 1) > Math.max(largest, 1024)) continue;
        const [x0, y0, x1, y1] = def.bbox;
        const { forms, morphs } = sample(s =>
          Array.from({ length: (columns + 1) * (rows + 1) }, (_, i): Vec2 => {
            const x = x0 + (x1 - x0) * (i % (columns + 1)) / columns;
            const y = y0 + (y1 - y0) * Math.floor(i / (columns + 1)) / rows;
            const [u, v] = s.point([x, y]);
            return parent?.point(u, v) ?? [u - snapshot.canvas[0] / 2, snapshot.canvas[1] / 2 - v];
          }), (a, b) => a.map(([x, y], i): Vec2 => [x - b[i][0], y - b[i][1]]));
        roots.set(def.id, { id, point: (x, y) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)] });
        deformers.push({ ...common, runtimeId: 'Warp_' + id.replaceAll('-', ''), kind: 'warp', columns, rows,
          quad: true, forms: forms.map(({ keys, value }) => ({ keys, positions: value })), morphs });
      }
    }
  }

  function bake(targets: Map<string, BakeTarget>, materialized: boolean) {
    if (!targets.size) return;
    if (materialized) extractNativeDeformers(targets);
    // A joint under a curved warp inherits its pivot and local angle, not
    // curvature over the whole limb. Bake those branches up to the nearest
    // native rotation, leaving other children attached to the shared warp.
    const regular = new Map<string, BakeTarget>(), jointBranches = new Map<string, BakeTarget>();
    for (const [id, target] of targets) {
      let joint = false, bakeWarp = false;
      for (let p = parents(target.anchor ?? id); p; p = parents(p)) {
        const rotation = definitions.get(p)?.kind === 'rotation';
        if (roots.has(p)) {
          bakeWarp = joint && !rotation;
          break;
        }
        if (rotation) joint = true;
      }
      (bakeWarp ? jointBranches : regular).set(id, target);
    }
    bakeBatch(regular, materialized, roots);
    if (jointBranches.size) {
      const rotations = new Map([...roots].filter(([id]) => definitions.get(id)?.kind === 'rotation'));
      bakeBatch(jointBranches, materialized, rotations);
    }
  }

  function bakeBatch(targets: Map<string, BakeTarget>, materialized: boolean, active: typeof roots) {
    if (!targets.size) return;
    const [width, height] = snapshot.canvas;
    const catalog = snapshot.layers.map(layer => {
      const bounds = targets.get(layer.uuid)?.paintBounds;
      // The KRA groups carry their own opacity in the Offscreen stack.
      return { ...layer, effectiveOpacity: layer.opacity, bbox: bounds ? bbox(bounds) : layer.bbox };
    });
    const tree = snapshot.deformers;
    const localTree = active.size ? { ...tree,
      deformers: tree.deformers.map(d => d.parent && active.has(d.parent) ? { ...d, parent: null } : d),
      parents: Object.fromEntries(Object.entries(tree.parents ?? {}).filter(([, p]) => !p || !active.has(p))),
    } : tree;
    const evaluator = createRigEvaluator({ ...snapshot, deformers: localTree, layers: catalog,
      parameters: { ...snapshot.parameters, bindings: samplingBindings } });
    const evaluate = (pose?: Pose) => evaluator.evaluate(pose, { applyPhysics: false, includeHiddenGeometry: true });
    const base = new Map(evaluate().drawables.map(drawable => [drawable.id, drawable]));
    const finishCorrections: (() => void)[] = [];
    const jobs = new Map<string, { pose: Pose; callbacks: ((frame: Frame) => void)[] }>();
    const enqueue = (values: [string, number][], callback: (frame: Frame) => void) => {
      const entries = values.filter(([id, value]) => value !== byParameter.get(id)!.default_value).sort(([a], [b]) => a.localeCompare(b));
      if (!entries.length) return callback(base);
      const key = JSON.stringify(entries);
      if (!jobs.has(key)) jobs.set(key, { pose: Object.fromEntries(entries), callbacks: [] });
      jobs.get(key)!.callbacks.push(callback);
    };

    for (const [id, { mesh, bounds, paintBounds, hidden, groupMask, anchor }] of targets) {
      const anchorBounds = anchor && targets.get(anchor)?.paintBounds;
      const maskBox = bbox(paintBounds);
      const anchorBox = anchorBounds ? bbox(anchorBounds) : undefined;
      const geometry = (frame: Frame) => groupMask
        ? groupMaskGeometry(maskBox, anchorBox, anchor && anchorBox ? frame.get(anchor) : undefined)
        : frame.get(id)!;
      const rest = base.get(id);
      if (!groupMask && !rest) continue;
      const [x, y, w, h] = bounds;
      const [px, py, pw, ph] = paintBounds;
      const appearance = (frame: EvaluatedDrawable) => ({
        opacity: hidden || !frame.visible || !frame.enabled ? 0 : frame.opacity,
        drawOrder: frame.drawOrder, multiplyColor: frame.multiplyColor, screenColor: frame.screenColor,
      });
      if (rest) Object.assign(mesh, appearance(rest));
      const trackOwner = groupMask && anchorBox ? anchor! : id;
      // A KRA group mask follows the anchor's geometry. Its coverage is independent
      // of the anchor's own opacity, draw order and color tracks.
      const meshParams = new Set<string>(), paramDepth = new Map<string, number>();
      const tracks = relevantTracks(trackOwner, meshParams, paramDepth, active, groupMask);
      let axes = axesFor(trackOwner, tracks);
      if (groupMask && anchor && !anchorBox && relevantTracks(anchor).length) {
        diagnostics.push({ severity: 'loss', code: 'RIG_V3_STATIC_GROUP_MASK', objectId: id,
          message: `${mesh.name} 的跟随图层没有可用贴图，组蒙版将固定在原位。` });
      }
      // Preflight needs the actual visibility keys for inherited clips and
      // shadow switches. Reuse the same sampling jobs on placeholder quads.
      if (!materialized) {
        axes = axes.filter(a => meshParams.has(a.parameter.runtime_id));
        if (!axes.length || groupMask) continue;
      }
      let primary = axes.filter(axis => axis.parameter.kind !== 'blend_shape');
      const neutral = geometry(base);
      const root = nativeParent(trackOwner, active);
      if (root) mesh.parentId = root.id;
      const localPoint = root?.point ?? ((x: number, y: number): Vec2 => [x - width / 2, height / 2 - y]);
      const positions = (drawable: Pick<EvaluatedDrawable, 'positions'>) =>
        Array.from({ length: drawable.positions.length / 2 }, (_, i): Vec2 =>
          localPoint(drawable.positions[i * 2], drawable.positions[i * 2 + 1]));
      if (materialized) {
        mesh.vertices = positions(neutral);
        mesh.uvs = Array.from({ length: neutral.uvs.length / 2 }, (_, index) =>
          [(px - x + pw * neutral.uvs[index * 2]) / w, 1 - (py - y + ph * neutral.uvs[index * 2 + 1]) / h]);
        mesh.triangles = Array.from({ length: neutral.indices.length / 3 }, (_, index): Triangle =>
          [neutral.indices[index * 3], neutral.indices[index * 3 + 1], neutral.indices[index * 3 + 2]]);
      }
      // Partition independent primary parameter grids into connected components by shared tracks.
      // Independent geometry-only components compose through parent Warp deformers instead of
      // multiplying their key counts into a Cartesian product on a single ArtMesh.
      const unusedHidden = hidden && !groupMask && !maskSources.has(id);
      let project = materialized ? positions : () => mesh.vertices;
      let localize: ((forms: typeof mesh.forms) => void) | undefined;
      const totalForms = primary.reduce((n, axis) => n * axis.keys.length, 1);
      // A parameter's Cubism type is model-wide, but only a joint physics
      // track on this mesh or its ancestors requires a split. An unrelated
      // track sharing its view axis must not flatten a curved local grid.
      const hasMultiAxisDriven = tracks.some(t => t.mode === 'blend' && t.axes.length > 1 &&
        t.axes.some(a => outputs.has(a.parameterId)));
      if (materialized && !unusedHidden && primary.length > 1 && (hasMultiAxisDriven || (mode !== 'bake' && totalForms > 64))) {
        const groups = primary.map(a => [a]);
        for (const track of tracks) {
          const ids = new Set(track.axes.map(a => a.parameterId));
          if (localConstraints.has(track)) for (const c of track.constraints!) ids.add(c.parameterId);
          const touched = groups.filter(group => group.some(a => ids.has(a.parameter.runtime_id)));
          if (touched.length < 2) continue;
          for (const other of touched.slice(1)) {
            touched[0].push(...other);
            groups.splice(groups.indexOf(other), 1);
          }
        }
        const columns = neutral.uvs.indexOf(1) / 2;
        const rows = mesh.vertices.length / (columns + 1) - 1;
        // Warp child coordinates are normalized in the parent's regular rest grid.
        const regular = columns > 0 && rows > 0 && Number.isInteger(rows) && mesh.vertices.every((_, i) =>
          Math.abs(neutral.positions[2 * i] - px - pw * (i % (columns + 1)) / columns) < 0.001 &&
          Math.abs(neutral.positions[2 * i + 1] - py - ph * Math.floor(i / (columns + 1)) / rows) < 0.001);
        const canSplit = regular || (groupMask && columns > 0 && rows > 0 && Number.isInteger(rows));
        const localAxes = new Set([...geometryTracks.get(trackOwner) ?? []].flatMap(t => t.axes.map(a => a.parameterId)));
        // Cropping a mask can leave uneven cells along its edges. A Cubism Warp
        // assumes uniform spacing, so keep those local keys on the mask vertices.
        if (groupMask && !regular) {
          for (const axis of localAxes) meshParams.add(axis);
        }
        // A common view axis can condition several independent physics offsets.
        // Keep each (driver, view) pair intact without crossing every driver
        // with its siblings. The underlying pose belongs to the main grid.
        const corrections = new Map<SampleAxis[], SampleAxis>();
        if (canSplit && hasMultiAxisDriven && totalForms > 64) {
          for (const grid of [...groups]) {
            const byView = new Map<SampleAxis, SampleAxis[]>();
            for (const driver of grid) {
              const id = driver.parameter.runtime_id;
              if (!outputs.has(id) || primaryIds.has(id) || meshParams.has(id)) continue;
              const uses = tracks.filter(t => t.axes.some(a => a.parameterId === id));
              const others = new Set(uses.flatMap(t => t.axes.map(a => a.parameterId)).filter(key => key !== id));
              const view = grid.find(a => others.has(a.parameter.runtime_id) && primaryIds.has(a.parameter.runtime_id));
              if (!view || others.size !== 1 || uses.some(t => t.mode !== 'blend')) continue;
              if (!byView.has(view)) byView.set(view, []);
              byView.get(view)!.push(driver);
            }
            for (const [view, drivers] of byView) {
              if (drivers.length < 2) continue;
              for (const driver of drivers) {
                grid.splice(grid.indexOf(driver), 1);
                const pair = [driver, view];
                groups.push(pair);
                corrections.set(pair, view);
              }
            }
          }
        }
        if (groups.length > 1 && canSplit) {
          // Bind intersecting axes in one table when separating a dense
          // local surface would resample its deformation at the wrong pose.
          if (!corrections.size && (groupMask || columns > 1 || rows > 1)) {
            const geometry = new Set(relevantTracks(trackOwner, undefined, undefined, active, true)
              .flatMap(t => t.axes.map(a => a.parameterId)));
            const geometric = groups.filter(g => g.some(a => geometry.has(a.parameter.runtime_id)));
            const fits = (axes: SampleAxis[]) => {
              const keys = axes.reduce((n, a) => n * a.keys.length, 1);
              return keys <= 576 && keys * mesh.vertices.length <= 600_000;
            };
            // Do not detach a joint axis from its moving pivot. Keep the full
            // geometry on one grid if possible. Otherwise isolate independent
            // physics outputs before considering the remaining primary grid.
            const surfaces = fits(geometric.flat()) && (active !== roots || localAxes.size)
              ? geometric
              : geometric.filter(g => !g.some(a => outputs.has(a.parameter.runtime_id) && !primaryIds.has(a.parameter.runtime_id)));
            const combined = surfaces.flat();
            if (surfaces.length > 1 && fits(combined)) {
              for (const g of surfaces) groups.splice(groups.indexOf(g), 1);
              groups.push(combined);
            }
          }
          // Nest ancestor deformers (Body -> Head -> local) strictly outside leaf grids so
          // child warps stay inside [0, 1] without Bezier extrapolation distortion.
          const groupDepth = (g: SampleAxis[]) => Math.max(...g.map(a => paramDepth.get(a.parameter.runtime_id) ?? 0));
          groups.sort((a, b) =>
            (groupDepth(b) - groupDepth(a))
            || (Number(a.some(x => outputs.has(x.parameter.runtime_id))) - Number(b.some(x => outputs.has(x.parameter.runtime_id)))));
          // Keep connected axes together when any one needs ArtMesh keyforms.
          const absolute = groups.filter(grid => !corrections.has(grid));
          const onMesh = absolute.filter(grid => grid.some(a => meshParams.has(a.parameter.runtime_id)));
          if (!onMesh.length) onMesh.push(absolute.at(-1)!);
          primary = onMesh.flat();
          // Each physics offset is authored at a particular view. The outer
          // surface owns this common view once. Child keys are expressed in
          // that surface's UV coordinates, not at shifted canvas positions.
          const views = new Set(corrections.values());
          const shared = views.size === 1 ? [...views][0] : undefined;
          const viewIndex = shared ? primary.indexOf(shared) : -1;
          const outer = groups.find(g => !onMesh.includes(g));
          const rebase = regular && (columns > 1 || rows > 1) && viewIndex >= 0 && outer && corrections.has(outer);
          const surfaceByKey = new Map<number, Vec2[]>();
          const normalized = (drawable: Pick<EvaluatedDrawable, 'positions'>) =>
            Array.from({ length: drawable.positions.length / 2 }, (_, i): Vec2 =>
              [(drawable.positions[2 * i] - px) / pw, (drawable.positions[2 * i + 1] - py) / ph]);
          if (rebase && shared) {
            for (const key of shared.keys) enqueue([[shared.parameter.runtime_id, key]], frame => {
              surfaceByKey.set(key, normalized(geometry(frame)));
            });
            localize = forms => {
              for (const form of forms) {
                const surface = surfaceByKey.get(form.keys[viewIndex])!;
                form.positions = form.positions.map((p, i) => localUV(surface, columns, rows, p, i));
              }
            };
          }
          const cornerIndices = regular ? null
            : [0, columns, rows * (columns + 1), rows * (columns + 1) + columns];
          for (const grid of groups) {
            if (onMesh.includes(grid)) continue;
            const corners = cornerIndices;
            const warpCols = corners ? 1 : columns;
            const warpRows = corners ? 1 : rows;
            const sampleWarp = (pts: Vec2[]) => corners ? corners.map(i => pts[i]) : pts;
            const warpId = randomUUID(), toParent = project;
            const forms = Array.from(samples(grid), keys => ({ keys, positions: [] as Vec2[] }));
            const view = corrections.get(grid);
            const references = new Map<number, Vec2[]>();
            const origin = sampleWarp(toParent(neutral));
            // A reference pose can be queued after its offset by a different mesh.
            // Resolve the differences after all shared samples have been evaluated.
            if (view && !rebase) for (const key of view.keys) {
              enqueue([[view.parameter.runtime_id, key]], frame => {
                references.set(key, sampleWarp(toParent(geometry(frame))));
              });
            }
            for (const form of forms) {
              enqueue(grid.map((a, i) => [a.parameter.runtime_id, form.keys[i]]), frame => {
                form.positions = sampleWarp(toParent(geometry(frame)));
              });
            }
            if (view && rebase && grid !== outer) finishCorrections.push(() => {
              for (const form of forms) {
                const surface = surfaceByKey.get(form.keys[1])!;
                form.positions = form.positions.map((p, i) => localUV(surface, columns, rows, p, i));
              }
            });
            if (view && !rebase) finishCorrections.push(() => {
              for (const form of forms) {
                const reference = references.get(form.keys[1])!;
                form.positions = form.positions.map(([x, y], i) => [
                  origin[i][0] + (x - reference[i][0]), origin[i][1] + (y - reference[i][1]),
                ]);
              }
            });
            deformers.push({ id: warpId, runtimeId: 'Warp_' + warpId.replaceAll('-', ''), name: mesh.name + ' · ' + grid.map(a => a.parameter.name).join(' / '),
              kind: 'warp', columns: warpCols, rows: warpRows, quad: true, partId: mesh.partId, parentId: mesh.parentId, forms,
              axes: grid.map(({ parameter, keys }, index) => ({ parameter: parameter.id, keys, native: keys, index })) });
            mesh.parentId = warpId;
            project = normalized;
          }
          mesh.vertices = project(neutral);
        }
      }
      mesh.axes = unusedHidden ? [] : primary.map(axis => ({ parameter: axis.parameter.id, keys: axis.keys }));
      if (!unusedHidden && primary.length) {
        // Even the shortest JSON coordinate pair "[0,0]" needs five characters.
        const minChars = primary.reduce((n, axis) => n * axis.keys.length, mesh.vertices.length * 5);
        if (minChars > constants.MAX_STRING_LENGTH) throw Error(`${mesh.name} 的关键形超过 Node.js 单个 JSON 字符串容量`);
        mesh.forms = Array.from(samples(primary), keys => ({ keys, positions: [] }));
        if (localize) {
          const apply = localize;
          finishCorrections.push(() => apply(mesh.forms));
        }
        for (const form of mesh.forms) {
          enqueue(primary.map((axis, index) => [axis.parameter.runtime_id, form.keys[index]]), frame => {
            if (rest) Object.assign(form, appearance(frame.get(id)!));
            form.positions = project(geometry(frame));
          });
        }
      }
      if (!unusedHidden) for (const { parameter, keys, constraints } of axes.filter(axis => axis.parameter.kind === 'blend_shape')) {
        const morph: Morph = { parameter: parameter.id, keys, baseIndex: keys.indexOf(parameter.default_value), positions: [], constraints };
        mesh.morphs.push(morph);
        keys.forEach((value, index) => enqueue([[parameter.runtime_id, value]], frame => {
          if (rest && opacityByMesh.get(id)?.has(parameter.runtime_id)) {
            const delta = appearance(frame.get(id)!).opacity - mesh.opacity;
            if (delta) (morph.opacityDeltas ??= keys.map(() => 0))[index] = delta;
          }
          morph.positions[index] = project(geometry(frame)).map(([x, y], vertex) =>
            [x - mesh.vertices[vertex][0], y - mesh.vertices[vertex][1]]);
        }));
      }
    }
    for (const { pose, callbacks } of jobs.values()) {
      const frame = new Map(evaluate(pose).drawables.map(drawable => [drawable.id, drawable]));
      for (const callback of callbacks) callback(frame);
    }
    for (const finish of finishCorrections) finish();
    for (const { mesh } of targets.values()) {
      mesh.morphs = mesh.morphs.filter(morph => morph.opacityDeltas || morph.positions.some(points => points.some(([x, y]) => x !== 0 || y !== 0)));
    }
  }
  return { parameters, parameterGroups: parameterGroups(snapshot), deformers, layers, maskSources, animatedVisibility, bake, physics: rigPhysics(snapshot.physics, parameters) };
}
