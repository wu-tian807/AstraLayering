import { evaluateRig } from '../../deformer/evaluate.js';
import * as mutate from '../../deformer/mutate.js';
import type { Bbox, GlueDef, LayerOverrideDef, StepSnapshot, Vec2, WarpDeformerDef } from '../../deformer/types.js';
import { editRig, operations, rigTool, type RigToolContext } from '../rig-context.ts';
import { deformerSummary } from '../inspect_rig/index.ts';

type Options = { preserveWorld?: boolean; params?: Record<string, number> };
type CreateFields = Options & { targets?: string[]; id: string; parent?: string | null; name?: string };
type Operation =
  | (CreateFields & { op: 'create_warp'; bbox?: Bbox; quad?: boolean })
  | (CreateFields & { op: 'create_rotation'; pivot: Vec2; baseAngle?: number })
  | (Options & { op: 'reparent'; targetId: string; parent: string | null })
  | { op: 'remove_deformer'; id: string; cascade?: boolean }
  | { op: 'set_layer_override'; targetId: string; override: LayerOverrideDef | null }
  | { op: 'insert_keyform'; bindingId: string; axisIndex: number; value: number }
  | { op: 'set_glue'; glue: GlueDef }
  | { op: 'remove_glue'; id: string; cascade?: boolean }
  | { op: 'set_axis'; axis: number }
  | { op: 'set_mirror_pair'; first: string; second: string };

function automaticBounds(snapshot: StepSnapshot, targets: string[], parent: string | null, params?: Options['params']): Bbox {
  const selected = new Set(targets), byId = new Map(snapshot.deformers.deformers.map(d => [d.id, d]));
  const geometry = mutate.rigGeometry(snapshot, params);
  const points: Vec2[] = [];
  for (const id of targets) {
    const def = byId.get(id);
    const bbox = def?.kind === 'warp' ? def.bbox : snapshot.layers.find(layer => layer.uuid === id)?.bbox;
    if (bbox) {
      const [left, top, right, bottom] = bbox;
      for (const corner of [[left, top], [left, bottom], [right, top], [right, bottom]] as Vec2[]) {
        points.push(geometry.point(id, corner));
      }
    }
  }
  // Include the actual tessellated extents when child warps bend past rest corners.
  const { drawables } = evaluateRig(snapshot, params, { includeHiddenGeometry: true });
  for (const { id, positions } of drawables) {
    let target: string | null | undefined = id;
    while (target && !selected.has(target)) target = byId.has(target) ? byId.get(target)!.parent : Object.hasOwn(snapshot.deformers.parents ?? {}, target)
      ? snapshot.deformers.parents![target] : null;
    if (!target) continue;
    for (let i = 0; i < positions.length; i += 2) points.push([positions[i], positions[i + 1]]);
  }
  if (!points.length) throw Error('Provide bbox or targets with drawable bounds');
  const space = geometry.deformerSpace(parent);
  const bbox: Bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const point of points) {
    const [x, y] = space.inverse(point);
    bbox[0] = Math.min(bbox[0], x - 8);
    bbox[1] = Math.min(bbox[1], y - 8);
    bbox[2] = Math.max(bbox[2], x + 8);
    bbox[3] = Math.max(bbox[3], y + 8);
  }
  return bbox;
}


function mirrorPair(snapshot: StepSnapshot, first: string, second: string) {
  const tree = snapshot.deformers, nodes = new Map(tree.deformers.map(d => [d.id, d]));
  if (first === second || nodes.has(first) !== nodes.has(second) || nodes.get(first)?.kind !== nodes.get(second)?.kind) {
    throw Error('Mirror pair requires distinct targets of the same kind');
  }
  for (const id of [first, second]) {
    if (!nodes.has(id) && !snapshot.layers.some(layer => layer.uuid === id && layer.nodeType === 'paintlayer')) {
      throw Error('Unknown mirror target: ' + id);
    }
  }
  const pair = new Map([[first, second], [second, first]]);
  const mirror = (id: string, previous?: string) => pair.get(id) ?? (previous && !pair.has(previous) ? previous : undefined);
  const layerOverrides = { ...tree.layerOverrides };
  for (const id of new Set([...Object.keys(layerOverrides), ...pair.keys()])) {
    if (nodes.has(id)) continue;
    const { mirror: previous, ...fields } = layerOverrides[id] ?? {};
    const target = mirror(id, previous);
    layerOverrides[id] = { ...fields, ...(target && { mirror: target }) };
  }
  return {
    ...tree, layerOverrides, deformers: tree.deformers.map(({ mirror: previous, ...def }) => {
      const target = mirror(def.id, previous);
      return { ...def, ...(target && { mirror: target }) };
    }),
  };
}

function edit(snapshot: StepSnapshot, operation: Operation): StepSnapshot {
  const tree = snapshot.deformers, validation = { layers: snapshot.layers };
  switch (operation.op) {
    case 'create_warp':
    case 'create_rotation': {
      const { id, name, parent = null, targets = [], params, preserveWorld } = operation;
      const base = { id, parent, ...(name !== undefined && { name }) };
      let nextTree;
      if (operation.op === 'create_warp') {
        const { quad, bbox = automaticBounds(snapshot, targets, parent, params) } = operation;
        const def: WarpDeformerDef = { ...base, kind: 'warp', bbox, ...(quad !== undefined && { quad }) };
        nextTree = mutate.createWarp(tree, def, validation);
      } else {
        const { pivot, baseAngle } = operation;
        nextTree = mutate.createRotation(tree, { ...base, kind: 'rotation', pivot, ...(baseAngle !== undefined && { baseAngle }) }, validation);
      }
      return targets.reduce((next, target) => mutate.reparent(next, target, id, { preserveWorld, params }),
        { ...snapshot, deformers: nextTree });
    }
    case 'reparent': return mutate.reparent(snapshot, operation.targetId, operation.parent, operation);
    case 'remove_deformer': return mutate.removeDeformer(snapshot, operation.id, operation);
    case 'set_layer_override': return { ...snapshot, deformers: operation.override === null
      ? mutate.removeLayerOverride(tree, operation.targetId)
      : mutate.setLayerOverride(tree, operation.targetId, operation.override, validation) };
    case 'set_glue': return { ...snapshot, deformers: mutate.setGlue(tree, operation.glue, validation) };
    case 'insert_keyform': {
      const axis = snapshot.parameters.bindings.find(binding => binding.id === operation.bindingId)?.axes[operation.axisIndex];
      if (!axis || !(operation.value > axis.keys[0] && operation.value < axis.keys.at(-1)!)) {
        throw Error('Choose an intermediate value on an existing binding axis');
      }
      return mutate.insertKeyform(snapshot, operation.bindingId, operation.axisIndex, operation.value);
    }
    case 'remove_glue': return mutate.removeGlue(snapshot, operation.id, operation);
    case 'set_axis': return { ...snapshot, deformers: { ...tree, axis: operation.axis } };
    case 'set_mirror_pair': return { ...snapshot, deformers: mirrorPair(snapshot, operation.first, operation.second) };
    default: throw Error('Unknown deformer operation');
  }
}

export function createEditDeformerTool(context: RigToolContext) {
  return rigTool<{ revision: string; operations: Operation[] }>('edit_deformer', (args, signal) =>
    editRig(context, args.revision, signal, rig => {
      const edits = operations(args.operations);
      const snapshot = edits.reduce(edit, rig.snapshot);
      const bindingIds = new Set(edits.flatMap(operation => operation.op === 'insert_keyform' ? [operation.bindingId] : []));
      const result = context.compactEditResults ? { applied: edits.map(operation => operation.op) } : deformerSummary(snapshot);
      return { snapshot, result: { ...result, ...(bindingIds.size
        ? { bindings: snapshot.parameters.bindings.filter(binding => bindingIds.has(binding.id)) } : {}) } };
    }));
}
