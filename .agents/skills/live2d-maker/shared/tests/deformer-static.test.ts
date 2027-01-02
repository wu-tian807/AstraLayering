import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  assertGridCapacity, MAX_GRID_VERTICES, buildRegularMeshTopology, buildRestLattice, checkGridSafety, evaluateWarpPoint, gridMinJacobian,
  inverseWarpPoint, resampleGrid, resolveRenderDensity, sampleGridUV, warpExtrapBasis, warpPoints, warpPointUV,
} from '../deformer/uv-grid.js';
import { evaluateGlues } from '../deformer/glue.js';
import {
  DeformerValidationError, validateDeformerTree, validateFormGroup, validateParameters, validatePhysics, validateVTube,
} from '../deformer/validate.js';
import type {
  Bbox, DeformerTreeDocument, EvaluatedDrawable, FormGroupDocument, GlueDef, NodePoseForm, ParameterBinding,
  LegacyParameters, PhysicsDocument, PhysicsGroupDef, Vec2, VTubeParameterSetting,
} from '../deformer/types.js';

const unitBox: Bbox = [0, 0, 1, 1];
function near(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = 1e-5) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) < tolerance, 'coordinate ' + i + ': ' + actual[i] + ' vs ' + expected[i]);
  }
}
function lattice(cols: number, rows: number, map: (u: number, v: number) => Vec2) {
  const result = [];
  for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) result.push(...map(x / cols, y / rows));
  return Float32Array.from(result);
}
function invalid(run: () => unknown, code?: string, path?: string) {
  assert.throws(run, (err: unknown) => {
    assert.ok(err instanceof DeformerValidationError);
    assert.ok(err.code && err.path.startsWith('$'));
    assert.ok(err.message.includes(err.path));
    if (code) assert.equal(err.code, code);
    if (path) assert.equal(err.path, path);
    return true;
  });
}

test('affine warp matches the analytic transform in every exterior region', () => {
  const samples = [-3, -2, -1.75, -.25, 0, .25, .75, 1, 1.25, 1.75, 3, 4];
  const uvs = samples.flatMap(u => samples.flatMap(v => [u, v]));
  for (const [rows, cols] of [[1, 1], [2, 3]]) {
    for (const quad of [false, true]) {
      for (const skewed of [false, true]) {
        const map = (u: number, v: number): Vec2 => skewed ? [2*u + .5*v + .25, -.5*u + 3*v - 1] : [u, v];
        const points = lattice(cols, rows, map);
        const actual = warpPoints(points, cols, rows, uvs, quad);
        for (let i = 0; i < uvs.length; i += 2) {
          const expected = map(uvs[i], uvs[i + 1]);
          near(actual.subarray(i, i + 2), expected, 2e-5);
          near(warpPointUV(points, cols, rows, uvs[i], uvs[i + 1], quad), expected, 2e-5);
        }
      }
    }
  }
});

test('quad and triangular interiors, actual boundary handles and affine outer corners', () => {
  const patch: Vec2[] = [[0, 0], [1, 0], [0, 1], [5, 1]];
  near(sampleGridUV(patch, 1, 1, .25, .25), [.5, .25]);
  near(warpPointUV(patch, 1, 1, .25, .25, false), [.25, .25]);
  near(warpPointUV(patch, 1, 1, .75, .75, false), [2.75, .75]);
  assert.deepEqual(warpExtrapBasis(patch, 1, 1), { center: [-1, 0], dpdu: [3, 0], dpdv: [2, 1] });
  near(warpPointUV(patch, 1, 1, 3, .5), [9, .5]);
  // At the outer-cell diagonal, each mode uses only the two diagonal corners.
  near(warpPointUV(patch, 1, 1, 2, 2), [9, 2]);
  const bowed = buildRestLattice(unitBox, 2, 2);
  bowed[6] = .4;
  for (const quad of [true, false]) {
    near(warpPointUV(bowed, 2, 2, -.5, .375, quad), [-.3, .375]);
    near(warpPointUV(bowed, 2, 2, 0, .5, quad), [.4, .5]);
    near(warpPointUV(bowed, 2, 2, -2, .5, quad), [-2, .5]);
  }
});

test('row-major topology and independent maximum form densities', () => {
  assert.deepEqual(Array.from(buildRestLattice([5, -2, 9, 4], 2, 1)), [5,-2, 7,-2, 9,-2, 5,4, 7,4, 9,4]);
  const { uvs, indices } = buildRegularMeshTopology(2, 1);
  assert.ok(uvs instanceof Float32Array && indices instanceof Uint32Array);
  near(uvs, [0,0, .5,0, 1,0, 0,1, .5,1, 1,1]);
  assert.deepEqual([...indices], [0,3,1, 1,3,4, 1,4,2, 2,4,5]);
  assert.deepEqual(resolveRenderDensity([{ cols: 2, rows: 8 }, { cols: 4, rows: 6 }, { visible: false }]), { cols: 4, rows: 8 });
  assert.deepEqual(resolveRenderDensity([]), { cols: 2, rows: 2 });
  assert.deepEqual(resolveRenderDensity([], 3, 1), { cols: 3, rows: 1 });
  assert.deepEqual(resolveRenderDensity([{ cols: 1, rows: 1 }]), { cols: 1, rows: 1 });
});

test('resampling preserves representable fields across 4x8, 2x4 and 4x6', () => {
  const sizes = [[4, 8], [2, 4], [4, 6]];
  for (const quad of [true, false]) {
    const map = (u: number, v: number): Vec2 => [3*u + 2*v + (quad ? u*v : 0), 2*v - u];
    for (const [cols, rows] of sizes) for (const [nextCols, nextRows] of sizes) {
      const grid = lattice(cols, rows, map);
      const resampled = resampleGrid(grid, cols, rows, nextCols, nextRows, quad);
      near(resampled, lattice(nextCols, nextRows, map));
      near(resampleGrid(resampled, nextCols, nextRows, cols, rows, quad), grid);
    }
  }
});

test('exact resampling checks every original control point while density remains the per-axis maximum', () => {
  const bent = lattice(2, 1, (u, v) => [u === .5 ? .75 : u, v]);
  assert.deepEqual(resolveRenderDensity([{ cols: 2, rows: 1 }, { cols: 3, rows: 1 }]), { cols: 3, rows: 1 });
  for (const quad of [true, false]) {
    const lossy = resampleGrid(bent, 2, 1, 3, 1, quad);
    near(sampleGridUV(lossy, 3, 1, .5, .5, quad), [2/3, .5]);
    assert.throws(() => resampleGrid(bent, 2, 1, 3, 1, { exact: true, quad }), RangeError);
    const exact = resampleGrid(bent, 2, 1, 4, 1, { exact: true, quad });
    near(sampleGridUV(exact, 4, 1, .5, .5, quad), [.75, .5]);
  }
});

test('grid capacity bounds dimensions, public sampling/allocation and combined density', () => {
  assert.equal(MAX_GRID_VERTICES, 65536);
  assertGridCapacity(255, 255);
  assert.equal(buildRegularMeshTopology(255, 255).uvs.length, 2 * MAX_GRID_VERTICES);
  for (const [c, r] of [[256,255], [100000,1], [1,100000], [Number.MAX_SAFE_INTEGER,2], [0,2], [2,1.5]]) {
    assert.throws(() => assertGridCapacity(c, r), RangeError);
  }
  const c = 100000, r = 1;
  for (const run of [
    () => buildRestLattice(unitBox, c, r), () => buildRegularMeshTopology(c, r),
    () => resampleGrid(corners, 1, 1, c, r), () => resampleGrid([], c, r, 1, 1),
    () => warpPointUV([], c, r, 0, 0), () => warpPoints([], c, r, []),
    () => evaluateWarpPoint(unitBox, [], c, r, 0, 0), () => inverseWarpPoint(unitBox, [], c, r, 0, 0),
    () => gridMinJacobian([], [], c, r), () => resolveRenderDensity([], c, r),
    () => resolveRenderDensity([{ cols: 200, rows: 1 }, { cols: 1, rows: 400 }]),
    () => resolveRenderDensity([{ cols: c, rows: r }, { cols: r, rows: c }]),
  ]) assert.throws(run, /capacity/);
  invalid(() => validateFormGroup(group('g', { a: { cols: c, rows: r, points: [] } })), 'GRID');
});

test('triangle interpolation excludes the unused corner in both halves and the extrapolation ring', () => {
  for (const grid of [corners.slice(), corners.flat()]) {
    // The upper triangle does not even load the unused first point.
    Object.defineProperty(grid, 0, { get() { throw Error('read outside triangle'); } });
    near(warpPointUV(grid, 1, 1, .75, .75, false), [.75, .75]);
  }
  for (const invalid of [NaN, Infinity]) {
    const grid = buildRestLattice(unitBox, 1, 1);
    grid[6] = invalid;
    near(warpPointUV(grid, 1, 1, .25, .25, false), [.25, .25]);
    grid[6] = 1;
    grid[0] = invalid;
    near(warpPointUV(grid, 1, 1, .75, .75, false), [.75, .75]);
    const ring = buildRestLattice(unitBox, 3, 1);
    ring[4] = invalid; // unused lower-right vertex of the top strip
    near(warpPointUV(ring, 3, 1, .4, -1.5), [.4, -1.5]);
    ring[10] = invalid; // unused upper-left vertex of the bottom strip
    near(warpPointUV(ring, 3, 1, .6, 2.5), [.6, 2.5]);
  }
});

test('inverse warp returns rest canvas coordinates inside, at seams and outside', () => {
  const bbox: Bbox = [12, -35, 270, 88];
  const grid = lattice(3, 4, (u, v) => [85 + 220*u - 35*v + 25*Math.sin(Math.PI*u*v), -92 + 99*v + 12*u*u]);
  for (const quad of [true, false]) {
    for (const u of [-3, -.15, 0, .2, 1/3, .85, 1, 2.7, 4]) {
      for (const v of [-2, -.5, 0, .63, .75, 1, 3.1]) {
        const p: Vec2 = [bbox[0] + u*(bbox[2]-bbox[0]), bbox[1] + v*(bbox[3]-bbox[1])];
        const world = evaluateWarpPoint(bbox, grid, 3, 4, ...p, quad);
        near(inverseWarpPoint(bbox, grid, 3, 4, ...world, { quad }), p, 1e-4);
      }
    }
  }
  const compressed = lattice(2, 2, (u, v) => [1e-9 * (u + u*v), 1e-9 * v]);
  const rest: Vec2 = [83, 14];
  const compressedWorld = evaluateWarpPoint(bbox, compressed, 2, 2, ...rest);
  near(inverseWarpPoint(bbox, compressed, 2, 2, ...compressedWorld), rest, 1e-4);
  assert.throws(() => inverseWarpPoint(unitBox, new Float32Array(8), 1, 1, 7, 8), RangeError);
  assert.throws(() => inverseWarpPoint(bbox, grid, 3, 4, 200, -55, { maxIterations: 0 }), RangeError);
});

test('inverse search distinguishes the interior, ring and far affine branches', () => {
  const ridge: Vec2[] = [[0,0],[.5,4],[1,0],[0,1],[.5,5],[1,1]];
  for (const quad of [true, false]) {
    const world: Vec2 = [.5, 4.5];
    near(inverseWarpPoint(unitBox, ridge, 2, 1, ...world, { quad }), [.5, .5]);
    near(inverseWarpPoint(unitBox, ridge, 2, 1, ...world, { quad, domain: 'interior' }), [.5, .5]);
    near(inverseWarpPoint(unitBox, ridge, 2, 1, ...world, { quad, initialUV: world }), [.5, .5]);
    assert.throws(() => inverseWarpPoint(unitBox, ridge, 2, 1, ...world, { quad, domain: 'any' }), /ambiguous/i);
    for (const v of [.5, 1.5, 4.5]) {
      near(inverseWarpPoint(unitBox, ridge, 2, 1, ...world, { quad, domain: 'any', initialUV: [.5,v] }), [.5,v]);
    }
    // No interior solution: the two ring roots and one far root have equal status.
    assert.throws(() => inverseWarpPoint(unitBox, ridge, 2, 1, .5, 3.5, { quad }), /ambiguous/i);
    for (const v of [-1/6, 2.5, 3.5]) {
      near(inverseWarpPoint(unitBox, ridge, 2, 1, .5, 3.5, { quad, initialUV: [.5,v] }), [.5,v]);
    }
    assert.deepEqual(inverseWarpPoint(unitBox, corners, 1, 1, 1e11, .5, { quad }), [1e11, .5]);
    assert.throws(() => inverseWarpPoint(unitBox, corners, 1, 1, 2, .5, { quad, domain: 'interior' }), RangeError);
  }
});

test('distinct interior roots are ambiguous, including folds within one bilinear cell', () => {
  const bilinearFold: Vec2[] = [[0,0],[1,0],[1,0],[2,1]]; // (u+v, uv)
  const triangleFold: Vec2[] = [[0,0],[1,0],[0,0],[0,1],[1,1],[0,1]];
  for (const quad of [true, false]) {
    const points = quad ? bilinearFold : triangleFold, cols = quad ? 1 : 2;
    const world: Vec2 = quad ? [1,.16] : [.5,.25];
    const roots: Vec2[] = quad ? [[.2,.8],[.8,.2]] : [[.25,.25],[.75,.25]];
    assert.throws(() => inverseWarpPoint(unitBox, points, cols, 1, ...world, { quad }), /ambiguous/i);
    for (const initialUV of roots) {
      near(inverseWarpPoint(unitBox, points, cols, 1, ...world, { quad, initialUV, domain: 'interior' }), initialUV);
    }
  }
});

test('relative Jacobian catches a folded fourth corner and only enforces explicit thresholds', () => {
  const rest = buildRestLattice(unitBox, 1, 1);
  assert.equal(gridMinJacobian(rest, rest, 1, 1), 1);
  const scaled = lattice(1, 1, (u, v) => [.5*u, .5*v]);
  assert.equal(gridMinJacobian(rest, scaled, 1, 1), .25);
  assert.equal(checkGridSafety(rest, scaled, 1, 1), true);
  assert.equal(checkGridSafety(rest, scaled, 1, 1, .3), false);
  assert.equal(checkGridSafety(rest, scaled, 1, 1, .25), true);
  const folded = rest.slice();
  folded.set([.3, .3], 6);
  assert.ok(gridMinJacobian(rest, folded, 1, 1) < 0);
  assert.equal(checkGridSafety(rest, folded, 1, 1), false);
  assert.equal(checkGridSafety(new Float32Array(8), rest, 1, 1), false);
});

test('triangle safety checks its two rendered faces and rejects invalid thresholds', () => {
  const rest = buildRestLattice(unitBox, 1, 1), pose = rest.slice();
  pose.set([2,-.25], 6);
  assert.equal(gridMinJacobian(rest, pose, 1, 1, false), .75);
  assert.equal(checkGridSafety(rest, pose, 1, 1, .75, false), true);
  assert.equal(checkGridSafety(rest, pose, 1, 1), false);
  for (const threshold of [0, -.1, -Infinity, Infinity, NaN]) {
    assert.throws(() => checkGridSafety(rest, pose, 1, 1, threshold), RangeError);
  }
  assert.equal(checkGridSafety(rest, new Float32Array(8), 1, 1, Number.MIN_VALUE, false), false);
  pose[0] = Infinity;
  assert.equal(checkGridSafety(rest, pose, 1, 1, .1, false), false);
});

function drawable(id: string, x: number, cols = 1, rows = 1): EvaluatedDrawable {
  return {
    id, ...buildRegularMeshTopology(cols, rows), positions: buildRestLattice([x, 0, x + 2, 2], cols, rows),
    enabled: true, visible: true, opacity: 1, drawOrder: 0, multiplyColor: [1,1,1], screenColor: [0,0,0],
    blendMode: 'normal', doubleSided: false, textureRepeat: false,
  };
}
function glue(): GlueDef {
  return { id: 'seam', meshA: 'a', meshB: 'b', intensity: .5,
    pairs: [{ id: 'corner', uvA: [0,0], uvB: [0,0], weightA: .25, weightB: .75 }] };
}
test('Glue uses unequal endpoint weights and clamps static or per-frame intensities', () => {
  for (const override of [undefined, 0, -.5, .25, 1, 2]) {
    for (const useMap of [true, false]) {
      const a = drawable('a', 0), b = drawable('b', 8);
      const options = override === undefined ? {} : {
        intensityByGlueId: useMap ? new Map([['seam', override]]) : { seam: override },
      };
      evaluateGlues(useMap ? new Map([['a', a], ['b', b]]) : { a, b }, [glue()], options);
      const intensity = Math.max(0, Math.min(1, override ?? .5));
      assert.equal(a.positions[0], 2 * intensity);
      assert.equal(b.positions[0], 8 - 6 * intensity);
    }
  }
  const a = drawable('a', 0), b = drawable('b', 8);
  evaluateGlues({ a, b }, [{ ...glue(), intensity: 9 }]);
  assert.equal(a.positions[0], 2);
});
test('Glue resolves UVs per render density and reads earlier pairs of a self seam', () => {
  const a = drawable('a', 0, 2, 2), b = drawable('b', 10, 4, 1);
  const pair = { ...glue().pairs[0], uvA: [.51,.52] as Vec2, uvB: [.75,1] as Vec2, weightA: 1, weightB: 0 };
  evaluateGlues({ a, b }, [{ ...glue(), intensity: 1, pairs: [pair] }]);
  near(a.positions.slice(8,10), [11.5,2]);
  near(b.positions.slice(16,18), [11.5,2]);
  const self = drawable('a', 0);
  const first = { ...pair, uvA: [0,0] as Vec2, uvB: [1,0] as Vec2, weightA: .5, weightB: .5 };
  const second = { ...first, id: 'next', uvA: [0,1] as Vec2, weightA: 1, weightB: 0 };
  evaluateGlues({ a: self }, [{ ...glue(), meshB: 'a', intensity: 1, pairs: [first, second] }]);
  near(self.positions, [1,0, 1,0, 1,0, 2,2]);
});
test('Glue skips missing, disabled and hidden ends, including hidden geometry inspection', () => {
  for (const end of ['a', 'b'] as const) for (const state of ['visible', 'enabled', 'missing'] as const) {
    const a = drawable('a', 0), b = drawable('b', 8), table = new Map([['a', a], ['b', b]]);
    const originalA = a.positions.slice(), originalB = b.positions.slice();
    if (state === 'missing') table.delete(end);
    else table.get(end)![state] = false;
    for (const includeHidden of [false, true]) evaluateGlues(table, [glue()], { includeHidden });
    assert.deepEqual(a.positions, originalA);
    assert.deepEqual(b.positions, originalB);
  }
});
test('a nonfinite Glue result cannot partially publish an earlier pair', () => {
  const a = drawable('a', 0), b = drawable('b', 8), c = drawable('c', 16);
  c.positions[0] = NaN;
  const original = a.positions.slice();
  assert.throws(() => evaluateGlues({ a, b, c }, [glue(), { ...glue(), meshB: 'c' }]), RangeError);
  assert.deepEqual(a.positions, original);
  assert.equal(b.positions[0], 8);
});

test('Glue verifies each UV against the row-major lattice before publishing positions', () => {
  const a = drawable('a', 0, 3, 2), b = drawable('b', 8);
  a.uvs[1] = 5e-6;
  evaluateGlues({ a, b }, [glue()]);
  for (const [index, value] of [[2,.9], [8,0], [11,.9], [11,NaN], [11,Infinity]]) {
    const bad = drawable('a', 0, 2, 1);
    bad.uvs[index] = value;
    const before = b.positions.slice();
    assert.throws(() => evaluateGlues({ a: bad, b }, [glue()]), RangeError);
    assert.deepEqual(b.positions, before);
  }
});

test('Glue resolves endpoints, intensity and hidden buffers through map interfaces across realms', () => {
  function foreign<T>(entries: [string,T][]): ReadonlyMap<string,T> {
    return runInNewContext('new Map(entries)', { entries });
  }
  function view<T>(entries: [string,T][]) {
    const data = new Map(entries);
    return { get: (id: string) => data.get(id), values: () => data.values() };
  }
  for (const table of [foreign, view]) {
    const a = drawable('a', 0), b = drawable('b', 8), hidden = drawable('hidden', 0);
    hidden.enabled = false;
    hidden.visible = false;
    hidden.positions[0] = NaN;
    const drawables = table([['a', a], ['b', b], ['hidden', hidden]]);
    const intensityByGlueId = table([['seam', .25]]);
    evaluateGlues(drawables, [glue()], { intensityByGlueId });
    assert.equal(a.positions[0], .5);
    assert.throws(() => evaluateGlues(drawables, [], { includeHidden: true }), RangeError);
  }
});

const tree: DeformerTreeDocument = {
  version: 3, kind: 'deformer-tree', axis: 90,
  deformers: [{ id: 'grid', kind: 'warp', divisions: [1, 1], parent: null, bbox: [5, -12, 18, 62], quad: false },
    { id: 'dial', kind: 'rotation', parent: 'grid', pivot: [3, 2], baseAngle: 45 }],
  parents: { a: 'dial' }, layerOverrides: { a: {
    clip: { by: ['b'], invert: true }, blendMode: 'add', doubleSided: false, textureRepeat: true, mirror: 'b',
  } }, glues: [glue()],
};
test('tree validates static fields, attachments and per-pair ranges', () => {
  assert.deepEqual(validateDeformerTree(tree), tree);
  for (const patch of [
    { version: 1 }, { kind: 'tree' }, { axis: Infinity }, { parents: { a: 'missing' } },
    { deformers: [...tree.deformers, tree.deformers[0]] }, { deformers: [{ ...tree.deformers[0], bbox: [2,0,1,1] }] },
    { deformers: [{ ...tree.deformers[0], bbox: [0,0,1,NaN] }] },
    { deformers: [tree.deformers[0], { ...tree.deformers[1], pivot: [0, Infinity] }] },
    { deformers: [tree.deformers[0], { ...tree.deformers[1], baseAngle: NaN }] },
    { glues: [glue(), glue()] }, { glues: [{ ...glue(), intensity: -.1 }] }, { extra: true },
  ]) invalid(() => validateDeformerTree({ ...tree, ...patch }));
  for (const bad of [{ clip: { by: 'a' } }, { clip: { by: ['a'], invert: 1 } }, { blendMode: 'overlay' },
    { doubleSided: 'yes' }, { textureRepeat: 1 }, { mirror: '' }, { visible: true }]) {
    invalid(() => validateDeformerTree({ ...tree, layerOverrides: { a: bad } }));
  }
  for (const bad of [{ uvA: [1.1, 0] }, { uvB: [-.1, 1] }, { weightA: 1.1 }, { weightB: -.1 }, { id: '' }]) {
    invalid(() => validateDeformerTree({ ...tree, glues: [{ ...glue(), pairs: [{ ...glue().pairs[0], ...bad }] }] }));
  }
});
test('arbitrary-depth parents detect unknown references and cycles without recursion', () => {
  const count = 12000;
  const nodes = Array.from({ length: count }, (_, i) => ({
    kind: 'rotation', id: String(i), pivot: [0,0], parent: i + 1 === count ? null : String(i + 1),
  }));
  assert.equal(validateDeformerTree({ ...tree, parents: {}, deformers: nodes }).deformers.length, count);
  nodes[count - 1].parent = 'missing';
  invalid(() => validateDeformerTree({ ...tree, deformers: nodes }), 'REFERENCE', '$.deformers[11999].parent');
  nodes[count - 1].parent = '8000';
  invalid(() => validateDeformerTree({ ...tree, deformers: nodes }), 'CYCLE', '$.deformers[11999].parent');
});

test('tree checks the shared target namespace, layer catalog, mirrors and clipping references', () => {
  const layers = new Set(['a', 'b']);
  validateDeformerTree({ ...tree, deformers: tree.deformers.map(n => ({ ...n, mirror: 'dial' })) }, { layers });
  validateDeformerTree({ ...tree, glues: [{ ...glue(), meshB: 'a', pairs: [{ ...glue().pairs[0], uvB: [1,0] }] }] },
    { layers: [{ uuid: 'a' }, 'b'] });
  invalid(() => validateDeformerTree({ ...tree, glues: [{ ...glue(), id: 'dial' }] }), 'DUPLICATE');
  for (const target of ['grid', 'seam']) {
    for (const patch of [{ parents: { [target]: 'grid' } }, { layerOverrides: { [target]: {} } },
      { layerOverrides: { a: { clip: { by: [target] } } } },
      ...['meshA', 'meshB'].map(field => ({ glues: [{ ...glue(), [field]: target }] }))]) {
      invalid(() => validateDeformerTree({ ...tree, ...patch }), 'CONFLICT');
    }
  }
  invalid(() => validateDeformerTree({ ...tree, deformers: [{ ...tree.deformers[0], mirror: 'seam' }] }), 'REFERENCE');
  invalid(() => validateDeformerTree({ ...tree, layerOverrides: { a: { clip: { by: ['a'] } } } }), 'CONFLICT');
  for (const patch of [{ parents: { absent: 'grid' } }, { layerOverrides: { absent: {} } },
    { layerOverrides: { a: { mirror: 'absent' } } }, { layerOverrides: { a: { clip: { by: ['absent'] } } } },
    ...['meshA', 'meshB'].map(field => ({ glues: [{ ...glue(), [field]: 'absent' }] }))]) {
    validateDeformerTree({ ...tree, ...patch });
    invalid(() => validateDeformerTree({ ...tree, ...patch }, { layers }), 'REFERENCE');
  }
});

const corners: Vec2[] = [[0,0],[1,0],[0,1],[1,1]];
const fullPose: NodePoseForm = {
  cols: 1, rows: 1, points: corners, visible: false, opacity: 0, drawOrder: 12,
  multiplyColor: [1,.5,.3], screenColor: [0,0,.1], glueIntensity: 1,
  rotation: { origin: [2,3], translate: [-3,2], scale: 1.5, angle: -90, reflectX: false, reflectY: true },
};
function group(name: string, targets: Record<string, NodePoseForm>): FormGroupDocument {
  return { kind: 'form-group', version: 1, id: name, poses: { move: targets } };
}
test('forms validate both point encodings and all pose channels', () => {
  const g = group('g', { a: fullPose, b: { ...fullPose, points: corners.flat() } });
  assert.deepEqual(validateFormGroup(g), g);
  invalid(() => validateFormGroup({ ...g, poses: { rest: {} } }), 'RESERVED');
  for (const patch of [
    { cols: 0 }, { rows: 1.5 }, { points: [0,1] }, { points: [[0,0],[1,1],[1,0],[2,0,0]] },
    { points: [0,0,1,0,1,1,0,NaN] }, { rows: undefined }, { opacity: -.1 }, { glueIntensity: 1.1 },
    { drawOrder: NaN }, { visible: 1 }, { multiplyColor: [0,0,Infinity] }, { screenColor: [1] },
    { rotation: { scale: Infinity } }, { rotation: { origin: [0,NaN] } }, { rotation: { reflectX: 1 } },
    { rotation: { angle: '30' } }, { rotation: { translate: [1] } },
  ]) invalid(() => validateFormGroup({ ...g, poses: { move: { a: { ...fullPose, ...patch } } } }));
  validateFormGroup(group('warp', { a: { points: corners } }));
});

const paramId = '自定义 Δ';
const params: LegacyParameters = { version: 1, kind: 'parameters', parameters: [paramId, 'Y', 'Z'].map(id =>
  ({ id, min: -2, max: 2, default: 0, repeat: true })), bindings: [] };
function binding(id: string, source: string): Extract<ParameterBinding, { mode: 'primary' }> {
  return { id, source, mode: 'primary', axes: [{ parameterId: paramId, keys: [0, 1] }], keyforms: { 0: 'rest', 1: 'move' } };
}
test('v2 on disk has disjoint ordinary grids and single-driver deltas, independent of parameter names', () => {
  const grid = { source: 'jaw', axes: [{ parameterId: paramId, keys: [-2, 0, 2] }],
    keyforms: { 0: 'left', 1: 'rest', 2: 'right' } };
  const limit = { parameterId: 'Z', keys: [-2, 0, 2], weights: [0, 1, 0] };
  const shape = { source: 'jaw', constraints: [limit],
    deltas: [{ value: -1, pose: 'frown' }, { value: 2, pose: 'smile' }] };
  const file = { kind: 'parameters', version: 2,
    parameters: params.parameters.map(p => ({ ...p, kind: p.id === paramId ? 'ordinary' : 'blend_shape', repeat: false })),
    objects: { mouth: { grid, blendShapes: { Y: shape } } } };
  const checked = validateParameters(file);
  assert.equal(checked.version, 2);
  assert.deepEqual(checked.objects.mouth.blendShapes!.Y, shape);
  assert.deepEqual(validateParameters(JSON.parse(JSON.stringify(checked))), checked);
  invalid(() => validateParameters({ ...file, bindings: [] }), 'UNKNOWN_FIELD');
  invalid(() => validateParameters({ ...file, grids: [], blendShapes: [] }), 'UNKNOWN_FIELD');
  for (const patch of [{ id: 'table' }, { constraints: [limit] }, { mode: 'primary' }, { baseKeyIndex: 1 }]) {
    invalid(() => validateParameters({ ...file, objects: { mouth: { grid: { ...grid, ...patch } } } }), 'UNKNOWN_FIELD');
  }
  const modified = (patch: object, driver = 'Y') =>
    validateParameters({ ...file, objects: { mouth: { grid, blendShapes: { [driver]: { ...shape, ...patch } } } } });
  for (const patch of [{ axes: grid.axes }, { mode: 'blend' }, { baseKeyIndex: 1 }, { keyforms: {} }]) {
    invalid(() => modified(patch), 'UNKNOWN_FIELD');
  }
  invalid(() => modified({ id: 'old' }), 'UNKNOWN_FIELD');
  invalid(() => modified({ parameterId: paramId }), 'UNKNOWN_FIELD');
  invalid(() => modified({}, paramId), 'PARAMETER_KIND');
  invalid(() => modified({ constraints: [{ ...limit, parameterId: 'Y' }] }), 'CONSTRAINT');
  invalid(() => modified({ constraints: [{ ...limit, weights: [0, 1.5, 0] }] }), 'CONSTRAINT');
  invalid(() => modified({ constraints: [limit, limit] }), 'DUPLICATE');
  invalid(() => modified({ deltas: [{ value: 0, pose: 'neutral' }] }), 'DEFAULT');
  invalid(() => modified({ deltas: shape.deltas.toReversed() }), 'ORDER');
  for (const deltas of [[], shape.deltas.slice(0, 1), shape.deltas.slice(1)]) {
    const oneSide = modified({ deltas });
    assert.equal(oneSide.version, 2);
    assert.deepEqual(oneSide.objects.mouth.blendShapes!.Y.deltas, deltas);
    assert.deepEqual(validateParameters(oneSide), oneSide);
  }
});

test('parameter normalization validates intervals including finite span and preserves input', () => {
  const b = binding('drive', 'face');
  const result = validateParameters({ ...params, bindings: [b] });
  assert.deepEqual(result.bindings[0].axes[0], { ...b.axes[0], interpolation: 'linear', outOfRange: 'disable' });
  assert.equal(b.axes[0].interpolation, undefined);
  for (const patch of [{ min: NaN }, { min: 2 }, { max: -3 }, { max: Infinity }, { default: 3 },
    { min: -Number.MAX_VALUE, max: Number.MAX_VALUE }, { repeat: 'yes' }, { id: '' }]) {
    invalid(() => validateParameters({ ...params, parameters: [{ ...params.parameters[0], ...patch }] }));
  }
  invalid(() => validateParameters({ ...params, parameters: [...params.parameters, params.parameters[0]] }), 'DUPLICATE');
});

test('three-axis Cartesian keyforms, default combination and source resolution', () => {
  const axes = params.parameters.map(p => ({ parameterId: p.id, keys: [-1,0] }));
  const keyforms = Object.fromEntries(['0','1'].flatMap(x => ['0','1'].flatMap(y => ['0','1'].map(z => [[x,y,z].join(','), 'move']))));
  const b = { ...binding('three', 'head/forms/face.json'), axes, keyforms };
  const g = group('face', { a: { drawOrder: 1 } });
  const options = { formGroups: new Map([[b.source, g]]) };
  const validate = (patch: object) => validateParameters({ ...params, bindings: [{ ...b, ...patch }] }, options);
  for (const source of [b.source, 'face']) {
    const result = validate({ source, axes: [axes[0], { ...axes[1], interpolation: 'step', outOfRange: 'clamp' }, axes[2]] });
    assert.equal(result.bindings[0].axes[1].interpolation, 'step');
  }
  for (const patch of [{ axes: [] }, { axes: [axes[0], axes[0]] }, { source: 'other/forms/face.json' },
    { source: '../forms/face.json' }, { keyforms: { ...keyforms, '1,1,1': 'absent' } },
    { keyforms: { ...keyforms, '1,1,1': 'toString' } }, { keyforms: { '0,0,0': 'move' } },
    { keyforms: { ...keyforms, '1,2,0': 'move' } }, { keyforms: { ...keyforms, '00,1,0': 'move' } }]) invalid(() => validate(patch));
  for (const patch of [{ keys: [] }, { keys: [0,0] }, { keys: [0,-1] }, { keys: [-3,0] },
    { keys: [0,Infinity] }, { interpolation: 'cubic' }, { outOfRange: 'wrap' }, { parameterId: 'absent' }]) {
    invalid(() => validate({ axes: [{ ...axes[0], ...patch }, axes[1], axes[2]] }));
  }
  const noDefault = axes.map(a => ({ ...a, keys: [-1,1] }));
  invalid(() => validate({ axes: noDefault }), 'DEFAULT');
  invalid(() => validateParameters({ ...params, bindings: [{ ...b, axes: noDefault }] }), 'DEFAULT');
  invalid(() => validate({ axes: noDefault, keyforms: { ...keyforms, '1,0,1': 'rest' } }), 'DEFAULT');
  validate({ axes: noDefault, keyforms: Object.fromEntries(Object.keys(keyforms).map(k => [k, 'rest'])) });
});

test('default slots follow disable, clamp, step, linear and Cartesian blend-base selection', () => {
  const g = group('g', { a: { opacity: 0 } });
  const formGroups = new Map([[g.id, g]]);
  for (const options of [undefined, { formGroups }]) {
    const b = binding('drive', 'g');
    const validate = (patch: object) => validateParameters({ ...params, bindings: [{ ...b, ...patch }] }, options);
    const check = (keys: number[], axis = {}, keyforms = { 0: 'rest', 1: 'move' }) =>
      validate({ keyforms, axes: [{ ...b.axes[0], keys, ...axis }] });
    const moved = { 0: 'move', 1: 'move' };
    for (const keys of [[1,2], [-2,-1]]) {
      check(keys, {}, moved);
      invalid(() => check(keys, { outOfRange: 'clamp' }, moved), 'DEFAULT');
    }
    check([1,2], { outOfRange: 'clamp' });
    check([-2,-1], { outOfRange: 'clamp' }, { 0: 'move', 1: 'rest' });
    check([-1,1], { interpolation: 'step' });
    invalid(() => check([-1,1], { interpolation: 'step' }, { 0: 'move', 1: 'rest' }), 'DEFAULT');
    invalid(() => check([-1,1]), 'DEFAULT');
    check([-1,1], {}, { 0: 'rest', 1: 'rest' });
    check([-1,0], {}, moved);
    const axes = [{ parameterId: paramId, keys: [1,2], outOfRange: 'clamp' }, { parameterId: 'Y', keys: [-1,0,1] }];
    const slots = Object.fromEntries(['0,0','0,1','0,2','1,0','1,1','1,2'].map(s => [s,'move']));
    const blend = { mode: 'blend', axes, keyforms: slots, baseKeyIndex: 2 };
    validate(blend);
    invalid(() => validate({ ...blend, baseKeyIndex: 1 }), 'DEFAULT');
    validate({ ...blend, axes: [{ ...axes[0], outOfRange: 'disable' }, axes[1]] });
    const tiny = params.parameters.slice(0, 2).map(p => ({ parameterId: p.id, keys: [-1e-250,1] }));
    const keyforms = { '0,0': 'rest', '1,0': 'rest', '0,1': 'rest', '1,1': 'move' };
    validate({ axes: tiny, keyforms }); // The product of the two upper-key weights is zero in Float64.
    invalid(() => validate({ axes: tiny, keyforms: { ...keyforms, '0,1': 'move' } }), 'DEFAULT');
  }
});

test('primary ownership is independent per target and channel, across keyforms and color aliases', () => {
  const forms: NodePoseForm[] = [
    { cols: 1, rows: 1, points: corners }, { visible: false }, { opacity: 0 }, { drawOrder: 0 },
    { multiplyColor: [0,0,0] }, { glueIntensity: 0 },
  ];
  const targets = ['a', 'a', 'a', 'a', 'a', 'seam'];
  const groups = forms.map((f, i) => group('g' + i, { [targets[i]]: f }));
  groups.push(group('other', { b: { opacity: .4 } }));
  for (const g of groups) g.poses.second = structuredClone(g.poses.move);
  const bindings = groups.map(g => ({
    ...binding('drive-' + g.id, g.id), axes: [{ parameterId: paramId, keys: [-1,0,1] }],
    keyforms: { 0: 'second', 1: 'rest', 2: 'move' },
  }));
  const formGroups = new Map(groups.map(g => [g.id, g]));
  const options = { formGroups, deformerTree: tree, layers: ['a', { uuid: 'b' }] };
  const validate = (bindings: ParameterBinding[]) => validateParameters({ ...params, bindings }, options);
  validate(bindings);
  for (const [i, f] of forms.entries()) {
    const overlap = i === 4 ? { screenColor: [0,0,0] as [number,number,number] } : f;
    const extra = group('extra', { [targets[i]]: overlap });
    extra.poses.unused = { b: { opacity: 1 } };
    formGroups.set('extra', extra);
    const b = binding('second', 'extra');
    invalid(() => validate([...bindings, b]), 'PRIMARY_CONFLICT');
    validate([...bindings, { ...b, mode: 'blend' }, { ...b, id: 'third', mode: 'blend' }]);
    validate([...bindings.filter((_, j) => j !== i), b]);
  }
});

test('pose channels match the target kind for primary and blend bindings', () => {
  const geometry = { cols: 1, rows: 1, points: corners };
  const rotation = { rotation: { angle: 30 } };
  const appearance: NodePoseForm[] = [{ visible: false }, { opacity: .5 }, { multiplyColor: [1,0,1] }, { screenColor: [0,1,0] }];
  const draw = { drawOrder: 2 }, glue = { glueIntensity: .5 };
  for (const mode of ['primary', 'blend'] as const) {
    function check(node: string, fields: NodePoseForm, layers?: string[]) {
      const g = group('face', { [node]: fields });
      return validateParameters({ ...params, bindings: [{ ...binding('b', g.id), mode }] },
        { formGroups: new Map([[g.id, g]]), deformerTree: tree, layers });
    }
    for (const f of [geometry, rotation, ...appearance, draw]) invalid(() => check('seam', { ...glue, ...f }), 'TARGET_TYPE');
    for (const f of [rotation, draw, glue]) invalid(() => check('grid', f), 'TARGET_TYPE');
    for (const f of [geometry, draw, glue]) invalid(() => check('dial', f), 'TARGET_TYPE');
    for (const f of [rotation, glue]) invalid(() => check('a', f), 'TARGET_TYPE');
    invalid(() => check('missing', draw, ['a', 'b']), 'REFERENCE');
    for (const f of appearance) for (const node of ['grid', 'dial', 'a']) check(node, f);
    check('a', geometry, ['a']);
    check('grid', geometry);
    check('dial', rotation);
    check('seam', glue);
  }
});

test('blend constraints and base key are exclusive to blend bindings', () => {
  const b = { ...binding('blend', 'g'), mode: 'blend' as const, baseKeyIndex: 1,
    constraints: [{ parameterId: 'Y', keys: [-1,0,1], weights: [1.25, .5, 0] }] };
  const validate = (patch: object) => validateParameters({ ...params, bindings: [{ ...b, ...patch }] });
  assert.deepEqual(validate({}).bindings[0].constraints, b.constraints);
  for (const patch of [{ mode: 'primary' }, { baseKeyIndex: -1 }, { baseKeyIndex: 2 }, { baseKeyIndex: .5 }]) invalid(() => validate(patch));
  for (const patch of [{ parameterId: 'missing' }, { keys: [] }, { keys: [0,0,1] }, { weights: [1] },
    { weights: [0,.5,-.01] }, { weights: [1,NaN,0] }, { weights: [1,Infinity,0] }, { keys: [-3,0,1] }, { keys: [-1,0,3] }]) {
    invalid(() => validate({ constraints: [{ ...b.constraints[0], ...patch }] }));
  }
});

const physicsGroup: PhysicsGroupDef = {
  id: 'pendulum', normalization: { position: { minimum: -10, maximum: 10, default: 0 }, angle: { minimum: -30, maximum: 30, default: 0 } },
  inputs: [{ param: paramId, type: 'x', weight: 45 }, { param: 'Y', type: 'x', weight: 55, reflect: true },
    { param: 'Y', type: 'y', weight: 100 }, { param: 'Z', type: 'angle', weight: 100 }],
  vertices: [{ position: [0,0], mobility: 0, delay: .1, acceleration: 1, radius: 1 },
    { position: [0,3], mobility: 1, delay: .2, acceleration: 2, radius: 3 }],
  outputs: [{ param: 'Z', vertexIndex: 1, type: 'angle', scale: -3, weight: 100, reflect: false }],
};
const physicsDoc: PhysicsDocument = { version: 2, kind: 'physics3', groups: [physicsGroup] };
test('physics validates angular outputs and per-type weight budgets and supplies force defaults', () => {
  assert.deepEqual(validatePhysics(physicsDoc, params), { ...physicsDoc, fps: 60, gravity: [0,1], wind: [0,0] });
  // Official Cubism physics3 root anchor vertex[0] uses radius 0; non-root vertices still require radius > 0.
  const zeroAnchor = { ...physicsGroup, vertices: [{ ...physicsGroup.vertices[0], radius: 0 }, physicsGroup.vertices[1]] };
  assert.equal(validatePhysics({ ...physicsDoc, groups: [zeroAnchor] }, params).groups[0].vertices[0].radius, 0);
  invalid(() => validatePhysics({ ...physicsDoc, groups: [{ ...physicsGroup, vertices: [{ ...physicsGroup.vertices[0], radius: -1 }, physicsGroup.vertices[1]] }] }, params), 'RANGE');
  const customized = { ...physicsDoc, fps: 120, gravity: [.1,.8], wind: [.2,0] };
  assert.deepEqual(validatePhysics(customized), customized);
  for (const patch of [{ version: 3 }, { fps: -1 }, { fps: Infinity }, { gravity: [NaN,0] }, { wind: [2] },
    { groups: [physicsGroup, physicsGroup] }]) invalid(() => validatePhysics({ ...physicsDoc, ...patch }));
  const check = (patch: object) => validatePhysics({ ...physicsDoc, groups: [{ ...physicsGroup, ...patch }] }, params);
  const [input] = physicsGroup.inputs, [vertex] = physicsGroup.vertices, [output] = physicsGroup.outputs;
  for (const patch of [{ inputs: [...physicsGroup.inputs, { ...input, weight: .01 }] },
    { vertices: [vertex] }, { normalization: { ...physicsGroup.normalization, angle: { minimum: 1, maximum: 2, default: 0 } } }]) {
    invalid(() => check(patch));
  }
  for (const patch of [{ type: 'scale' }, { weight: -1 }, { weight: 101 }, { param: 'absent' }, { origin: 'mesh' }]) {
    invalid(() => check({ inputs: [{ ...input, ...patch }] }));
  }
  for (const patch of [{ position: [0,Infinity] }, { mobility: -.01 }, { mobility: 1.01 }, { delay: -.1 }, { acceleration: -.1 }, { radius: 0 }]) {
    invalid(() => check({ vertices: [vertex, { ...vertex, ...patch }] }));
  }
  for (const patch of [{ vertexIndex: 0 }, { vertexIndex: 2 }, { vertexIndex: 1.5 }, { type: 'x' }, { type: 'y' },
    { scale: NaN }, { weight: 101 }, { weight: -.1 }, { param: 'absent' }]) {
    invalid(() => check({ outputs: [{ ...output, ...patch }] }));
  }
});

test('physics accepts zero FPS, zero delay, zero acceleration and a zero root while checking non-root radius', () => {
  const vertices = physicsGroup.vertices.map((p, i) => ({ ...p, delay: 0, acceleration: 0, ...(i === 0 ? { radius: 0 } : {}) }));
  const doc = { ...physicsDoc, fps: 0, groups: [{ ...physicsGroup, vertices }] };
  const result = validatePhysics(doc);
  assert.equal(result.fps, 0);
  assert.deepEqual(result.groups[0].vertices, vertices);
  assert.equal(validatePhysics({ ...doc, fps: undefined }).fps, 60);
  for (const i of [0,1]) {
    for (const patch of [{ mobility: -.1 }, { mobility: 1.1 }, { delay: -.1 }, { acceleration: -.1 }, { radius: -.1 },
      ...(i === 1 ? [{ radius: 0 }] : [])]) {
      invalid(() => validatePhysics({ ...doc, groups: [{ ...physicsGroup, vertices: vertices.map((v, j) =>
        j === i ? { ...v, ...patch } : v) }] }), 'RANGE');
    }
  }
});

test('physics normalization supports constant ranges and rejects either overflowing half-span', () => {
  for (const field of ['position', 'angle']) {
    const check = (range: object) => validatePhysics({ ...physicsDoc, groups: [{ ...physicsGroup,
      normalization: { ...physicsGroup.normalization, [field]: range } }] });
    check({ minimum: 7, maximum: 7, default: 7 });
    for (const value of [-1e308,1e308]) invalid(() => check({ minimum: -1e308, maximum: 1e308, default: value }), 'NUMBER');
  }
});

test('VTube settings preserve forward and reversed output ranges and verify registered outputs', () => {
  const setting: VTubeParameterSetting = {
    Folder: 'face', Name: 'yaw', Input: 'FaceAngleX', InputRangeLower: -30, InputRangeUpper: 30,
    OutputLive2D: paramId, OutputRangeLower: -2, OutputRangeUpper: 2, ClampInput: true, ClampOutput: false,
    UseBlinking: false, UseBreathing: false, Smoothing: 0, Minimized: false,
  };
  const doc = { Version: '1', Name: 'demo', ParameterSettings: [setting, { ...setting, OutputRangeLower: 2, OutputRangeUpper: -2 }] };
  assert.deepEqual(validateVTube(doc, params), doc);
  const native = { ...doc, Hotkeys: [{ Name: 'Smile', Steps: [1,2] }], FileReferences: { Model: 'demo.moc3' }, ModelSaveMetadata: null };
  const roundTrip = validateVTube(native, params);
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip)), native);
  assert.notEqual(roundTrip.Hotkeys, native.Hotkeys);
  for (const field of ['Version','Name']) invalid(() => validateVTube({ ...native, [field]: 1 }), 'TYPE');
  invalid(() => validateVTube({ ParameterSettings: {} }), 'TYPE');
  validateVTube({ ParameterSettings: [{ ...setting, InputRangeLower: 30, InputRangeUpper: -30, OutputRangeUpper: -2 }] });
  for (const patch of [{ InputRangeUpper: -30 }, { InputRangeLower: -1e308, InputRangeUpper: 1e308 },
    { OutputRangeLower: 1e308, OutputRangeUpper: -1e308 }, { Hotkeys: [] }]) {
    invalid(() => validateVTube({ ParameterSettings: [{ ...setting, ...patch }] }));
  }
  for (const patch of [{ Input: ' ' }, { OutputLive2D: '' }, { OutputLive2D: 'absent' }, { Smoothing: -1 }, { Smoothing: Infinity },
    { InputRangeLower: NaN }, { InputRangeUpper: Infinity }, { OutputRangeLower: NaN }, { OutputRangeUpper: NaN }, { ClampInput: 1 }]) {
    invalid(() => validateVTube({ ParameterSettings: [{ ...setting, ...patch }] }, params));
  }
});

test('validators clone only own enumerable fields and dense indexed array elements', () => {
  const hidden = Object.defineProperty({ ...tree }, 'version', { enumerable: false });
  invalid(() => validateDeformerTree(hidden), 'REQUIRED', '$.version');
  const overrides = Object.defineProperty({ a: {} }, 'grid', { value: {}, enumerable: false });
  const doc = Object.defineProperty({ ...tree, layerOverrides: overrides }, 'unknown', { value: 1, enumerable: false });
  assert.deepEqual(validateDeformerTree(doc).layerOverrides, { a: {} });
  const pivot = [2,3], deformers = [{ id: 'dial', kind: 'rotation', parent: null, pivot }];
  for (const array of [pivot, deformers]) {
    Object.defineProperty(array, Symbol.iterator, { value: () => { throw Error('unexpected iterator'); } });
  }
  const result = validateDeformerTree({ ...tree, deformers });
  assert.deepEqual(result.deformers[0], { id: 'dial', kind: 'rotation', parent: null, pivot: [2,3] });
  for (const array of [pivot, deformers]) {
    const item = array[0];
    delete array[0];
    Object.setPrototypeOf(array, Object.assign(Object.create(Array.prototype), { 0: item }));
    invalid(() => validateDeformerTree({ ...tree, deformers }), 'REQUIRED');
    Object.defineProperty(array, 0, { value: item, configurable: true });
  }
});

test('round-2 edge regressions: exact triangle resampling, inverse root disambiguation, scaled far tolerance, bare-id ambiguity, glue finite check, weight sum, JSON metadata', () => {
  // 1. Triangle exact resampling catches crossed diagonal even when original corners match.
  assert.throws(() => resampleGrid([[0,0],[1,0],[0,1],[2,1]], 1, 1, 2, 1, { quad: false, exact: true }), RangeError);
  // 2. Inverse warp keeps nearby distinct roots separate and rejects equidistant initialUV ties.
  const folded: [number, number][] = [[0,0],[1,0],[0,0],[0,1],[1,1],[0,1]];
  assert.throws(() => inverseWarpPoint([0,0,1,1], folded, 2, 1, 0.9999995, 0.25), /Ambiguous/);
  assert.throws(() => inverseWarpPoint([0,0,1,1], folded, 2, 1, 0.5, 0.25, { initialUV: [0.5, 0.25] }), /equidistant/);
  const picked = inverseWarpPoint([0,0,1,1], folded, 2, 1, 0.5, 0.25, { initialUV: [0.2, 0.25] });
  assert.ok(Math.abs(picked[0] - 0.25) < 1e-7 && Math.abs(picked[1] - 0.25) < 1e-7);
  // 3. Far-exterior non-identity affine inverse accepts float64-scaled residual.
  const sheared: [number, number][] = [[0,0],[10,3],[6,7],[16,10]];
  const farWorld = warpPointUV(sheared, 1, 1, 1e8, 0.3, true);
  const farRest = inverseWarpPoint([0,0,1,1], sheared, 1, 1, farWorld[0], farWorld[1], { quad: true });
  assert.ok(Math.abs(farRest[0] - 1e8) < 1e-3 && Math.abs(farRest[1] - 0.3) < 1e-5);
  // 4. Bare form group ID rejects ambiguity even when a direct key matches.
  const g1 = group('face', { a: { opacity: 0.5 } }), g2 = group('face', { a: { opacity: 0.2 } });
  invalid(() => validateParameters(
    { ...params, bindings: [binding('drive', 'face')] },
    { formGroups: new Map([['face', g1], ['head/forms/face.json', g2]]) },
  ), 'REFERENCE');
  // 5. evaluateGlues validates finite coordinates on all enabled/visible drawables even with empty glue list.
  const badMesh = {
    id: 'bad',
    ...buildRegularMeshTopology(1, 1),
    positions: new Float32Array([NaN, 0, 1, 0, 0, 1, 1, 1]),
    enabled: true,
    visible: true,
    opacity: 1,
    drawOrder: 0,
    multiplyColor: [1,1,1] as [number,number,number],
    screenColor: [0,0,0] as [number,number,number],
    blendMode: 'normal' as const,
    doubleSided: false,
    textureRepeat: false,
  };
  assert.throws(() => evaluateGlues(new Map([['bad', badMesh]]), []), RangeError);
  // 6. Physics input weights summing analytically to 100 pass regardless of float accumulation order.
  const exact100 = [{ param: paramId, type: 'x' as const, weight: 99.9 },
    ...Array.from({ length: 10 }, () => ({ param: 'Y', type: 'x' as const, weight: 0.01 }))];
  assert.equal(validatePhysics({ ...physicsDoc, groups: [{ ...physicsGroup, inputs: exact100 }] }, params).groups[0].inputs.length, 11);
  // 7. VTube metadata passthrough rejects non-JSON leaf values (BigInt, NaN, undefined, symbol).
  for (const badMeta of [{ count: 1n }, { bad: NaN }, { bad: Infinity }, { bad: undefined }]) {
    invalid(() => validateVTube({ ParameterSettings: [], Metadata: badMeta }));
  }
  // 8. Round-3 regressions: algebraic exact resampling, tight root separation & singular root rejection, enabled+hidden glue finite check, layers-only target type check.
  assert.throws(() => resampleGrid([[0,0],[1,0],[0,1],[1.000096,1]], 1, 1, 2, 4, { quad: false, exact: true }), RangeError);
  assert.doesNotThrow(() => resampleGrid([[0,0],[1,0],[0,1],[2,1]], 1, 1, 2, 2, { quad: false, exact: true }));
  assert.throws(() => inverseWarpPoint([0,0,1,1], folded, 2, 1, 0.999999995, 0.25), /Ambiguous/);
  const exactLeft = inverseWarpPoint([0,0,1,1], folded, 2, 1, 0.999999985, 0.25, { initialUV: [0.4999999925, 0.25] });
  assert.ok(Math.abs(exactLeft[0] - 0.4999999925) < 1e-10);
  const singular: [number, number][] = [[0,0],[1,0],[1,0],[2,1]];
  assert.throws(() => inverseWarpPoint([0,0,1,1], singular, 1, 1, 1, 0.25, { domain: 'interior', tolerance: 1e-9, initialUV: [0.501, 0.499] }), RangeError);
  // Closed-form bilinear solve handles both fold-adjacent nonsingular roots and asymmetric singular caustics, plus 4K canvas seams.
  const nearFold = inverseWarpPoint([0,0,1,1], singular, 1, 1, 1, 0.249999999, { domain: 'interior', initialUV: [0.5000316227765934, 0.49996837722340665] });
  assert.ok(Math.abs(nearFold[0] - 0.5000316227765934) < 1e-8);
  const asymSingular: [number, number][] = [[0,0],[1,0],[2,0],[3,1]];
  assert.throws(() => inverseWarpPoint([0,0,1,1], asymSingular, 1, 1, 1, 0.125, { domain: 'interior', tolerance: 1e-9, initialUV: [0.5, 0.25] }), RangeError);
  const bigRest = buildRestLattice([3000, 3000, 3020, 3010], 2, 1);
  const bigWorld = warpPointUV(bigRest, 2, 1, 0.5, 0.31, true);
  const bigBack = inverseWarpPoint([0,0,1,1], bigRest, 2, 1, bigWorld[0], bigWorld[1], { domain: 'interior' });
  assert.ok(Math.abs(bigBack[0] - 0.5) < 1e-10 && Math.abs(bigBack[1] - 0.31) < 1e-10);
  assert.throws(() => evaluateGlues(new Map([['bad', { ...badMesh, visible: false }]]), []), RangeError);
  invalid(() => validateParameters(
    { ...params, bindings: [binding('rot', 'badRot')] },
    { formGroups: new Map([['badRot', group('badRot', { mesh: { rotation: { angle: 30 } } })]]), layers: ['mesh'] },
  ), 'TARGET_TYPE');

  // 9. IEEE-754 boundary rounding (u < 1 where u * cols === cols) never reads out of bounds or emits NaN,
  // and sparse flat pose.points never accept inherited Array.prototype elements.
  const uNearOne = 1 - Number.EPSILON / 2;
  const twoByTwo = buildRestLattice([0, 0, 100, 200], 2, 2);
  const nearEdge = warpPoints(twoByTwo, 2, 2, new Float64Array([uNearOne, uNearOne]), true);
  assert.ok(Number.isFinite(nearEdge[0]) && Number.isFinite(nearEdge[1]));
  assert.ok(Math.abs(nearEdge[0] - 100) < 1e-4 && Math.abs(nearEdge[1] - 200) < 1e-4);
  const sparseFlat: number[] = new Array(8);
  sparseFlat[0] = 0; sparseFlat[2] = 1; sparseFlat[3] = 0; sparseFlat[4] = 0; sparseFlat[5] = 1; sparseFlat[6] = 1; sparseFlat[7] = 1;
  Object.defineProperty(Array.prototype, 1, { value: 0, configurable: true });
  try {
    invalid(() => validateFormGroup(group('sparse', { a: { cols: 1, rows: 1, points: sparseFlat } })), 'REQUIRED', '$.poses["move"]["a"].points[1]');
  } finally {
    delete (Array.prototype as any)[1];
  }
});
