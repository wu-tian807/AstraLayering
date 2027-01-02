import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createRigEvaluator, localAppearance, localPlan, topologicalOrder, type ParameterCurve } from '../shared/deformer/evaluate.js';
import { rigGeometry } from '../shared/deformer/mutate.js';
import type { Bbox, Color, EvaluatedDrawable, ObjectSnapshot, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { buildParameterCatalog, FACE_PARAM_GROUPS, PARAMETER_GROUPS } from '../shared/deformer/parameter-catalog.js';
import { groupMaskGeometry } from '../shared/deformer/uv-grid.js';
import type { Mesh } from './ir-builder.ts';
import type { Bounds, Triangle } from './mesh-trim.ts';
import { rigPhysics, type Morph, type MorphChannels, type Parameter } from './physics-bake.ts';
import type { Deformer, Mode } from './poses.ts';
import { legacyExport } from './legacy-v1.ts';
import { checkTableSize, samples, type Frame, type SampleAxis } from './rig-sampling.ts';
import { completeAxisKeys } from '../shared/deformer/parameter-grid.ts';
import type { Diagnostic } from './sources.ts';

export type BakeTarget = { mesh: Mesh; bounds: Bounds; paintBounds: Bounds; hidden: boolean; groupMask: boolean; anchor?: string };
type Pose = Record<string, number>;
type Appearance = Pick<EvaluatedDrawable, 'opacity' | 'multiplyColor' | 'screenColor'>;

function recordAppearance(morph: MorphChannels, index: number, key: Appearance, rest: Appearance) {
  const opacity = key.opacity - rest.opacity;
  if (opacity) (morph.opacityDeltas ??= morph.keys.map(() => 0))[index] = opacity;
  for (const [color, field] of [['multiplyColor', 'multiplyDeltas'], ['screenColor', 'screenDeltas']] as const) {
    const delta = key[color].map((v, i) => v - rest[color][i]) as Color;
    if (delta.some(v => v !== 0)) (morph[field] ??= morph.keys.map((): Color => [0, 0, 0]))[index] = delta;
  }
}

function bbox([x, y, w, h]: Bounds): Bbox {
  return [x, y, x + w, y + h];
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

// Cubism applies native limits at runtime. Sample unweighted deltas, even
// when a controller has zero weight at its default.
function objectExport(snapshot: ObjectSnapshot) {
  const doc = snapshot.parameters;
  const objects = Object.fromEntries(Object.entries(doc.objects).map(([id, object]) => {
    if (!object.blendShapes) return [id, object];
    const shapes = Object.entries(object.blendShapes).map(([driver, { source, deltas }]) => [driver, { source, deltas }]);
    return [id, { ...object, blendShapes: Object.fromEntries(shapes) }];
  }));
  const samplingParameters = { ...doc, objects };
  function deltaParameters(id: string) {
    const blendShapes = objects[id]?.blendShapes;
    return { ...doc, objects: blendShapes ? { [id]: { blendShapes } } : {} };
  }
  const blendIds = new Set(doc.parameters.filter(p => p.kind === 'blend_shape').map(p => p.id));
  return { snapshot, plan: localPlan(doc, snapshot.forms), samplingParameters, blendIds, deltaParameters,
    curveAxes: undefined, extraAppearanceAxes: undefined, splitMesh: undefined, opacityByMesh: undefined,
    native: {
      enabled: () => true,
      warpGrid: (def: { divisions?: Vec2 }) => def.divisions,
      canParent: () => true,
      parameters: () => samplingParameters,
    },
  };
}

function exportModel(source: StepSnapshot, diagnostics: Diagnostic[], mode: Mode) {
  const { parameters } = source;
  if (parameters.version === 2) return objectExport({ ...source, parameters });
  if (parameters.version === 1) return legacyExport({ ...source, parameters }, mode, diagnostics);
  throw Error('Unsupported parameters.json version');
}

export function prepareRigPoses(source: StepSnapshot, diagnostics: Diagnostic[], mode: Mode) {
  const deformers: Deformer[] = [];
  const { snapshot, plan, samplingParameters, blendIds, deltaParameters, native, curveAxes,
    extraAppearanceAxes, splitMesh, opacityByMesh } = exportModel(source, diagnostics, mode);
  const curveParams = (track: ParameterCurve) => curveAxes?.(track) ?? track.axes;
  const doc = snapshot.parameters;
  const definitions = new Map(snapshot.deformers.deformers.map(node => [node.id, node]));
  const tracksByNode = new Map<string, Set<ParameterCurve>>();
  const geometryTracks = new Map<string, Set<ParameterCurve>>();
  const visibilityNodes = new Set<string>();
  const appearanceAxes = new Map<string, Set<string>>();
  for (const [id, tracks] of plan.tracks) {
    const local = new Set<ParameterCurve>(), geometry = new Set<ParameterCurve>();
    const paint = new Set<string>(extraAppearanceAxes?.get(id));
    for (const { curve, channels } of tracks) {
      const control = plan.curves[curve];
      local.add(control);
      if (channels.has('geometry') || channels.has('glueIntensity')) geometry.add(control);
      if (channels.has('visible')) visibilityNodes.add(id);
      if (channels.has('visible') || channels.has('color') || channels.has('drawOrder') || channels.has('opacity')) {
        for (const a of curveParams(control)) paint.add(a.parameterId);
      }
    }
    tracksByNode.set(id, local);
    if (geometry.size) geometryTracks.set(id, geometry);
    if (paint.size) appearanceAxes.set(id, paint);
  }
  const parameters = doc.parameters.map((spec): Parameter => ({
    id: randomUUID(), runtime_id: spec.id, name: spec.name ?? spec.id,
    minimum: spec.min, maximum: spec.max, default_value: spec.default, repeat: spec.repeat,
    kind: blendIds.has(spec.id) ? 'blend_shape' : undefined,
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
    message: '当前变形器树不支持 Warp 拟合，请使用 hybrid 或 bake 导出。' });
  if (Object.values(snapshot.deformers.layerOverrides ?? {}).some(override => override.textureRepeat)) {
    diagnostics.push({ severity: 'loss', code: 'RIG_V3_TEXTURE_REPEAT', message: '贴图图集使用 Clamp，省略 v3 贴图重复设置。' });
  }

  const parents = (id: string) => definitions.get(id)?.parent ?? snapshot.deformers.parents?.[id];
  const roots = new Map<string, { id: string; warpAxes?: boolean; point: (x: number, y: number) => Vec2 }>();
  function nativeParent(id: string, active: typeof roots) {
    for (let p = parents(id); p; p = parents(p)) if (active.has(p)) return active.get(p);
  }
  function relevantTracks(id: string, appearance?: Set<string>, paramDepth?: Map<string, number>, active = roots,
    geometryOnly = false) {
    const index = geometryOnly ? geometryTracks : tracksByNode;
    const visited = new Set<string>();
    const tracks = new Set<ParameterCurve>();
    const pending: [string, number][] = [[id, 0]];
    while (pending.length) {
      const [node, depth] = pending.pop()!;
      if (visited.has(node)) continue;
      visited.add(node);
      if (appearance && !geometryOnly) for (const axis of appearanceAxes.get(node) ?? []) appearance.add(axis);
      for (const binding of index.get(node) ?? []) {
        tracks.add(binding);
        if (paramDepth) {
          for (const { parameterId } of curveParams(binding)) {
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
    const byId = Map.groupBy(tracks.flatMap(track => curveAxes?.(track) ?? track.axes.map(axis => ({
      keys: axis.keys,
      parameterId: axis.parameterId, outOfRange: axis.outOfRange, constraints: track.constraints ?? [],
    }))), axis => axis.parameterId);
    return [...byId].map(([runtimeId, axes]): SampleAxis => {
      const parameter = byParameter.get(runtimeId)!;
      const keys = new Set(axes.flatMap(axis => axis.keys));
      const result: SampleAxis = { parameter, keys: completeAxisKeys(keys, parameter.minimum,
        parameter.default_value, parameter.maximum, axes.some(axis => axis.outOfRange === 'disable')) };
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
    if (mode !== 'hybrid') return;
    const children = new Map<string, number>();
    for (const [id, target] of targets) {
      if (glueByMesh.has(target.anchor ?? id)) continue;
      for (let p = parents(target.anchor ?? id); p; p = parents(p)) {
        children.set(p, (children.get(p) ?? 0) + 1);
      }
    }
    // Definitions can be authored child first. Stop at the first ancestor
    // that must stay baked. Never skip a moving node or apply a parent twice.
    for (const def of topologicalOrder(snapshot.deformers.deformers)) {
      if (!children.has(def.id) || visibilityNodes.has(def.id)) continue;
      let ancestor = def.parent;
      while (ancestor && !roots.has(ancestor) && !tracksByNode.has(ancestor) && native.canParent(ancestor)) {
        ancestor = definitions.get(ancestor)!.parent;
      }
      const parent = ancestor ? roots.get(ancestor) : undefined;
      if (ancestor && (!parent || !native.canParent(ancestor))) continue;
      const tracks = [...tracksByNode.get(def.id) ?? []];
      // Even an unkeyed rotation under a Warp transfers only its pivot and
      // orientation, not the curvature of its parent, to the subtree.
      const staticJoint = def.kind === 'rotation' && parent?.warpAxes;
      if ((!tracks.length && !staticJoint) || tracks.some(track => track.axes.some(axis => axis.interpolation === 'step'))) continue;
      const authored = (plan.tracks.get(def.id) ?? []).flatMap(t => t.poses).filter(f => f !== undefined);
      if (authored.some(f => f.rotation?.reflectX || f.rotation?.reflectY)) continue;
      const axes = axesFor(def.id);
      const ordinary = axes.filter(a => a.parameter.kind !== 'blend_shape');
      const additive = axes.filter(a => a.parameter.kind === 'blend_shape');
      const localParameters = native.parameters({ tracks, axes, kind: def.kind, parent: !!parent,
        children: children.get(def.id)!, hasPaint: appearanceAxes.has(def.id) });
      if (!localParameters) continue;

      const local: StepSnapshot = { ...snapshot, physics: undefined, parameters: localParameters,
        deformers: { ...snapshot.deformers, deformers: [{ ...def, parent: null }] } };
      // Isolate full-strength deltas before clipping the combined appearance.
      const delta = deltaParameters && additive.length ? { ...local, parameters: deltaParameters(def.id) } : local;
      const space = (values: Pose, source = local) => rigGeometry(source, values).deformerSpace(def.id);
      const paint = appearanceAxes.has(def.id) ? localAppearance(local, def.id) : undefined;
      const paintDelta = paint && localAppearance(delta, def.id);
      const id = randomUUID();
      const common = { id, name: def.name?.trim() || def.id, parentId: parent?.id ?? '', partId: '',
        axes: ordinary.map(({ parameter, keys }, index) => ({ parameter: parameter.id, keys, native: keys, index })) };
      function sample<T>(read: (s: ReturnType<typeof space>) => T, subtract: (a: T, b: T) => T) {
        const rest = read(space({}, delta));
        const forms = Array.from(samples(ordinary), keys => {
          const pose = Object.fromEntries(ordinary.map((a, i) => [a.parameter.runtime_id, keys[i]]));
          return { keys, value: read(space(pose)), appearance: paint?.(pose) };
        });
        const neutral = paintDelta?.({});
        const morphs = additive.map(({ parameter, keys, constraints }) => {
          const channels: MorphChannels = { parameter: parameter.id, keys, baseIndex: keys.indexOf(parameter.default_value), constraints };
          const deltas = keys.map((v, i) => {
            const pose = { [parameter.runtime_id]: v };
            if (paintDelta && neutral) recordAppearance(channels, i, paintDelta(pose), neutral);
            return subtract(read(space(pose, delta)), rest);
          });
          return { ...channels, deltas };
        });
        return { forms, morphs };
      }
      if (def.kind === 'rotation') {
        checkTableSize(def.id, ordinary, 1);
        const { forms, morphs } = sample(s => {
          const [x, y] = s.point(def.pivot);
          const origin: Vec2 = parent?.point(x, y) ?? [x - snapshot.canvas[0] / 2, snapshot.canvas[1] / 2 - y];
          return { origin, angle: -s.angle(def.pivot), scale: s.scale };
        }, (a, b) => ({
          origin: [a.origin[0] - b.origin[0], a.origin[1] - b.origin[1]] as Vec2,
          angle: a.angle - b.angle, scale: a.scale - b.scale,
        }));
        if (forms.some(f => Math.abs(f.value.angle) >= 180)) continue;
        // Warp UVs run down the canvas, while Cubism rotation space runs up.
        // Core already orients the joint from the Warp tangent. Express the
        // rest offsets in that frame, preserving it through further rotations.
        const sign = parent?.warpAxes ? -1 : 1;
        roots.set(def.id, { id, warpAxes: parent?.warpAxes,
          point: (x, y) => [sign * (x - def.pivot[0]), sign * (def.pivot[1] - y)] });
        deformers.push({ ...common, runtimeId: 'Rotation_' + id.replaceAll('-', ''), kind: 'rotation',
          forms: forms.map(({ keys, value, appearance }) => ({ keys, ...value, ...appearance })), morphs });
      } else {
        // A blended lattice offset belongs on the parent controls, not in
        // the child's (possibly rotated) UV frame. Preserve all knot lines.
        if (def.quad === false) continue;
        const divisions = native.warpGrid(def, authored);
        if (!divisions) continue;
        const [columns, rows] = divisions;
        checkTableSize(def.id, ordinary, (columns + 1) * (rows + 1));
        const [x0, y0, x1, y1] = def.bbox;
        const { forms, morphs } = sample(s =>
          Array.from({ length: (columns + 1) * (rows + 1) }, (_, i): Vec2 => {
            const x = x0 + (x1 - x0) * (i % (columns + 1)) / columns;
            const y = y0 + (y1 - y0) * Math.floor(i / (columns + 1)) / rows;
            const [u, v] = s.point([x, y]);
            return parent?.point(u, v) ?? [u - snapshot.canvas[0] / 2, snapshot.canvas[1] / 2 - v];
          }), (a, b) => a.map(([x, y], i): Vec2 => [x - b[i][0], y - b[i][1]]));
        roots.set(def.id, { id, warpAxes: true, point: (x, y) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)] });
        deformers.push({ ...common, runtimeId: 'Warp_' + id.replaceAll('-', ''), kind: 'warp', columns, rows,
          quad: true, forms: forms.map(({ keys, value, appearance }) => ({ keys, positions: value, ...appearance })), morphs });
      }
    }
  }

  function bake(targets: Map<string, BakeTarget>, materialized: boolean) {
    if (!targets.size) return;
    // Preflight and writing must agree on where native v2 limits live. Flattening
    // a parent and child here would spuriously merge their distinct curves.
    if (native.enabled(materialized)) extractNativeDeformers(targets);
    // A joint under a curved warp inherits its pivot and local angle, not
    // curvature over the whole limb. Bake those branches up to the nearest
    // native rotation, leaving other children attached to the shared warp.
    const regular = new Map<string, BakeTarget>(), jointBranches = new Map<string, BakeTarget>();
    const seams = new Map<string, BakeTarget>();
    for (const [id, target] of targets) {
      // Glue is solved on both endpoints in canvas space. Only its endpoints
      // and their masks need this path, not every mesh in a v2 project.
      if (roots.size && glueByMesh.has(target.anchor ?? id)) {
        seams.set(id, target);
        continue;
      }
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
    if (seams.size) bakeBatch(seams, materialized, new Map());
  }

  function bakeBatch(targets: Map<string, BakeTarget>, materialized: boolean, active: typeof roots) {
    if (!targets.size) return;
    if (deltaParameters && materialized) {
      const baked = new Set<string>();
      for (const [id, target] of targets) {
        for (let p = parents(target.anchor ?? id); p && !active.has(p); p = parents(p)) {
          if (tracksByNode.has(p)) baked.add(p);
        }
      }
      if (baked.size) diagnostics.push({ severity: 'warning', code: 'RIG_V2_BAKED_DEFORMERS',
        message: '部分画层的父级运动已采样到网格关键形，键间插值可能与制作预览不同。涉及变形器 ' + [...baked].join('、') });
    }
    const [width, height] = snapshot.canvas;
    const catalog = snapshot.layers.map(layer => {
      const bounds = targets.get(layer.uuid)?.paintBounds;
      // The KRA groups carry their own opacity in the Offscreen stack.
      return { ...layer, effectiveOpacity: layer.opacity, bbox: bounds ? bbox(bounds) : layer.bbox, maskBounds: undefined };
    });
    const tree = snapshot.deformers;
    const paintLayers = new Map(catalog.map(layer => [layer.uuid, layer]));
    const localTree = active.size ? { ...tree,
      deformers: tree.deformers.map(d => d.parent && active.has(d.parent) ? { ...d, parent: null } : d),
      parents: Object.fromEntries(Object.entries(tree.parents ?? {}).filter(([, p]) => !p || !active.has(p))),
    } : tree;
    const evaluator = createRigEvaluator({ ...snapshot, deformers: localTree, layers: catalog,
      parameters: samplingParameters });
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
        ? (anchor && anchorBox ? frame.get(anchor)?.groupMasks?.get(id) : undefined)
          ?? groupMaskGeometry(maskBox, anchorBox, anchor && anchorBox ? frame.get(anchor) : undefined)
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
      const meshParams = new Set<string>(), paramDepth = splitMesh ? new Map<string, number>() : undefined;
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
      const unusedHidden = hidden && !groupMask && !maskSources.has(id);
      let project = materialized ? positions : () => mesh.vertices;
      if (splitMesh && paramDepth && materialized && !unusedHidden && primary.length > 1) {
        const split = splitMesh({ mesh, paintBounds, groupMask, tracks, primary, meshParams, paramDepth,
          neutral, geometry, project, enqueue, finishCorrections, deformers, partialTree: active !== roots,
          localCurves: geometryTracks.get(trackOwner),
          geometryCurves: () => relevantTracks(trackOwner, undefined, undefined, active, true) });
        if (split) ({ primary, project } = split);
      }
      mesh.axes = unusedHidden ? [] : primary.map(axis => ({ parameter: axis.parameter.id, keys: axis.keys }));
      if (!unusedHidden && primary.length) {
        checkTableSize(mesh.name, primary, mesh.vertices.length);
        mesh.forms = Array.from(samples(primary), keys => ({ keys, positions: [] }));
        for (const form of mesh.forms) {
          enqueue(primary.map((axis, index) => [axis.parameter.runtime_id, form.keys[index]]), frame => {
            if (rest) Object.assign(form, appearance(frame.get(id)!));
            form.positions = project(geometry(frame));
          });
        }
      }
      // Isolate local additive paint before clamping. Baked parent appearance
      // must still be evaluated together in the flattened branch.
      const localPaint = rest && !hidden && !groupMask && meshParams.size &&
        axes.some(a => a.parameter.kind === 'blend_shape' && meshParams.has(a.parameter.runtime_id)) &&
        tracks.every(t => tracksByNode.get(id)?.has(t));
      const paintDelta = localPaint && deltaParameters ? localAppearance({ forms: snapshot.forms, parameters: deltaParameters(id) },
        id, paintLayers.get(id)) : undefined;
      const neutralPaint = paintDelta?.({});
      if (!unusedHidden) for (const { parameter, keys, constraints } of axes.filter(axis => axis.parameter.kind === 'blend_shape')) {
        const morph: Morph = { parameter: parameter.id, keys, baseIndex: keys.indexOf(parameter.default_value), positions: [], constraints };
        mesh.morphs.push(morph);
        keys.forEach((value, index) => enqueue([[parameter.runtime_id, value]], frame => {
          if (rest && deltaParameters && meshParams.has(parameter.runtime_id)) {
            const key = appearance(frame.get(id)!);
            if (paintDelta && neutralPaint) {
              recordAppearance(morph, index, paintDelta({ [parameter.runtime_id]: value }), neutralPaint);
            } else recordAppearance(morph, index, key, appearance(rest));
            const order = key.drawOrder - mesh.drawOrder;
            if (order) (morph.drawOrderDeltas ??= keys.map(() => 0))[index] = order;
          } else if (rest && opacityByMesh?.get(id)?.has(parameter.runtime_id)) {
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
      mesh.morphs = mesh.morphs.filter(morph => morph.opacityDeltas || morph.drawOrderDeltas ||
        morph.multiplyDeltas || morph.screenDeltas || morph.positions.some(points => points.some(([x, y]) => x !== 0 || y !== 0)));
    }
  }
  return { parameters, parameterGroups: parameterGroups(snapshot), deformers, layers, maskSources, animatedVisibility, bake, physics: rigPhysics(snapshot.physics, parameters) };
}
