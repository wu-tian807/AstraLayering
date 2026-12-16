import { evaluateWarpPoint } from '../../deformer/uv-grid.js';
import type { StepSnapshot } from '../../deformer/types.js';
import { sampled, sharedProjection } from '../../physics-compiler.ts';
import type { physicsParts } from './author.ts';

// Project the edited rest-space displacement once, before the parent pose is
// evaluated. Rebuild from all casters so sequential edits never add drift.
export function projectPhysicsShadows(source: string, { parts, boxes }: ReturnType<typeof physicsParts>) {
  const projections = parts.filter(p => p.shadow);
  return (snapshot: StepSnapshot, group: string, key: string, touched: ReadonlySet<string>) => {
    if (source !== group) throw Error('Editable physics source: ' + source);
    const pose = snapshot.forms.get(source)?.poses[key];
    if (!pose) return;
    for (const { id, shadow } of projections) {
      const casters = shadow!.casters;
      if (!casters.some(c => touched.has(c)) && !touched.has(id)) continue;
      const active = casters.flatMap(c => pose[c]?.points ? [pose[c]] : []);
      delete pose[id];
      if (!active.length) continue;
      const cols = Math.max(12, ...active.map(f => f.cols!)), rows = Math.max(16, ...active.map(f => f.rows!));
      const projection = sampled(boxes.get(id)!, cols, rows, rest => sharedProjection(rest, casters, boxes, caster => {
        const form = pose[caster];
        if (!form?.points) return rest;
        const points = rest.slice();
        for (let i = 0; i < points.length; i += 2) {
          const [x, y] = evaluateWarpPoint(boxes.get(caster)!, form.points, form.cols!, form.rows!, rest[i], rest[i + 1]);
          points[i] = x;
          points[i + 1] = y;
        }
        return points;
      }));
      if (projection) pose[id] = projection;
    }
  };
}
