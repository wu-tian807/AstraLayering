import {
  BODY_AXIS_LIMIT,
  bodyKeyformAt,
  bodyNodes,
  bodyParentPoint,
  bodyReparent,
  checkBodyWarpGeometry,
  dragKeyform,
  evaluateBodyPoints,
  lattice,
  validateBodyNineAxis,
  warpPoint,
} from '../shared/body-nine-axis-model.js';

const pairs = a => Array.from({ length: a.length / 2 }, (_, i) => [a[i * 2], a[i * 2 + 1]]);
const number = (v, name) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw Error(name + ' 须为有限数字');
  return v;
};
const vector = (v, name) => {
  if (!Array.isArray(v) || v.length !== 2) throw Error(name + ' 须为两个数字');
  return v.map(q => number(q, name));
};

function grid(id, bbox, cols = 2, rows = 2) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) {
    throw Error(id + '：bbox 须为 [x0,y0,x1,y1]');
  }
  if (![cols, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 32)) throw Error(id + '：cols、rows 须为 1 至 32');
  const n = { id, bbox, cols, rows };
  return { ...n, interpolation: 'smooth', keyforms: { '0': pairs(lattice(n)) } };
}

export function bodyFormKey(x = 0, y = 0, z = 0, lean = 0) {
  if (lean !== 0) {
    if (x || y || z) throw Error('身体前倾关键形须单独编辑，不支持与 X、Y、Z 组合');
    return ['keyformsLean', String(lean)];
  }
  const nonZero = [x !== 0, y !== 0, z !== 0].filter(Boolean).length;
  if (nonZero === 3) throw Error('身体九轴不支持直接编辑三轴同时非零的关键形，请分别编辑单轴或两轴组合');
  if (!y && !z) return ['keyforms', String(x)];
  if (!x && !z) return ['keyformsY', String(y)];
  if (!x && !y) return ['keyformsZ', String(z)];
  if (!z) return ['keyformsXY', `${x},${y}`];
  if (!y) return ['keyformsXZ', `${x},${z}`];
  return ['keyformsYZ', `${y},${z}`];
}

export function initializeBodyKeyforms(node, poses) {
  const missing = [];
  for (const [x, y, z, lean = 0] of poses) {
    const [field, key] = bodyFormKey(x, y, z, lean);
    if (!node[field]?.[key]) missing.push([field, key, pairs(bodyKeyformAt(node, x, y, z, lean))]);
  }
  for (const [field, key, points] of missing) {
    node[field] ??= {};
    node[field][key] = points;
  }
}

export function initializeBodyEditKeyform(doc, node, x = 0, y = 0, z = 0, lean = 0) {
  number(x, 'x'); number(y, 'y'); number(z, 'z'); number(lean, 'lean');
  if (lean !== 0 && (x || y || z)) throw Error('身体前倾关键形须单独编辑，不支持与 X、Y、Z 组合');
  const ends = (paramId, value) => {
    if (!value) return [];
    const param = doc.parameters?.find(p => p.id === paramId);
    const base = param ? [param.min ?? -BODY_AXIS_LIMIT, 0, param.max ?? BODY_AXIS_LIMIT, ...(param.keys ?? [])] : [-BODY_AXIS_LIMIT, 0, BODY_AXIS_LIMIT];
    const keys = [...base, value].filter(Number.isFinite);
    return [...new Set([Math.min(...keys), Math.max(...keys)])].filter(k => k !== 0);
  };
  if (lean !== 0) {
    const L = ends('ParamBodyDistance', lean);
    initializeBodyKeyforms(node, [...L.map(d => [0, 0, 0, d]), [0, 0, 0, lean]]);
    return bodyFormKey(0, 0, 0, lean);
  }
  const X = ends('ParamBodyAngleX', x);
  const Y = ends('ParamBodyAngleY', y);
  const Z = ends('ParamBodyAngleZ', z);
  const poses = [
    ...X.map(a => [a, 0, 0, 0]),
    ...Y.map(b => [0, b, 0, 0]),
    ...Z.map(c => [0, 0, c, 0]),
    ...(x ? [[x, 0, 0, 0]] : []),
    ...(y ? [[0, y, 0, 0]] : []),
    ...(z ? [[0, 0, z, 0]] : []),
    ...(x && y ? [...X.flatMap(a => Y.map(b => [a, b, 0, 0])), [x, y, 0, 0]] : []),
    ...(x && z ? [...X.flatMap(a => Z.map(c => [a, 0, c, 0])), [x, 0, z, 0]] : []),
    ...(y && z ? [...Y.flatMap(b => Z.map(c => [0, b, c, 0])), [0, y, z, 0]] : []),
  ];
  initializeBodyKeyforms(node, poses);
  return bodyFormKey(x, y, z);
}

function mirrorBody(doc, op, get, check) {
  if (!Array.isArray(op.targets) || !op.targets.length) throw Error('mirror 需要 targets');
  const center = number(doc.axis, '中轴');
  const axisMode = op.axis ?? 'x';
  if (!['x', 'z', 'lean'].includes(axisMode)) throw Error('mirror.axis 须为 x、z 或 lean');
  const y = axisMode === 'lean' ? 0 : number(op.y ?? 0, 'y');
  const otherZ = axisMode === 'x' ? number(op.z ?? 0, 'z') : 0;
  if (axisMode === 'x' && y && otherZ) throw Error('mirror 不支持同时指定非零 y 和 z');
  if (axisMode === 'lean' && (op.x || op.y || op.z)) throw Error('mirror.axis=lean 不支持同时指定 x、y、z');
  const angle = axisMode === 'x'
    ? (op.x === undefined ? undefined : Math.abs(number(op.x, 'x')))
    : axisMode === 'z'
      ? (op.z === undefined ? undefined : Math.abs(number(op.z, 'z')))
      : (op.lean === undefined ? undefined : number(op.lean, 'lean'));
  if (angle === 0) throw Error(`mirror 需要非零 ${axisMode}`);
  const source = structuredClone(doc), byId = new Map(bodyNodes(source).map(n => [n.id, n]));
  const depth = node => {
    const seen = new Set();
    for (let parent = node.parent; parent; parent = get(parent).parent) {
      if (seen.has(parent)) throw Error('变形器父子关系存在循环');
      seen.add(parent);
    }
    return seen.size;
  };
  const targets = [...new Set(op.targets)].map(get).sort((a, b) => depth(a) - depth(b));
  for (const n of targets) {
    const paired = n.mirror ?? n.id.replace(/(^|[/_.:-])(left|right)(?=$|[/_.:-])/g,
      (_, lead, side) => lead + (side === 'left' ? 'right' : 'left'));
    const pair = byId.get(paired) ?? byId.get(n.id);
    let sourceAngles;
    if (axisMode === 'lean') {
      sourceAngles = angle !== undefined
        ? [angle]
        : Object.keys(pair.keyformsLean ?? {}).map(Number).filter(v => Number.isFinite(v) && v !== 0);
      if (!sourceAngles.length) throw Error(`${n.id}：没有可镜像的前倾关键形，请指定 lean`);
      for (const lean of sourceAngles) {
        check?.(doc, n, pair, 0, 0, 0, lean);
        const localSrc = bodyKeyformAt(pair, 0, 0, 0, lean);
        const [field, key] = bodyFormKey(0, 0, 0, lean);
        initializeBodyKeyforms(n, [[0, 0, 0, lean]]);
        n[field][key] = n.keyforms['0'].map(([px, py]) => {
          const local = warpPoint(pair, localSrc, 2 * center - px, py);
          const [mx, my] = bodyParentPoint(source, pair, 0, 0, 0, ...local, false, lean);
          return bodyParentPoint(doc, n, 0, 0, 0, 2 * center - mx, my, true, lean);
        });
      }
      continue;
    }
    if (angle !== undefined) {
      sourceAngles = [-angle];
    } else if (axisMode === 'x') {
      const forms = y ? pair.keyformsXY : otherZ ? pair.keyformsXZ : pair.keyforms;
      sourceAngles = Object.keys(forms ?? {})
        .map(key => key.split(',').map(Number))
        .filter(([a, b = 0]) => a < 0 && (y ? b === y : otherZ ? b === otherZ : true))
        .map(([a]) => a);
    } else {
      const forms = y ? pair.keyformsYZ : pair.keyformsZ;
      sourceAngles = Object.keys(forms ?? {})
        .map(key => key.split(',').map(Number))
        .filter(parts => y ? (parts[0] === y && parts[1] < 0) : parts[0] < 0)
        .map(parts => y ? parts[1] : parts[0]);
    }
    if (!sourceAngles.length) throw Error(`${n.id}：没有对应的负向 ${axisMode.toUpperCase()} 关键形，请指定 ${axisMode}`);
    for (const neg of sourceAngles) {
      const srcPose = axisMode === 'x' ? [neg, y, otherZ] : [0, y, neg];
      const dstPose = axisMode === 'x' ? [-neg, y, otherZ] : [0, y, -neg];
      check?.(doc, n, pair, dstPose[0], dstPose[1], dstPose[2], 0);
      const localSrc = bodyKeyformAt(pair, ...srcPose);
      const [field, key] = bodyFormKey(...dstPose);
      const seed = [];
      if (dstPose[0]) seed.push([dstPose[0], 0, 0]);
      if (dstPose[1]) seed.push([0, dstPose[1], 0]);
      if (dstPose[2]) seed.push([0, 0, dstPose[2]]);
      seed.push(dstPose);
      initializeBodyKeyforms(n, seed);
      n[field][key] = n.keyforms['0'].map(([px, py]) => {
        const local = warpPoint(pair, localSrc, 2 * center - px, py);
        const [mx, my] = bodyParentPoint(source, pair, srcPose[0], srcPose[1], srcPose[2], ...local);
        return bodyParentPoint(doc, n, dstPose[0], dstPose[1], dstPose[2], 2 * center - mx, my, true);
      });
    }
  }
}

function collectPoses(n) {
  const poses = [];
  for (const k of Object.keys(n.keyforms ?? {})) poses.push([Number(k), 0, 0, 0]);
  for (const k of Object.keys(n.keyformsY ?? {})) poses.push([0, Number(k), 0, 0]);
  for (const k of Object.keys(n.keyformsZ ?? {})) poses.push([0, 0, Number(k), 0]);
  for (const k of Object.keys(n.keyformsLean ?? {})) poses.push([0, 0, 0, Number(k)]);
  for (const k of Object.keys(n.keyformsXY ?? {})) { const [a, b] = k.split(',').map(Number); poses.push([a, b, 0, 0]); }
  for (const k of Object.keys(n.keyformsXZ ?? {})) { const [a, b] = k.split(',').map(Number); poses.push([a, 0, b, 0]); }
  for (const k of Object.keys(n.keyformsYZ ?? {})) { const [a, b] = k.split(',').map(Number); poses.push([0, a, b, 0]); }
  return poses;
}

export function editBodyNineAxis(document, operations, checkMirror) {
  if (!Array.isArray(operations) || !operations.length) throw Error('operations 须为非空数组');
  const doc = structuredClone(document);
  const get = id => {
    const n = bodyNodes(doc).find(q => q.id === id);
    if (!n) throw Error('部件或变形器不存在：' + id);
    return n;
  };
  for (const op of operations) {
    if (!op || typeof op !== 'object') throw Error('编辑操作须为对象');
    if (op.action === 'add_part') {
      const p = op.part;
      if (!p || typeof p.id !== 'string' || !p.id || bodyNodes(doc).some(n => n.id === p.id)) throw Error('新部件 id 无效或重复');
      const n = {
        ...grid(p.id, p.bbox, p.cols ?? 4, p.rows ?? 4),
        textureBounds: [p.bbox[0], p.bbox[1], p.bbox[2] - p.bbox[0], p.bbox[3] - p.bbox[1]],
        ...p,
        level: p.level ?? 'body',
      };
      if (op.before !== undefined || op.after !== undefined) throw Error('绘制顺序由已保存的 KRA 决定，请在 Krita 调整图层');
      doc.parts.push(n);
    } else if (op.action === 'create_warp') {
      if (typeof op.id !== 'string' || !op.id || bodyNodes(doc).some(n => n.id === op.id)) throw Error('新变形器 id 无效或重复');
      const targets = op.targets ?? [];
      const children = targets.map(get);
      const all = children.flatMap(n => collectPoses(n).flatMap(([x, y, z, lean]) => pairs(evaluateBodyPoints(doc, n, x, y, z, 1, lean))));
      const bbox = op.bbox ?? (all.length
        ? [Math.min(...all.map(q => q[0])) - 8, Math.min(...all.map(q => q[1])) - 8, Math.max(...all.map(q => q[0])) + 8, Math.max(...all.map(q => q[1])) + 8]
        : undefined);
      const n = {
        ...grid(op.id, bbox, op.cols, op.rows),
        level: op.level ?? children[0]?.level ?? 'body',
        ...(op.name ? { name: op.name } : {}),
      };
      if (op.parent) n.parent = op.parent;
      doc.deformers.push(n);
      bodyReparent(doc, targets, n.id);
    } else if (op.action === 'reparent') {
      bodyReparent(doc, op.targets, op.parent ?? undefined);
    } else if (op.action === 'remove_warp') {
      const n = doc.deformers.find(d => d.id === op.id);
      if (!n) throw Error('变形器不存在：' + op.id);
      bodyReparent(doc, bodyNodes(doc).filter(q => q.parent === n.id).map(q => q.id), n.parent);
      doc.deformers = doc.deformers.filter(d => d.id !== op.id);
      for (const q of bodyNodes(doc)) if (q.mirror === n.id) delete q.mirror;
    } else if (op.action === 'mirror_pair') {
      if (!Array.isArray(op.targets) || op.targets.length !== 2 || op.targets[0] === op.targets[1]) throw Error('mirror_pair 需要两个不同节点');
      const [a, b] = op.targets.map(get);
      for (const n of [a, b]) if (n.mirror && get(n.mirror).mirror === n.id) delete get(n.mirror).mirror;
      a.mirror = b.id; b.mirror = a.id;
    } else if (op.action === 'mirror') {
      mirrorBody(doc, op, get, checkMirror);
    } else if (op.action === 'interpolation') {
      const n = get(op.id);
      if (op.spatial !== undefined) n.interpolation = op.spatial;
    } else if (op.action === 'clip') {
      const n = doc.parts.find(p => p.id === op.id);
      if (!n) throw Error('裁切对象须为贴图部件');
      if (op.by === null) delete n.clip;
      else n.clip = { by: op.by, ...(op.invert ? { invert: true } : {}) };
    } else if (['points', 'drag', 'transform'].includes(op.action)) {
      const n = get(op.id);
      const x = op.x ?? 0, y = op.y ?? 0, z = op.z ?? 0, lean = op.lean ?? 0;
      const [field, key] = initializeBodyEditKeyform(doc, n, x, y, z, lean);
      let points = pairs(evaluateBodyPoints(doc, n, x, y, z, 1, lean));
      if (op.action === 'points') {
        if (!Array.isArray(op.points) || !op.points.length) throw Error('points 须为非空的 {row,col,to} 数组');
        for (const q of op.points) {
          if (!Number.isInteger(q.row) || !Number.isInteger(q.col) || q.row < 0 || q.row > n.rows || q.col < 0 || q.col > n.cols) {
            throw Error(n.id + '：控制点行列越界');
          }
          points[q.row * (n.cols + 1) + q.col] = vector(q.to, 'to');
        }
      } else if (op.action === 'drag') {
        if (!Number.isInteger(op.row) || !Number.isInteger(op.col) || op.row < 0 || op.row > n.rows || op.col < 0 || op.col > n.cols) {
          throw Error(n.id + '：控制点行列越界');
        }
        const delta = vector(op.delta, 'delta'), radius = number(op.radius ?? 0, 'radius');
        if (radius < 0) throw Error('radius 不能为负数');
        points = dragKeyform(points, op.row * (n.cols + 1) + op.col, ...delta, radius);
      } else {
        const delta = vector(op.translate ?? [0, 0], 'translate');
        const scale = vector(op.scale ?? [1, 1], 'scale');
        if (scale.some(v => v <= 0)) throw Error('scale 须为正数');
        const shear = vector(op.shear ?? [0, 0], 'shear');
        const rotateDeg = number(op.rotate ?? 0, 'rotate');
        const rad = rotateDeg * Math.PI / 180;
        const cos = Math.cos(rad), sin = Math.sin(rad);
        const origin = op.origin
          ? vector(op.origin, 'origin')
          : [
              (Math.min(...points.map(q => q[0])) + Math.max(...points.map(q => q[0]))) / 2,
              (Math.min(...points.map(q => q[1])) + Math.max(...points.map(q => q[1]))) / 2,
            ];
        points = points.map(([px, py]) => {
          const sx = (px - origin[0]) * scale[0];
          const sy = (py - origin[1]) * scale[1];
          const hx = sx + shear[0] * sy;
          const hy = sy + shear[1] * sx;
          const rx = cos * hx - sin * hy;
          const ry = sin * hx + cos * hy;
          return [origin[0] + rx + delta[0], origin[1] + ry + delta[1]];
        });
      }
      n[field][key] = points.map(([px, py]) => bodyParentPoint(doc, n, x, y, z, px, py, true, lean));
    } else {
      throw Error('未知身体九轴编辑操作：' + op.action);
    }
  }
  validateBodyNineAxis(doc);
  for (const n of bodyNodes(doc)) checkBodyWarpGeometry(n);
  return doc;
}
