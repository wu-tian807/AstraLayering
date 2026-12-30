import { activeParameterRange, buildParameterCatalog, POSE_AXES } from './parameter-catalog.js';
import { paintStack } from './paint.js';
import { applyPositionMovementRect } from './vtube.js';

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

export function artworkHalfBodyRect(source, { rig, guides, headroom = 0.30 } = {}) {
  const art = source.contentBounds;
  const artBottom = art.y + art.height;
  const center = rig?.pelvis?.[0] ?? guides?.axis ?? art.x + art.width / 2;
  let bottom;
  if (rig?.pelvis && rig?.neckBase) {
    const torso = Math.max(40, rig.pelvis[1] - rig.neckBase[1]);
    bottom = Math.min(artBottom, rig.pelvis[1] + torso * 0.25);
  } else if (rig?.pelvis) {
    bottom = Math.min(artBottom, rig.pelvis[1]);
  } else if (guides?.waistY) {
    bottom = Math.min(artBottom, guides.waistY + Math.max(20, (guides.waistY - art.y) * 0.16));
  } else {
    // Include the entire head before estimating how much torso to show.
    // Measuring from the top of a large head can put the waist above the chin.
    const neck = Math.max(art.y, Math.min(artBottom, rig?.neckBase?.[1] ?? art.y));
    const isBustPortrait = art.height / Math.max(1, art.width) < 1.55;
    bottom = neck + (artBottom - neck) * (isBustPortrait ? 0.85 : 0.45);
  }
  const span = Math.max(1, bottom - art.y);
  // Reserve generous headroom above the top of the head/accessories while
  // anchoring the waist cleanly to the bottom edge of the viewport.
  const top = art.y - span * headroom;
  const width = Math.min(art.width, span * 0.62);
  return { x: center - width / 2, y: top, width, height: bottom - top, anchorBottom: true, margin: 1 };
}

// Probe the same authored travel in Studio, the workflow and view_rig.
// Body turn and lean can be enabled separately or together. The samples
// read the geometry directly and never advance the live physics solver.
function framingPoses(parameters) {
  const { byId } = buildParameterCatalog({ parameters });
  const { head, body, position } = POSE_AXES;
  function ends(...axes) {
    const spans = axes.map(({ id }) => byId.get(id)).filter(e => e?.bindings.length)
      .map(activeParameterRange).filter(s => s.min < s.max);
    return spans.length ? ['min', 'max'].map(key => Object.fromEntries(spans.map(s => [s.id, s[key]]))) : [];
  }
  const poses = new Map();
  function add(xs, ys = []) {
    for (const x of [{}, ...xs]) for (const y of [{}, ...ys]) {
      const pose = { ...x, ...y };
      poses.set(JSON.stringify(pose), pose);
    }
  }
  // A forward-facing head can extend farther than one turned with the body.
  const lean = ends(body.X, body.Z, head.Z);
  const pitch = ends(head.Y, body.Y);
  add([...ends(head.X), ...ends(head.X, body.X, position.PosX)], pitch);
  add([...ends(body.X), ...ends(body.Z), ...ends(body.X, body.Z), ...lean], ends(body.Y));
  add([...ends(body.Z, head.Z), ...lean, ...ends(head.X, body.X, body.Z, head.Z)], pitch);
  poses.delete('{}');
  return poses.values();
}

export function previewFraming(snapshot, evaluator, projections, mode = 'full', visibility) {
  const [width, height] = snapshot.canvas;
  const measure = params => paintBounds(projections.apply(evaluator.evaluate(params, {
    applyPhysics: false, readonlyBuffers: true,
  }), visibility), snapshot);
  const rest = measure({}) ?? [0, 0, width, height];
  const [x, y, right, bottom] = rest;
  let base = { x: 0, y: 0, width, height };
  if (mode === 'half') {
    const neckBase = snapshot.deformers.deformers.find(d => d.id === 'HeadRoll' && d.kind === 'rotation')?.pivot;
    const contentBounds = { x, y, width: right - x, height: bottom - y };
    base = artworkHalfBodyRect({ contentBounds }, { rig: { neckBase } });
  }
  const cx = base.x + base.width / 2, cy = base.y + base.height / 2;
  const rect = { x0: base.x, y0: base.y, width: base.width, height: base.height };
  let left = x, top = y, end = right, foot = bottom;
  function include(bounds, host) {
    if (!bounds) return;
    let [l, t, r, b] = bounds;
    if (host) {
      const view = applyPositionMovementRect(rect, host, snapshot.canvas);
      const scale = base.width / view.width;
      l = base.x + (l - view.x0) * scale;
      r = base.x + (r - view.x0) * scale;
      t = base.y + (t - view.y0) * scale;
      b = base.y + (b - view.y0) * scale;
    }
    left = Math.min(left, l);
    top = Math.min(top, t);
    end = Math.max(end, r);
    foot = Math.max(foot, b);
  }
  for (const params of framingPoses(snapshot.parameters)) include(measure(params));
  return {
    include(frame, host) { include(paintBounds(frame, snapshot), host); },
    fit(w, h) {
      // Preserve the actual movement around a fixed center. Only an isolated
      // head is centered on the union of its visible poses.
      if (mode === 'head') {
        const scale = 1.2 * Math.max((end - left) / w, (foot - top) / h);
        return { x0: (left + end - w * scale) / 2, y0: (top + foot - h * scale) / 2,
          width: w * scale, height: h * scale };
      }
      // Keep the waist at the bottom even when the viewport is narrow.
      const waist = base.y + base.height;
      const vertical = base.anchorBottom ? (waist - top) / Math.max(1, h - 1)
        : 2 * Math.max(cy - top, foot - cy) / Math.max(1, h - 2);
      const scale = Math.max(base.width / w, base.height / h, vertical,
        2 * Math.max(cx - left, end - cx) / Math.max(1, w - 2));
      const y0 = base.anchorBottom ? waist - h * scale : cy - h * scale / 2;
      return { x0: cx - w * scale / 2, y0, width: w * scale, height: h * scale };
    },
  };
}
