import { buildRestLattice } from './deformer/index.js';
import type { Bbox, FormGroupDocument, ParameterBinding, ParameterDocument, PhysicsDocument } from './deformer/types.js';
import { CUSHION_ANGLE, createPhysicsEvaluator, jointChannel, verticalChannel, squashChannel,
  type PhysicsRecipe as Recipe, type PhysicsScene, type PoseDeformer } from './physics.js';

export function sampled(bbox: Bbox, cols: number, rows: number, transform: (rest: Float32Array) => Float32Array, keepGrid = false) {
  const rest = buildRestLattice(bbox, cols, rows);
  const flat = transform(rest);
  // Preserve the exact rest coordinates inside pinned regions, including fractional grid points.
  const points = Array.from(flat, (n, i) => n === rest[i] ? n : Math.round(n * 1000) / 1000);
  if (!keepGrid && points.every((n, i) => Math.abs(n - rest[i]) < 0.001)) return undefined;
  return { cols, rows, points };
}

export type LegacyChainAdapter = (data: {
  doc: PhysicsScene; rawPhy: Recipe; g: Recipe['groups'][number]; fps: number;
  swingGroup: PhysicsDocument['groups'][number]; physParams: ParameterDocument['parameters'];
}) => void;

// A shared projection is one surface. Blend displacements from the same rest
// points, including stationary casters in the denominator across group edits.
export function sharedProjection(rest: Float32Array, casters: string[], boxes: ReadonlyMap<string, Bbox>,
  transform: (id: string) => Float32Array) {
  const layers = casters.flatMap(id => {
    const box = boxes.get(id);
    if (!box) return [];
    const [x0, y0, x1, y1] = box;
    const softness = Math.max(1, Math.min(x1 - x0, y1 - y0) / 2);
    return [{ x0, y0, x1, y1, softness, points: transform(id) }];
  });
  const result = rest.slice();
  for (let i = 0; i < rest.length; i += 2) {
    const x = rest[i], y = rest[i + 1];
    let total = 0, dx = 0, dy = 0;
    for (const { x0, y0, x1, y1, softness, points } of layers) {
      const distance = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
      const weight = 1 / (1 + (distance / softness) ** 2);
      total += weight;
      dx += (points[i] - x) * weight;
      dy += (points[i + 1] - y) * weight;
    }
    if (total) {
      result[i] += dx / total;
      result[i + 1] += dy / total;
    }
  }
  return result;
}

// Sample material response in local rest space. Playback needs only native
// physics3 groups and additive parameter keyforms, never the authoring solver.
export function compilePhysics(doc: PhysicsScene, rawPhy: Recipe | undefined, rollRange: number,
  partBboxByUuid: ReadonlyMap<string, Bbox>, neutral: PoseDeformer = (_, points) => points, source = 'physics',
  fps: number = rawPhy?.fps ?? 60, migrate?: LegacyChainAdapter) {
  const physParams: ParameterDocument['parameters'] = [];
  const physBindings: ParameterBinding[] = [];
  const physPoses: FormGroupDocument['poses'] = {};
  const physicsGroups: PhysicsDocument['groups'] = [];

  const range = (n: number) => ({ minimum: -n, default: 0, maximum: n });
  const parameter = (id: string, limit: number) => {
    physParams.push({ id, min: -limit, max: limit, default: 0 });
    return id;
  };
  const output = (param: string, vertexIndex: number, scale: number) =>
    ({ param, vertexIndex, scale, type: 'angle' as const, weight: 100 });

  if (rawPhy) {
    const rad = Math.PI / 180;
    const dt = 1 / fps;
    const rootVertex = { position: [0, 0] as [number, number], mobility: 1, delay: 1, acceleration: 1, radius: 0 };

    for (const g of rawPhy.groups) {
      if (g.enabled === false) continue;
      if ((g.outputs?.length ?? 0) || g.primitives.some((p) => p.outputX || p.outputY)) {
        throw new Error(`物理组 ${g.id} 含未支持的自定义旧输出通道`);
      }
      const parts = doc.parts.flatMap(p => {
        const primitives = g.primitives.filter(pr => pr.partId === p.id ||
          (pr.followShadows !== false && p.shadow?.casters.includes(pr.partId)));
        if (!primitives.length) return [];
        const u = p.uuid?.replace(/[{}]/g, '').toLowerCase();
        const bounds = u && partBboxByUuid.get(u);
        if (!u || !bounds) throw Error('Physics target missing UUID or geometry: ' + p.id);
        let cols = 12, rows = 16;
        // A whole leg can span many times the width of a pad. Resolve the
        // projected radius along each sampling direction, even on tilted pads.
        for (const pr of primitives) if (pr.type === 'cushion') {
          const [rx, ry] = pr.radius, a = (pr.rotation ?? 0) * rad;
          const c = Math.cos(a), s = Math.sin(a);
          cols = Math.max(cols, p.mesh?.[0] ?? 0, Math.ceil(4 * (bounds[2] - bounds[0]) * Math.hypot(c / rx, s / ry)));
          rows = Math.max(rows, p.mesh?.[1] ?? 0, Math.ceil(4 * (bounds[3] - bounds[1]) * Math.hypot(s / rx, c / ry)));
        }
        return [{ p, u, bounds, cols, rows }];
      });
      if (!parts.length) continue;
      const maxAngle = Math.max(1, ...g.primitives.map((p) => p.type === 'cushion' ? CUSHION_ANGLE : p.maxAngle));
      // Native weights share a range per channel. Reserve enough range for all
      // contributors so adding a driver does not attenuate an existing one.
      const inputs = g.inputs.map(i => ({ ...i, gain: (i.scale ?? 1) * i.weight * (i.reflect ? -1 : 1) }));
      const total = { x: 0, y: 0, angle: 0 };
      for (const i of inputs) total[i.type] += Math.abs(i.gain);
      const hasShape = g.primitives.some((p) => p.type === 'jelly' || p.type === 'cushion');
      const posRange = Math.max(1e-3, total.x, total.y);
      const angleScale = Math.max(1, total.angle);
      const angleIds = g.pendulum.map((_, i) => parameter(`ParamSwing_${g.id}_${i}`, maxAngle));

      let y = 0;
      const swingGroup: PhysicsDocument['groups'][number] = {
        id: g.id,
        name: g.name,
        normalization: { position: range(posRange), angle: range(rollRange * angleScale) },
        inputs: inputs.map((i) => ({
          param: i.param,
          type: i.type,
          reflect: i.gain >= 0,
          weight: Math.min(100, (100 * Math.abs(i.gain)) / (i.type === 'angle' ? angleScale : posRange)),
        })),
        vertices: [
          rootVertex,
          ...g.pendulum.map(({ length, delay, mobility, acceleration }) => {
            y += length;
            return { position: [0, y] as [number, number], radius: length, delay, mobility, acceleration };
          }),
        ],
        outputs: angleIds.map((id: string, i: number) => output(id, i + 1, (g.pendulum[i].gain ?? 1) / rad)),
      };
      physicsGroups.push(swingGroup);

      migrate?.({ doc, rawPhy, g, swingGroup, physParams, fps });

      const lagFilter = (id: string, terms: { id: string; gain: number }[], omega: number, zeta: number) => {
        const radius = 16;
        const scale = Math.max(1e-3, terms.reduce((a, t) => a + Math.abs(t.gain), 0));
        const decay = Math.exp(-zeta * omega * dt);
        const sum = 2 * decay * Math.cos(omega * dt * Math.sqrt(Math.max(1e-6, 1 - zeta * zeta)));
        const denominator = 1 / Math.max(1e-6, sum - decay * decay);
        const param = parameter(id, 2);
        physicsGroups.push({
          id,
          name: id,
          normalization: { position: range(scale), angle: range(1) },
          inputs: terms.map(t => ({
            param: t.id,
            type: 'x' as const,
            weight: Math.min(100, (100 * Math.abs(t.gain)) / scale),
            reflect: t.gain < 0,
          })),
          vertices: [
            rootVertex,
            {
              position: [0, radius],
              radius,
              delay: 1,
              mobility: decay * decay * denominator,
              acceleration: ((denominator - 1) * radius) / (30 * dt) ** 2,
            },
          ],
          outputs: [output(param, 1, radius)],
        });
        return param;
      };

      const liftIds: string[] = [];
      const terms = inputs.filter(i => i.type === 'y').map(i => ({ id: i.param, gain: -i.gain }));
      const specs = g.pendulum.map((l) => ({
        omega: 2 * Math.PI * Math.min(1.85, Math.max(0.75, 1.05 * Math.sqrt(l.acceleration / l.delay))),
        zeta: 0.28 + 0.5 * (1 - l.mobility),
      }));
      if (total.y > 1e-6) {
        for (const [i, spec] of specs.entries()) {
          const id = lagFilter(`ParamLift_${g.id}_${i}`, terms, spec.omega, spec.zeta);
          liftIds.push(id);
          terms.push({ id, gain: 2 });
        }
      }

      let shapeLag = '';
      let lateralLag = '';
      if (hasShape) {
        const { omega, zeta } = specs[0];
        if (liftIds.length) shapeLag = lagFilter(`ParamShapeLag_${g.id}`, [{ id: liftIds[0], gain: 2 }], omega * 0.9, zeta * 0.72);
        const sideInputs = [false, true].map((reflect, i) => {
          const id = `ParamSide_${g.id}_${i}`;
          physParams.push({ id, min: 0, max: maxAngle, default: 0 });
          swingGroup.outputs.push({ ...output(id, 1, 1 / rad), reflect });
          return { id, gain: (maxAngle * rad) / 2 };
        });
        lateralLag = lagFilter(`ParamSideLag_${g.id}`, sideInputs, omega * 0.9, zeta * 0.72);
      }

      const groupDoc = { ...rawPhy, groups: [g] };
      const bind = (
        label: string,
        axes: { parameterId: string; keys: number[] }[],
        signals: (values: number[]) => Record<symbol, number | number[]>,
      ) => {
        const id = `${g.id}_${label}`;
        const keyforms: Record<string, string> = {};
        const walk = (i: number, tuple: number[], values: number[]) => {
          if (i < axes.length) {
            for (const [j, value] of axes[i].keys.entries()) walk(i + 1, [...tuple, j], [...values, value]);
            return;
          }
          const key = tuple.join(',');
          if (values.every(v => v === 0)) {
            keyforms[key] = 'rest';
            return;
          }
          const evaluator = createPhysicsEvaluator(doc, groupDoc, { [g.id]: signals(values) });
          const pose: FormGroupDocument['poses'][string] = {};
          for (const { p, u, bounds, cols, rows } of parts) {
            const casters = p.shadow?.casters;
            const form = sampled(bounds, cols, rows, r => !migrate && casters && casters.length > 1
              ? sharedProjection(r, casters, partBboxByUuid, id => evaluator.apply(p.id, r, neutral, id))
              : evaluator.apply(p.id, r, neutral));
            if (form) pose[u] = form;
          }
          const name = `${id}_${tuple.join('_')}`;
          if (Object.keys(pose).length) {
            physPoses[name] = pose;
            keyforms[key] = name;
          } else {
            keyforms[key] = 'rest';
          }
        };
        walk(0, [], []);
        if (Object.values(keyforms).some(v => v !== 'rest')) {
          physBindings.push({
            id,
            source,
            mode: 'blend',
            axes: axes.map(a => ({ ...a, outOfRange: 'clamp' as const })),
            keyforms,
          });
        }
      };

      if (migrate) {
        bind(
          'swing',
          angleIds.map((parameterId: string, i: number) => ({
            parameterId,
            keys: i ? [-maxAngle, 0, maxAngle] : [-maxAngle, -maxAngle / 2, 0, maxAngle / 2, maxAngle],
          })),
          values => ({ [jointChannel]: values.map(a => a * rad) }),
        );
        if (liftIds.length) {
          const liftAxis = (parameterId: string) => ({ parameterId, keys: [-1.5, -0.65, 0, 0.65, 1.5] });
          bind('lift', liftIds.map(liftAxis), values => {
            let lag = 0;
            return { [verticalChannel]: values.map((v, i) => Math.tanh((lag += v) * (0.95 - Math.min(0.18, i * 0.08)))) };
          });
        }
      } else {
        // One relative bend per joint, carried through the distal segments. Long
        // chains stay linear in size and can be shaped independently in Cubism.
        const response = (i: number, value: number) => g.pendulum.map((_, j) => j === i ? value : 0);
        for (const [i, parameterId] of angleIds.entries()) {
          const keys = [-1, -.75, -.5, -.25, 0, .25, .5, .75, 1].map(t => t * maxAngle);
          bind('swing_' + i, [{ parameterId, keys }], ([angle]) => ({ [jointChannel]: response(i, angle * rad) }));
        }
        for (const [i, parameterId] of liftIds.entries()) {
          const keys = [-2, -1, -.5, 0, .5, 1, 2];
          bind('lift_' + i, [{ parameterId, keys }], ([lift]) => ({
            [verticalChannel]: liftIds.map((_, j) => j < i ? 0 : Math.tanh(lift * (0.95 - Math.min(.18, j * .08)))),
          }));
        }
      }
      if (hasShape && liftIds.length) {
        const shapeAxis = (parameterId: string) => ({ parameterId, keys: [-1.5, -0.65, -0.25, -0.08, 0, 0.08, 0.25, 0.65, 1.5] });
        bind(
          'yield',
          [shapeAxis(liftIds[0]), shapeAxis(shapeLag)],
          ([v, lag]) => ({ [squashChannel]: Math.tanh(1.3 * 0.95 * (Math.tanh(0.95 * v) + 0.95 * lag)) }),
        );
      }
      if (hasShape) {
        bind(
          'sideYield',
          [
            { parameterId: angleIds[0], keys: [-maxAngle, -maxAngle / 2, 0, maxAngle / 2, maxAngle] },
            { parameterId: lateralLag, keys: [-1.5, -0.6, -0.25, -0.1, -0.04, 0, 0.04, 0.1, 0.25, 0.6, 1.5] },
          ],
          ([angle, lag]) => ({
            [squashChannel]: Math.tanh(0.65 * Math.tanh(2.4 * Math.max(0, Math.abs(angle * rad) + lag))),
          }),
        );
      }
    }
  }

  return { physParams, physBindings, physPoses, physicsGroups };
}
