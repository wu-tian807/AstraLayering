import { randomUUID } from 'node:crypto';
import { constants } from 'node:buffer';
import { createRigEvaluator } from '../shared/deformer/evaluate.js';
import { resolveGroup } from '../shared/deformer/mutate.js';
import type { Bbox, EvaluatedDrawable, ParameterBinding, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { groupMaskGeometry } from '../shared/deformer/uv-grid.js';
import type { Mesh } from './ir-builder.ts';
import type { Bounds, Triangle } from './mesh-trim.ts';
import { rigPhysics, type Parameter } from './physics-bake.ts';
import type { Deformer, Mode } from './poses.ts';
import type { Diagnostic } from './sources.ts';

export type BakeTarget = { mesh: Mesh; bounds: Bounds; paintBounds: Bounds; hidden: boolean; groupMask: boolean; anchor?: string };
type SampleAxis = { parameter: Parameter; keys: number[] };
type Pose = Record<string, number>;
type Frame = Map<string, EvaluatedDrawable>;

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

export function prepareRigPoses(snapshot: StepSnapshot, diagnostics: Diagnostic[], mode: Mode) {
  const deformers: Deformer[] = [];
  const outputs = new Set(snapshot.physics?.groups.flatMap(group => group.outputs.map(output => output.param)));
  const specs = snapshot.parameters.parameters;
  const bindings = snapshot.parameters.bindings;
  const primaryIds = new Set(bindings.filter(track => track.mode === 'primary')
    .flatMap(track => track.axes.map(axis => axis.parameterId)));
  const blendIds = new Set(bindings.filter(track => track.mode === 'blend')
    .flatMap(track => track.axes.map(axis => axis.parameterId)));
  // 多轴 blend（如嘴部开合 × 形状）需要保留二维组合，不能降维成单轴 BlendShape。
  const multiAxisBlendIds = new Set(bindings.filter(track => track.mode === 'blend' && track.axes.length > 1)
    .flatMap(track => track.axes.map(axis => axis.parameterId)));
  const parameters = specs.map((spec): Parameter => ({
    id: randomUUID(), runtime_id: spec.id, name: spec.name ?? spec.id,
    minimum: spec.min, maximum: spec.max, default_value: spec.default, repeat: spec.repeat,
    // Cubism BlendShapes use a neutral key at zero. An ordinary key grid can
    // retain the source parameter's nonzero default and its geometry.
    kind: spec.default === 0 && blendIds.has(spec.id) && !primaryIds.has(spec.id) && !multiAxisBlendIds.has(spec.id)
      ? 'blend_shape' : undefined,
  }));
  const byParameter = new Map(parameters.map(parameter => [parameter.runtime_id, parameter]));
  const layers = new Map(snapshot.layers.map(layer => [layer.uuid, layer]));
  const definitions = new Map(snapshot.deformers.deformers.map(node => [node.id, node]));
  const glueByMesh = new Map<string, typeof glues>();
  const glues = snapshot.deformers.glues ?? [];
  for (const glue of glues) {
    for (const id of [glue.meshA, glue.meshB]) {
      if (!glueByMesh.has(id)) glueByMesh.set(id, []);
      glueByMesh.get(id)!.push(glue);
    }
  }
  const tracksByNode = new Map<string, Set<ParameterBinding>>();
  const visibilityNodes = new Set<string>();
  const appearanceAxes = new Map<string, Set<string>>();
  let blendAppearance = false;
  for (const binding of bindings) {
    const group = resolveGroup(snapshot.forms, binding.source);
    for (const name of new Set(Object.values(binding.keyforms))) {
      for (const [id, form] of Object.entries(group.poses[name] ?? {})) {
        if (!tracksByNode.has(id)) tracksByNode.set(id, new Set());
        tracksByNode.get(id)!.add(binding);
        if (form.visible !== undefined) visibilityNodes.add(id);
        if (form.visible !== undefined || form.opacity !== undefined || form.drawOrder !== undefined
          || form.multiplyColor || form.screenColor) {
          if (!appearanceAxes.has(id)) appearanceAxes.set(id, new Set());
          for (const { parameterId } of binding.axes) {
            appearanceAxes.get(id)!.add(parameterId);
            if (byParameter.get(parameterId)?.kind === 'blend_shape') blendAppearance = true;
          }
        }
      }
    }
  }
  const maskSources = new Set(Object.values(snapshot.deformers.layerOverrides ?? {}).flatMap(override => override.clip?.by ?? []));
  const animatedVisibility = new Set(snapshot.layers.filter(layer => visibilityNodes.has(layer.uuid)).map(layer => layer.uuid));
  if (bindings.length || glues.length) diagnostics.push({ severity: 'loss', code: 'RIG_V3_ARTMESH_BAKED',
    message: 'v3 变形树采样为 ArtMesh 关键形。关键形之间的插值与物理叠加可能有偏差。' });
  if (mode === 'fit') diagnostics.push({ severity: 'loss', code: 'RIG_V3_FIT_UNSUPPORTED',
    message: 'v3 快照使用 ArtMesh 烘焙，Warp 拟合仅适用于旧版九轴模型。' });
  if (bindings.some(track => track.mode === 'blend' && track.constraints?.length)) {
    diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_CONSTRAINT',
      message: 'BlendShape 约束按各参数分别采样，约束响应会有偏差。' });
  }
  if (blendAppearance) diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_APPEARANCE',
    message: 'BlendShape 导出只保留顶点位移，颜色、可见性、不透明度和顺序保留在普通参数关键形。' });
  if (Object.values(snapshot.deformers.layerOverrides ?? {}).some(override => override.textureRepeat)) {
    diagnostics.push({ severity: 'loss', code: 'RIG_V3_TEXTURE_REPEAT', message: '贴图图集使用 Clamp，省略 v3 贴图重复设置。' });
  }

  function relevantTracks(id: string, appearance?: Set<string>) {
    const visited = new Set<string>();
    const tracks = new Set<ParameterBinding>();
    const pending = [id];
    while (pending.length) {
      const node = pending.pop()!;
      if (visited.has(node)) continue;
      visited.add(node);
      if (appearance) for (const axis of appearanceAxes.get(node) ?? []) appearance.add(axis);
      for (const binding of tracksByNode.get(node) ?? []) tracks.add(binding);
      const parent = definitions.get(node)?.parent ?? snapshot.deformers.parents?.[node];
      if (parent) pending.push(parent);
      for (const glue of glueByMesh.get(node) ?? []) pending.push(glue.id, glue.meshA, glue.meshB);
    }
    return [...tracks];
  }

  function axesFor(id: string) {
    const tracks = relevantTracks(id);
    const explicit = Map.groupBy(tracks.filter(track => track.mode === 'primary').flatMap(track => track.axes), axis => axis.parameterId);
    const byId = Map.groupBy(tracks.flatMap(track => track.axes), axis => axis.parameterId);
    return [...byId].map(([runtimeId, axes]): SampleAxis => {
      const parameter = byParameter.get(runtimeId)!;
      // Keep the primary grid for parameters shared by primary and corrective
      // tracks. Taking their Cartesian union multiplies densely authored grids.
      const source = explicit.get(runtimeId) ?? axes;
      const keys = new Set(source.flatMap(axis => axis.keys));
      keys.add(parameter.default_value);
      // Core hides an ArtMesh outside its key table, even when the source
      // binding clamps. Sample both endpoints through the source evaluator.
      if (keys.size > 1 || axes.some(axis => axis.outOfRange === 'disable')) {
        keys.add(parameter.minimum);
        keys.add(parameter.maximum);
      }
      return { parameter, keys: [...keys].sort((a, b) => a - b) };
    }).filter(axis => axis.keys.length > 1);
  }

  function bake(targets: Map<string, BakeTarget>, materialized: boolean) {
    if (!targets.size) return;
    const [width, height] = snapshot.canvas;
    const catalog = snapshot.layers.map(layer => {
      const bounds = targets.get(layer.uuid)?.paintBounds;
      // The KRA groups carry their own opacity in the Offscreen stack.
      return { ...layer, effectiveOpacity: layer.opacity, bbox: bounds ? bbox(bounds) : layer.bbox };
    });
    const evaluator = createRigEvaluator({ ...snapshot, layers: catalog });
    const evaluate = (pose?: Pose) => evaluator.evaluate(pose, { applyPhysics: false, includeHiddenGeometry: true });
    const base = new Map(evaluate().drawables.map(drawable => [drawable.id, drawable]));
    const positions = (drawable: Pick<EvaluatedDrawable, 'positions'>) => Array.from({ length: drawable.positions.length / 2 }, (_, index): Vec2 =>
      [drawable.positions[index * 2] - width / 2, height / 2 - drawable.positions[index * 2 + 1]]);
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
      const axes = axesFor(groupMask && anchorBox ? anchor! : id);
      if (groupMask && anchor && !anchorBox && relevantTracks(anchor).length) {
        diagnostics.push({ severity: 'loss', code: 'RIG_V3_STATIC_GROUP_MASK', objectId: id,
          message: `${mesh.name} 的跟随图层没有可用贴图，组蒙版将固定在原位。` });
      }
      let primary = axes.filter(axis => axis.parameter.kind !== 'blend_shape');
      // The KRA metadata is sufficient for the policy check. Actual texture
      // bounds and vertex keyforms are evaluated only for an accepted export.
      if (!materialized) continue;
      const neutral = geometry(base);
      mesh.vertices = positions(neutral);
      mesh.uvs = Array.from({ length: neutral.uvs.length / 2 }, (_, index) =>
        [(px - x + pw * neutral.uvs[index * 2]) / w, 1 - (py - y + ph * neutral.uvs[index * 2 + 1]) / h]);
      mesh.triangles = Array.from({ length: neutral.indices.length / 3 }, (_, index): Triangle =>
        [neutral.indices[index * 3], neutral.indices[index * 3 + 1], neutral.indices[index * 3 + 2]]);
      // Keep each connected physics grid intact. Independent grids compose through
      // parent warps instead of multiplying their key counts into the head grid.
      let project = positions;
      const driven = primary.filter(a => outputs.has(a.parameter.runtime_id));
      if (driven.length > 1 && !groupMask &&
          primary.every(a => a.parameter.default_value === 0) && driven.some(a => multiAxisBlendIds.has(a.parameter.runtime_id))) {
        const groups = driven.map(a => [a]);
        const appearance = new Set<string>();
        for (const track of relevantTracks(id, appearance)) {
          const ids = new Set(track.axes.map(a => a.parameterId));
          const touched = groups.filter(group => group.some(a => ids.has(a.parameter.runtime_id)));
          if (!touched.length) continue;
          if (track.axes.some(a => !outputs.has(a.parameterId))) {
            groups.length = 0;
            break;
          }
          for (const other of touched.slice(1)) {
            touched[0].push(...other);
            groups.splice(groups.indexOf(other), 1);
          }
        }
        const columns = neutral.uvs.indexOf(1) / 2;
        const rows = mesh.vertices.length / (columns + 1) - 1;
        // Warp child coordinates are normalized in the parent's regular rest grid.
        const regular = columns > 0 && rows > 0 && Number.isInteger(rows) && mesh.vertices.every(([x, y], i) =>
          Math.abs(x + width / 2 - px - pw * (i % (columns + 1)) / columns) < 0.001 &&
          Math.abs(height / 2 - y - py - ph * Math.floor(i / (columns + 1)) / rows) < 0.001);
        if (groups.length && regular) {
          const outer = primary.filter(a => !driven.includes(a));
          // Warp forms store geometry only. Keep every grid that changes
          // opacity, order or color on the ArtMesh, regardless of axis order.
          const grids = [outer, ...groups].filter(grid => grid.length);
          const onMesh = grids.filter(grid => grid.some(a => appearance.has(a.parameter.runtime_id)));
          if (!onMesh.length) onMesh.push(grids.at(-1)!);
          primary = onMesh.flat();
          for (const grid of grids) {
            if (onMesh.includes(grid)) continue;
            const warpId = randomUUID(), toParent = project;
            const forms = Array.from(samples(grid), keys => ({ keys, positions: [] as Vec2[] }));
            for (const form of forms) {
              enqueue(grid.map((a, i) => [a.parameter.runtime_id, form.keys[i]]), frame => {
                form.positions = toParent(geometry(frame));
              });
            }
            deformers.push({ id: warpId, runtimeId: 'Warp_' + warpId.replaceAll('-', ''), name: mesh.name + ' ' + grid[0].parameter.runtime_id,
              kind: 'warp', columns, rows, partId: mesh.partId, parentId: mesh.parentId, forms,
              axes: grid.map(({ parameter, keys }, index) => ({ parameter: parameter.id, keys, native: keys, index })) });
            mesh.parentId = warpId;
            project = drawable => Array.from({ length: drawable.positions.length / 2 }, (_, i): Vec2 =>
              [(drawable.positions[2 * i] - px) / pw, (drawable.positions[2 * i + 1] - py) / ph]);
          }
          mesh.vertices = project(neutral);
        }
      }
      mesh.axes = primary.map(axis => ({ parameter: axis.parameter.id, keys: axis.keys }));
      if (primary.length) {
        // Even the shortest JSON coordinate pair "[0,0]" needs five characters.
        const minChars = primary.reduce((n, axis) => n * axis.keys.length, mesh.vertices.length * 5);
        if (minChars > constants.MAX_STRING_LENGTH) throw Error(`${mesh.name} 的关键形超过 Node.js 单个 JSON 字符串容量`);
        mesh.forms = Array.from(samples(primary), keys => ({ keys, positions: [] }));
        for (const form of mesh.forms) {
          enqueue(primary.map((axis, index) => [axis.parameter.runtime_id, form.keys[index]]), frame => {
            if (rest) Object.assign(form, appearance(frame.get(id)!));
            form.positions = project(geometry(frame));
          });
        }
      }
      for (const { parameter, keys } of axes.filter(axis => axis.parameter.kind === 'blend_shape')) {
        const morph = { parameter: parameter.id, keys, baseIndex: keys.indexOf(parameter.default_value), positions: [] as Vec2[][] };
        mesh.morphs.push(morph);
        keys.forEach((value, index) => enqueue([[parameter.runtime_id, value]], frame => {
          morph.positions[index] = project(geometry(frame)).map(([x, y], vertex) =>
            [x - mesh.vertices[vertex][0], y - mesh.vertices[vertex][1]]);
        }));
      }
    }
    for (const { pose, callbacks } of jobs.values()) {
      const frame = new Map(evaluate(pose).drawables.map(drawable => [drawable.id, drawable]));
      for (const callback of callbacks) callback(frame);
    }
    for (const { mesh } of targets.values()) {
      mesh.morphs = mesh.morphs.filter(morph => morph.positions.some(points => points.some(([x, y]) => x !== 0 || y !== 0)));
    }
  }
  return { parameters, deformers, layers, maskSources, animatedVisibility, bake, physics: rigPhysics(snapshot.physics, parameters) };
}
