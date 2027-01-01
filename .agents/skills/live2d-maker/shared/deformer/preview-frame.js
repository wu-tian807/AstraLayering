import { paintStack } from './paint.js';
import { blendAxis, gridEntries } from './parameter-catalog.js';
import { createPositionMovementMapper } from './vtube.js';

// Use the same painted layers as RigRenderer. Mask-only meshes, disabled
// parts and invisible ancestors must not pull the camera away from the model.
export function paintBounds(frame, snapshot) {
  if (frame.modelOpacity === 0) return null;
  const byId = new Map(frame.drawables.map(d => [d.id, d]));
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  function visit(entries) {
    for (const entry of entries) {
      if (entry.children) {
        visit(entry.children);
        continue;
      }
      const { positions } = byId.get(entry.id);
      for (let i = 0; i < positions.length; i += 2) {
        left = Math.min(left, positions[i]);
        top = Math.min(top, positions[i + 1]);
        right = Math.max(right, positions[i]);
        bottom = Math.max(bottom, positions[i + 1]);
      }
    }
  }
  visit(paintStack(snapshot.layers, byId, snapshot.deformers.layerOverrides));
  return right > left && bottom > top ? [left, top, right, bottom] : null;
}

export function artworkHalfBodyRect({ contentBounds: art }, neckY = art.y) {
  // Estimate the waist below the neck, so a large head stays in the shot.
  const foot = art.y + art.height;
  const neck = Math.max(art.y, Math.min(foot, neckY));
  const bust = art.height / Math.max(1, art.width) < 1.55;
  const waist = neck + (foot - neck) * (bust ? 0.85 : 0.45);
  const span = Math.max(1, waist - art.y);
  const width = Math.min(art.width, span * 0.62);
  return { x: art.x + (art.width - width) / 2, y: art.y - span * 0.30,
    width, height: span * 1.30, anchorBottom: true, margin: 1 };
}

// Pack compatible keyforms into one evaluation, including intermediate keys
// and joint poses that would be missed by just moving each axis to its ends.
function* framingPoses(doc) {
  const { parameters } = doc;
  const poses = [];
  function sample(axes, { keyforms, deltas, constraints = [] }) {
    const gates = constraints.map(c => [c.parameterId, c.keys[c.weights.indexOf(Math.max(...c.weights))]]);
    function add(values) {
      const pose = Object.fromEntries([...gates, ...values]);
      const ids = Object.keys(pose);
      const row = poses.find(p => ids.every(id => !Object.hasOwn(p, id) || p[id] === pose[id]));
      if (row) Object.assign(row, pose);
      else poses.push(pose);
    }
    if (deltas) {
      for (const { value } of deltas) add([[axes[0].parameterId, value]]);
    } else for (const [tuple, name] of Object.entries(keyforms)) {
      if (name === 'rest') continue;
      const indices = tuple.split(',');
      add(axes.map(({ parameterId, keys }, i) => [parameterId, keys[indices[i]]]));
    }
    // An interpolated roll can sweep past both of its endpoints.
    const [{ parameterId, keys, interpolation }] = axes;
    if (axes.length === 1 && interpolation !== 'step') {
      for (let i = 1; i < keys.length; i++) for (const t of [0.25, 0.5, 0.75]) {
        add([[parameterId, keys[i - 1] * (1 - t) + keys[i] * t]]);
      }
    }
  }
  for (const [, grid] of gridEntries(doc)) sample(grid.axes, grid);
  for (const object of Object.values(doc.objects ?? {})) {
    for (const [id, shape] of Object.entries(object.blendShapes ?? {})) sample([blendAxis(id, shape)], shape);
  }
  yield* poses;
  // Every pair of controls gets all four combinations of endpoints. Each
  // pair differs in at least one index bit. The last bit puts all on one side.
  if (!poses.length || parameters.length < 2) return;
  for (let bit = 1; bit < parameters.length * 2; bit *= 2) {
    for (const high of [false, true]) {
      yield Object.fromEntries(parameters.map(({ id, min, max }, i) => [id, Boolean(i & bit) === high ? max : min]));
    }
  }
}

// Measure once per rig, independently of the clip and the live physics clock.
export function previewFraming(snapshot, evaluator, projections, visibility) {
  const [width, height] = snapshot.canvas;
  const measure = params => paintBounds(projections.apply(evaluator.evaluate(params, {
    applyPhysics: false, readonlyBuffers: true,
  }), visibility), snapshot);
  const rest = measure({}) ?? [0, 0, width, height];
  let [left, top, right, bottom] = rest;
  for (const params of framingPoses(snapshot.parameters)) {
    const box = measure(params);
    if (!box) continue;
    left = Math.min(left, box[0]); top = Math.min(top, box[1]);
    right = Math.max(right, box[2]); bottom = Math.max(bottom, box[3]);
  }
  const [x, y, r, b] = rest;
  const neckBase = snapshot.deformers.deformers.find(d => d.id === 'HeadRoll' && d.kind === 'rotation')?.pivot;
  const half = artworkHalfBodyRect({ contentBounds: { x, y, width: r - x, height: b - y } }, neckBase?.[1]);
  // Leave space for curved paths and combinations between sampled poses.
  // Bound the extra margin so long accessories don't dwarf the character.
  const travel = Math.max(x - left, y - top, right - r, bottom - b);
  const pad = Math.min(travel / 2, Math.max(width, height) / 10);
  const xSpan = Math.max(width / 2 - left, right - width / 2) + pad;
  const ySpan = Math.max(height / 2 - top, bottom - height / 2) + pad;
  const defaultHost = movementRange(snapshot.vtube);
  return {
    fit(w, h, { framing = 'full', zoom = 1, center, vtube } = {}) {
      let cx = width / 2, cy = height / 2, scale;
      if (framing === 'head') {
        // Workflow cards with only the selected head layers visible.
        cx = (left + right) / 2;
        cy = (top + bottom) / 2;
        scale = 1.2 * Math.max((right - left) / w, (bottom - top) / h);
      } else if (framing === 'half') {
        // Anchor the waist. The reach of the arms or tail shouldn't shrink a bust shot.
        const waist = half.y + half.height;
        scale = Math.max(half.width / w, half.height / h, (waist - top) / Math.max(1, h - 1));
        cx = half.x + half.width / 2;
        cy = waist - h * scale / 2;
      } else {
        const host = vtube === undefined ? defaultHost : movementRange(vtube);
        scale = Math.max(width / w, height / h,
          2 * (xSpan + Math.abs(host.x) * width) * host.scale / Math.max(1, w - 2),
          2 * (ySpan + Math.abs(host.y) * height) * host.scale / Math.max(1, h - 2));
      }
      const [u, v] = center ?? [cx, cy];
      const dx = w * scale / zoom, dy = h * scale / zoom;
      return { x0: u - dx / 2, y0: v - dy / 2, width: dx, height: dy };
    },
  };
}

function movementRange(vtube) {
  const movement = createPositionMovementMapper(vtube);
  const limits = { FacePositionX: 10, FacePositionY: 10, FacePositionZ: 10 };
  for (const row of vtube?.ParameterSettings ?? []) {
    if (Object.hasOwn(limits, row.Input)) limits[row.Input] = Math.max(limits[row.Input],
      Math.abs(row.InputRangeLower), Math.abs(row.InputRangeUpper));
  }
  if (movement.config.Z < 0) limits.FacePositionZ *= -1;
  return movement.map(limits);
}
