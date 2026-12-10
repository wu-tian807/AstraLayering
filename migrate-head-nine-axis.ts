#!/usr/bin/env node
/**
 * 批量迁移旧版头部九轴任务（deformers.json v1/v2 + physics.json + coupling.json）
 * 为新版 Cubism Core 原生 5 文件原语格式（nine-axis/step14_head-cubism-v3/）：
 *   character.kra + deformers.json (v3) + forms/*.json + parameters.json + physics.json (physics3 v2) + vtube.json
 *
 * 用法：
 *   node migrate-head-nine-axis.ts .run/black-pink-doll
 *   node migrate-head-nine-axis.ts --all --dir .run
 *   node migrate-head-nine-axis.ts --all --in-place
 *   node migrate-head-nine-axis.ts .run/task-a --out .run/task-a-v3 --krita /Applications/krita.app/Contents/MacOS/krita
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createKritaRigExporter, parseKraCatalog } from './web/rig-materials.ts';
import {
  buildRestLattice,
  createPhysicsRuntime,
  type Bbox,
  type DeformerTreeDocument,
  type FormGroupDocument,
  type ParameterBinding,
  type ParameterDocument,
  type PhysicsDocument,
  type StepSnapshot,
  type VTubeDocument,
} from './.agents/skills/live2d-maker/shared/deformer/index.js';
import { saveStepSnapshot } from './.agents/skills/live2d-maker/shared/deformer/snapshot.js';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));
const SHARED_DIR = join(REPO_ROOT, '.agents/skills/live2d-maker/shared');
const OUTPUT_STEP_DIR = 'nine-axis/step14_head-cubism-v3';
const LEGACY_HEAD_STEPS = [
  'step12_head-roll',
  'step11_head-corners',
  'step10_head-y',
  'step09_head-accessories',
  'step08_hair',
  'step07_jaw-line',
  'step06_head-x',
];

const HELP = [
  'migrate-head-nine-axis.ts — 将旧版头部九轴任务批量迁移至新版 Cubism 原生原语格式',
  '',
  '用法：',
  '  node migrate-head-nine-axis.ts <任务目录> [更多任务目录...]',
  '  node migrate-head-nine-axis.ts --all [--dir <运行根目录，默认 .run>]',
  '',
  '选项：',
  '  --all             扫描运行根目录下所有含旧版头部九轴产物的任务目录并批量迁移',
  '  --dir <目录>      配合 --all 使用的运行根目录（默认：./.run）',
  '  --out <目录>      仅迁移单个任务时指定输出目录（默认写入同级 <任务名>-cubism-v3）',
  '  --suffix <后缀>   副本模式目录后缀（默认：-cubism-v3）',
  '  --in-place        直接写入原任务目录下的 nine-axis/step14_head-cubism-v3（不删除旧步骤）',
  '  --force           目标已存在迁移结果时强制覆盖',
  '  --krita <路径>    无纹理缓存清单时用于导出裁剪图层边界的 Krita 可执行文件路径',
  '  -h, --help        显示本帮助',
].join('\n');

type LegacyHelpers = {
  createPointDeformer: (doc: any, x: number, y: number) => (node: any, pts: Float32Array) => Float32Array;
  validateHeadNineAxis: (raw: any) => any;
  PhysicsSimulation: new (phy: any, doc: any) => any;
  createPhysicsEvaluator: (doc: any, phy: any, signals: Record<string, any>) => { apply: (partId: string, pts: Float32Array, neutral: any) => Float32Array };
  jointChannel: symbol;
  verticalChannel: symbol;
  squashChannel: symbol;
};

let legacyHelpersPromise: Promise<LegacyHelpers> | null = null;

async function loadLegacyHelpers(): Promise<LegacyHelpers> {
  if (!legacyHelpersPromise) {
    legacyHelpersPromise = (async () => {
      const toDataUrl = (js: string) => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
      const [warpJs, modelJs, physicsJs] = await Promise.all([
        readFile(join(SHARED_DIR, 'nine-axis-warp.js'), 'utf8'),
        readFile(join(SHARED_DIR, 'nine-axis-model.js'), 'utf8'),
        readFile(join(SHARED_DIR, 'physics.js'), 'utf8'),
      ]);
      const oldModelUrl = toDataUrl(modelJs.replace('./nine-axis-warp.js', toDataUrl(warpJs)));
      const oldModel = await import(oldModelUrl);
      const oldPhysics = await import(toDataUrl(
        physicsJs.replace('./nine-axis-model.js', oldModelUrl) +
        '\nexport { jointChannel, verticalChannel, squashChannel };',
      ));
      return {
        createPointDeformer: oldModel.createPointDeformer,
        validateHeadNineAxis: oldModel.validateHeadNineAxis,
        PhysicsSimulation: oldPhysics.PhysicsSimulation,
        createPhysicsEvaluator: oldPhysics.createPhysicsEvaluator,
        jointChannel: oldPhysics.jointChannel,
        verticalChannel: oldPhysics.verticalChannel,
        squashChannel: oldPhysics.squashChannel,
      };
    })();
  }
  return legacyHelpersPromise;
}

const normalizeUuid = (v: string) => v.replace(/[{}]/g, '').toLowerCase();

async function readJsonIfExists<T = any>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (err: any) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function sampled(bbox: Bbox, cols: number, rows: number, transform: (rest: Float32Array) => Float32Array, keepGrid = false) {
  const rest = buildRestLattice(bbox, cols, rows);
  const flat = transform(rest);
  const points = Array.from(flat, n => Math.round(n * 1000) / 1000);
  if (!keepGrid && points.every((n, i) => Math.abs(n - rest[i]) < 0.001)) return undefined;
  return { cols, rows, points };
}

async function findLegacyDeformers(srcRoot: string): Promise<{ step: string; raw: any } | null> {
  for (const step of LEGACY_HEAD_STEPS) {
    const raw = await readJsonIfExists(join(srcRoot, 'nine-axis', step, 'deformers.json'));
    if (raw && raw.version !== 3 && raw.kind !== 'deformer-tree') {
      return { step, raw };
    }
  }
  return null;
}

async function resolveArtworkBounds(
  kraSrc: string,
  kraBytes: Buffer,
  parsedLayers: ReturnType<typeof parseKraCatalog>['layers'],
  cacheRoots: string[],
  kritaPath?: string,
): Promise<{ digest: string; bounds: Map<string, Bbox> }> {
  const digest = createHash('sha256').update(kraBytes).digest('hex');
  const bounds = new Map<string, Bbox>();
  for (const root of cacheRoots) {
    for (const version of [2, 1]) {
      const manifest = await readJsonIfExists(join(root, '.cache/rig-preview', `v${version}-${digest}`, 'manifest.json'));
      if (!manifest || manifest.kraHash !== digest || !Array.isArray(manifest.layers)) continue;
      for (const row of manifest.layers) {
        if (row?.uuid && Array.isArray(row.bbox)) bounds.set(row.uuid, row.bbox as Bbox);
      }
      if (bounds.size) return { digest, bounds };
    }
  }
  const scratch = await mkdtemp(join(tmpdir(), 'migrate-head-native-'));
  try {
    const resolvedKrita = kritaPath
      || process.env.KRITA_PATH
      || (process.platform === 'darwin' ? '/Applications/krita.app/Contents/MacOS/krita' : 'krita');
    const exporter = createKritaRigExporter(scratch, () => resolvedKrita, () => {});
    const native = await exporter(kraSrc, scratch, parsedLayers);
    for (const row of native) bounds.set(row.uuid, row.bbox);
    return { digest, bounds };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export type MigrateTaskOptions = {
  srcRoot: string;
  dstRoot: string;
  force?: boolean;
  krita?: string;
};

export type MigrateTaskResult = {
  status: 'migrated' | 'skipped';
  reason?: string;
  srcRoot: string;
  dstRoot: string;
  sourceStep?: string;
  destination?: string;
  deformers?: number;
  boundLayers?: number;
  clipOverrides?: number;
  parameters?: number;
  bindings?: number;
  physicsGroups?: number;
  vtubeSettings?: number;
};

export async function migrateHeadNineAxisTask(options: MigrateTaskOptions): Promise<MigrateTaskResult> {
  const srcRoot = resolve(options.srcRoot);
  const dstRoot = resolve(options.dstRoot);
  const found = await findLegacyDeformers(srcRoot);
  if (!found) {
    return { status: 'skipped', reason: '未找到旧版头部九轴 deformers.json', srcRoot, dstRoot };
  }

  const outDir = join(dstRoot, OUTPUT_STEP_DIR);
  const alreadyMigrated = await stat(join(outDir, 'deformers.json')).then(() => true, () => false);
  if (alreadyMigrated && !options.force) {
    return { status: 'skipped', reason: `目标已存在 ${OUTPUT_STEP_DIR}（加 --force 可覆盖）`, srcRoot, dstRoot, sourceStep: found.step };
  }

  const { createPointDeformer, validateHeadNineAxis, PhysicsSimulation, createPhysicsEvaluator, jointChannel, verticalChannel, squashChannel } =
    await loadLegacyHelpers();

  const doc = validateHeadNineAxis(found.raw);
  const rawPhyCandidate = await readJsonIfExists(join(srcRoot, 'nine-axis/step13_head-physics/physics.json'));
  const rawPhy = rawPhyCandidate && rawPhyCandidate.kind !== 'physics3' && Array.isArray(rawPhyCandidate.groups)
    ? rawPhyCandidate
    : null;
  const rawCpl = await readJsonIfExists(join(srcRoot, 'nine-axis/step14_head-coupling/coupling.json'));
  const srcRun = await readJsonIfExists(join(srcRoot, 'run.json'));

  const kraSrc = join(srcRoot, doc.source.document);
  const kraBytes = await readFile(kraSrc);
  const { canvas, layers: parsedLayers } = parseKraCatalog(kraBytes);

  const partById = new Map<string, any>();
  const uuidByPartId = new Map<string, string>();
  const partBboxByUuid = new Map<string, Bbox>();
  for (const part of doc.parts) {
    const u = normalizeUuid(part.uuid);
    partById.set(part.id, part);
    uuidByPartId.set(part.id, u);
    const [tx, ty, tw, th] = part.textureBounds;
    partBboxByUuid.set(u, [tx, ty, tx + tw, ty + th]);
  }

  const { digest, bounds: artworkBounds } = await resolveArtworkBounds(
    kraSrc,
    kraBytes,
    parsedLayers,
    [dstRoot, srcRoot],
    options.krita || srcRun?.krita,
  );
  for (const [uuid, box] of artworkBounds) {
    if (partBboxByUuid.has(uuid)) partBboxByUuid.set(uuid, box);
  }

  const layers = parsedLayers.map(l => ({
    ...l,
    bbox: artworkBounds.get(l.uuid) ?? partBboxByUuid.get(l.uuid) ?? l.bbox,
  }));

  const rolledPartIds = new Set<string>(doc.headRoll?.parts ?? []);
  const deformerById = new Map<string, any>(doc.deformers.map((d: any) => [d.id, d]));
  const rootOfDeformer = (id: string): string => {
    let cur = id;
    while (deformerById.get(cur)?.parent) cur = deformerById.get(cur).parent;
    return cur;
  };
  const rolledRootDeformers = new Set<string>();
  for (const part of doc.parts) {
    if (rolledPartIds.has(part.id) && part.parent) {
      rolledRootDeformers.add(rootOfDeformer(part.parent));
    }
  }

  // 1. DeformerTreeDocument (v3)
  const deformers: DeformerTreeDocument['deformers'] = [];
  if (doc.headRoll) {
    deformers.push({
      id: 'headRoll',
      kind: 'rotation',
      name: '头部滚转 Z',
      parent: null,
      pivot: doc.headRoll.pivot,
    });
  }
  for (const d of doc.deformers) {
    const parent = d.parent ?? (rolledRootDeformers.has(d.id) ? 'headRoll' : null);
    deformers.push({ id: d.id, kind: 'warp', parent, bbox: [...d.bbox] as Bbox });
  }

  const parents: Record<string, string> = {};
  const layerOverrides: NonNullable<DeformerTreeDocument['layerOverrides']> = {};
  for (const part of doc.parts) {
    const u = normalizeUuid(part.uuid);
    if (part.parent) parents[u] = part.parent;
    else if (rolledPartIds.has(part.id)) parents[u] = 'headRoll';

    if (part.clip?.by?.length) {
      const by = part.clip.by
        .map((ref: string) => uuidByPartId.get(ref) ?? normalizeUuid(ref))
        .filter((id: string) => layers.some(l => l.uuid === id));
      if (by.length) {
        layerOverrides[u] = { clip: { by, ...(part.clip.invert ? { invert: true } : {}) } };
      }
    }
  }

  // 2. Sample independent axisSources + 2D head-xy keyforms
  const nodes = [...doc.parts, ...doc.deformers];
  const keysOf = (name: string) => {
    const vals = [...new Set<number>(nodes.flatMap((n: any) => Object.keys(n[name] ?? {}).map(Number)))].sort((a, b) => a - b);
    return vals.length ? vals : [0];
  };
  const xKeys = keysOf('keyforms');
  const yKeys = keysOf('keyformsY');
  const headXyPoses: FormGroupDocument['poses'] = {};
  const xyKeyforms: Record<string, string> = {};

  const axisSources: any[] = Array.isArray(doc.axisSources) ? doc.axisSources : [];
  const independent = new Set<string>(axisSources.flatMap((s: any) => (s.doc?.parts ?? []).map((p: any) => p.id)));
  const sourcePoses: FormGroupDocument['poses'] = {};
  const sourceBindings: ParameterBinding[] = [];

  for (const p of doc.parts.filter((part: any) => independent.has(part.id))) {
    const u = normalizeUuid(p.uuid);
    const id = 'source/' + u;
    const bbox = partBboxByUuid.get(u)!;
    deformers.push({ id, kind: 'warp', bbox, parent: parents[u] ?? null });
    parents[u] = id;
  }

  // Carry cross-group shadow receiver clip overrides & single-caster shadow layers from shadows.json
  const shadowsDoc = await readJsonIfExists<{ shadows?: any[] }>(join(srcRoot, 'shadow/step01_mask/shadows.json'));
  const relations = Array.isArray(shadowsDoc?.shadows) ? shadowsDoc.shadows : [];
  const castMeshes: { uuid: string; box: Bbox; caster: any }[] = [];
  for (const rel of relations) {
    const uuid = normalizeUuid(rel.shadowLayerUuid);
    if (doc.parts.some((p: any) => normalizeUuid(p.uuid) === uuid)) continue;
    const by = (rel.receiverLayerUuids ?? [])
      .map(normalizeUuid)
      .filter((id: string) => layers.some(l => l.uuid === id));
    if (by.length) layerOverrides[uuid] = { clip: { by } };
    if (!Array.isArray(rel.casterLayerUuids) || rel.casterLayerUuids.length !== 1) continue;
    const caster = doc.parts.find((p: any) => normalizeUuid(p.uuid) === normalizeUuid(rel.casterLayerUuids[0]));
    if (!caster) continue;
    const box = artworkBounds.get(uuid);
    if (!box) continue;
    const casterUuid = normalizeUuid(caster.uuid);
    if (parents[casterUuid]) parents[uuid] = parents[casterUuid];
    castMeshes.push({ uuid, box, caster });
  }

  const paramSpec = (id: string, fallbackMin: number, fallbackMax: number) => {
    const foundParam = doc.parameters?.find((p: any) => p.id === id);
    return {
      min: foundParam?.min ?? fallbackMin,
      max: foundParam?.max ?? fallbackMax,
      default: foundParam?.default ?? 0,
    };
  };
  const xSpec = paramSpec('ParamAngleX', -30, 30);
  const ySpec = paramSpec('ParamAngleY', -25, 25);
  const zSpec = paramSpec('ParamAngleZ', -15, 15);

  if (axisSources.length) {
    for (const axis of ['X', 'Y'] as const) {
      const limit = axis === 'X' ? Math.max(Math.abs(xSpec.min), Math.abs(xSpec.max)) : Math.max(Math.abs(ySpec.min), Math.abs(ySpec.max));
      const keys = Array.from({ length: 17 }, (_, i) => ((i - 8) * limit) / 8);
      const keyforms: Record<string, string> = {};
      let hasAnyPose = false;
      for (const [i, value] of keys.entries()) {
        if (!value) {
          keyforms[String(i)] = 'rest';
          continue;
        }
        const srcEntry = axisSources.find((s: any) => s.axis === (axis === 'X' ? 'x' : value > 0 ? 'up' : 'down'));
        if (!srcEntry?.doc) {
          keyforms[String(i)] = 'rest';
          continue;
        }
        const transform = createPointDeformer(srcEntry.doc, axis === 'X' ? value : 0, axis === 'Y' ? value : 0);
        const pose: Record<string, any> = {};
        for (const p of srcEntry.doc.parts) {
          const target = partById.get(p.id);
          if (!target) continue;
          const u = normalizeUuid(target.uuid);
          const f = sampled(partBboxByUuid.get(u)!, 16, 16, r => transform(p, r));
          if (f) pose['source/' + u] = f;
        }
        if (Object.keys(pose).length) {
          const name = axis + i;
          keyforms[String(i)] = name;
          sourcePoses[name] = pose;
          hasAnyPose = true;
        } else {
          keyforms[String(i)] = 'rest';
        }
      }
      if (hasAnyPose) {
        sourceBindings.push({
          id: 'source' + axis,
          source: 'source-axes',
          mode: 'blend',
          baseKeyIndex: 8,
          axes: [{ parameterId: 'ParamAngle' + axis, keys }],
          keyforms,
        });
      }
    }
  }

  const detached = { deformers: [], parts: [] };
  const extents = new Map<string, [number, number, number, number]>(
    doc.deformers.map((d: any) => [d.id, [...d.bbox] as [number, number, number, number]]),
  );
  for (const x of xKeys) {
    for (const y of yKeys) {
      const local = createPointDeformer(detached, x, y);
      const base = createPointDeformer(
        { ...doc, deformers: [], parts: doc.parts.map((p: any) => ({ ...p, parent: null })) },
        x,
        y,
      );
      for (const p of doc.parts) {
        let pts = base({ ...p, parent: null }, buildRestLattice(partBboxByUuid.get(normalizeUuid(p.uuid))!, 8, 8));
        for (let id = p.parent; id; id = deformerById.get(id)?.parent) {
          const e = extents.get(id)!;
          for (let i = 0; i < pts.length; i += 2) {
            e[0] = Math.min(e[0], pts[i]);
            e[1] = Math.min(e[1], pts[i + 1]);
            e[2] = Math.max(e[2], pts[i]);
            e[3] = Math.max(e[3], pts[i + 1]);
          }
          pts = local({ ...deformerById.get(id), parent: null }, pts);
        }
      }
    }
  }

  const grids = new Map<string, { box: Bbox; cells: [number, number] }>();
  for (const d of doc.deformers) {
    const box: Bbox = [...d.bbox] as Bbox;
    const e = extents.get(d.id)!;
    const factor = d.interpolation === 'smooth' ? (Math.max(d.cols, d.rows) <= 6 ? 9 : 3) : 1;
    const cells: [number, number] = [d.cols * factor, d.rows * factor];
    for (const k of [0, 1] as const) {
      const pitch = (box[k + 2] - box[k]) / cells[k];
      if (pitch > 0) {
        const lo = Math.ceil(Math.max(0, box[k] - e[k]) / pitch);
        const hi = Math.ceil(Math.max(0, e[k + 2] - box[k + 2]) / pitch);
        cells[k] += lo + hi;
        box[k] -= lo * pitch;
        box[k + 2] += hi * pitch;
      }
    }
    const targetDef = deformers.find(n => n.id === d.id);
    if (targetDef && targetDef.kind === 'warp') targetDef.bbox = box;
    grids.set(d.id, { box, cells });
  }

  for (const [iy, y] of yKeys.entries()) {
    for (const [ix, x] of xKeys.entries()) {
      const tuple = `${ix},${iy}`;
      if (!x && !y) {
        xyKeyforms[tuple] = 'rest';
        continue;
      }
      const pose: Record<string, any> = {};
      const local = createPointDeformer(detached, x, y);
      for (const d of doc.deformers) {
        const { box, cells } = grids.get(d.id)!;
        const f = sampled(box, cells[0], cells[1], r => local({ ...d, parent: null }, r));
        if (f) pose[d.id] = f;
      }
      for (const p of doc.parts) {
        const u = normalizeUuid(p.uuid);
        const f = sampled(
          partBboxByUuid.get(u)!,
          Math.max(16, p.cols * 2),
          Math.max(16, p.rows * 2),
          r => local({ ...p, parent: null }, r),
          ix === 0 && iy === 0,
        );
        if (f) pose[u] = f;
      }
      for (const { uuid, box, caster } of castMeshes) {
        const f = sampled(box, 16, 16, r => local({ ...caster, parent: null }, r), ix === 0 && iy === 0);
        if (f) pose[uuid] = f;
      }
      const name = `x${ix}y${iy}`;
      headXyPoses[name] = pose;
      xyKeyforms[tuple] = name;
    }
  }

  // Factor purely-1D warp deformers out of the 2D XY grid into compact 1D bindings
  for (const [axis, keys, other] of [['X', xKeys, yKeys], ['Y', yKeys, xKeys]] as const) {
    if (keys.length < 2) continue;
    const poseAt = (i: number, j: number) => headXyPoses[xyKeyforms[axis === 'X' ? `${i},${j}` : `${j},${i}`]];
    const fixedKeys: Record<string, any>[] = keys.map(() => ({}));
    for (const d of deformers) {
      const signature = (i: number, j: number) => JSON.stringify(poseAt(i, j)?.[d.id] ?? null);
      if (!keys.every((_, i) => other.every((_, j) => signature(i, j) === signature(i, 0)))) continue;
      keys.forEach((_, i) => {
        const f = poseAt(i, 0)?.[d.id];
        if (f) fixedKeys[i][d.id] = f;
        other.forEach((_, j) => {
          const pose = poseAt(i, j);
          if (pose) delete pose[d.id];
        });
      });
    }
    if (!fixedKeys.some(p => Object.keys(p).length)) continue;
    const keyforms: Record<string, string> = {};
    fixedKeys.forEach((pose, i) => {
      const name = 'warp' + axis + i;
      if (Object.keys(pose).length) {
        sourcePoses[name] = pose;
        keyforms[String(i)] = name;
      } else {
        keyforms[String(i)] = 'rest';
      }
    });
    sourceBindings.push({
      id: 'warp' + axis,
      source: 'source-axes',
      mode: 'primary',
      axes: [{ parameterId: 'ParamAngle' + axis, keys }],
      keyforms,
    });
  }

  const headXyForm: FormGroupDocument = {
    version: 1,
    kind: 'form-group',
    id: 'head-xy',
    poses: headXyPoses,
  };

  // 3. Head Roll Z form
  const rollRange = Math.max(Math.abs(zSpec.min), Math.abs(zSpec.max));
  const headRollForm: FormGroupDocument | null = doc.headRoll ? {
    version: 1,
    kind: 'form-group',
    id: 'head-roll',
    poses: {
      rollLeft: { headRoll: { rotation: { angle: -rollRange } } },
      rollRight: { headRoll: { rotation: { angle: rollRange } } },
    },
  } : null;

  // 4. Official Cubism physics3 + BlendShape hair physics forms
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
    const fps = rawPhy.fps ?? 60;
    const neutral = createPointDeformer(doc, 0, 0);
    const rad = Math.PI / 180;
    const dt = 1 / fps;
    const rootVertex = { position: [0, 0] as [number, number], mobility: 1, delay: 1, acceleration: 1, radius: 0 };

    for (const g of rawPhy.groups) {
      if (g.enabled === false) continue;
      if ((g.outputs?.length ?? 0) || g.primitives.some((p: any) => p.outputX || p.outputY)) {
        throw new Error(`物理组 ${g.id} 含未支持的自定义旧输出通道`);
      }
      const parts = doc.parts.filter((p: any) =>
        g.primitives.some((pr: any) => pr.partId === p.id || (pr.followShadows && p.shadow?.casters?.includes(pr.partId))),
      );
      if (!parts.length) continue;
      const maxAngle = Math.max(1, ...g.primitives.map((p: any) => p.maxAngle ?? 15));
      const amplitude: Record<string, number> = Object.fromEntries(
        (g.inputs ?? []).map((i: any) => [i.type, (i.scale ?? 1) * i.weight * (i.reflect ? -1 : 1)]),
      );
      const hasJelly = g.primitives.some((p: any) => p.type === 'jelly');
      const posRange = Math.max(1e-3, Math.abs(amplitude.x ?? 0), Math.abs(amplitude.y ?? 0));
      const angleIds = g.pendulum.map((_: any, i: number) => parameter(`ParamSwing_${g.id}_${i}`, maxAngle));

      let y = 0;
      const swingGroup: PhysicsDocument['groups'][number] = {
        id: g.id,
        name: g.name,
        normalization: { position: range(posRange), angle: range(rollRange) },
        inputs: (g.inputs ?? []).map((i: any) => ({
          param: i.param,
          type: i.type,
          reflect: (amplitude[i.type] ?? 0) >= 0,
          weight: Math.min(100, (100 * Math.abs(amplitude[i.type] ?? 0)) / (i.type === 'angle' ? 1 : posRange)),
        })),
        vertices: [
          rootVertex,
          ...g.pendulum.map((link: any, i: number) => {
            y += link.length;
            const drag = Math.exp(-(1.35 + 12.65 * (1 - link.mobility)) * dt);
            const rel = i ? Math.min(0.35, (3 + 5 * (1 - link.mobility)) * dt) : 0;
            return {
              position: [0, y] as [number, number],
              radius: link.length,
              delay: 1,
              mobility: drag - rel,
              acceleration: (150 * link.acceleration) / link.delay / 900,
            };
          }),
        ],
        outputs: angleIds.map((id: string, i: number) => output(id, i + 1, 1 / rad)),
      };
      physicsGroups.push(swingGroup);

      // Fit distal pendulum links so multi-segment follow-through matches legacy inter-link drag
      if (angleIds.length > 1) {
        const train = Array.from({ length: 300 }, (_, f) => ({
          ParamAngleX: f < 65 ? 18 * Math.min(1, f / 14) : f < 140 ? 0 : 17 * Math.sin((f - 140) * 0.072) + 6 * Math.sin((f - 140) * 0.14),
          ParamAngleY: 0,
          ParamAngleZ: 0,
        }));
        const baseline = new PhysicsSimulation({ ...rawPhy, groups: [g] }, doc);
        const desired = train.map(input => {
          baseline.step(dt, input);
          return [...baseline.states[0].angles];
        });
        const fitParams: ParameterDocument = {
          version: 1,
          kind: 'parameters',
          parameters: [
            ...doc.parameters.map(({ id, min, max, default: v }: any) => ({ id, min, max, default: v })),
            ...physParams,
          ],
          bindings: [],
        };
        const loss = () => {
          const runtime = createPhysicsRuntime({ version: 2, kind: 'physics3', fps, groups: [swingGroup] }, fitParams);
          let error = 0;
          for (let t = 0; t < train.length; t++) {
            runtime.step(train[t], dt);
            const chain = runtime.snapshot().groups[0].particles;
            for (let j = 2; j < chain.length; j++) {
              const a = chain[j - 1].position;
              const b = chain[j].position;
              error += (Math.atan2(a[0] - b[0], b[1] - a[1]) - desired[t][j - 1]) ** 2;
            }
          }
          return error;
        };
        let best = loss();
        for (const step of [0.25, 0.12, 0.06, 0.03, 0.015]) {
          for (let sweep = 0; sweep < 3; sweep++) {
            for (const v of swingGroup.vertices.slice(2)) {
              for (const field of ['radius', 'acceleration', 'mobility'] as const) {
                const current = v[field];
                let selected = current;
                for (const sign of [-1, 1]) {
                  v[field] = field === 'mobility'
                    ? Math.max(0.05, Math.min(0.995, current + sign * step * 0.35))
                    : current * (1 + sign * step);
                  const e = loss();
                  if (e < best) {
                    best = e;
                    selected = v[field];
                  }
                }
                v[field] = selected;
              }
            }
          }
        }
        let length = 0;
        for (const v of swingGroup.vertices.slice(1)) {
          length += v.radius;
          v.position = [0, length];
        }
      }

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
      const ampY = amplitude.y ?? 0;
      const terms: { id: string; gain: number }[] = [{ id: 'ParamAngleY', gain: -ampY }];
      const specs = g.pendulum.map((l: any) => ({
        omega: 2 * Math.PI * Math.min(1.85, Math.max(0.75, 1.05 * Math.sqrt(l.acceleration / l.delay))),
        zeta: 0.28 + 0.5 * (1 - l.mobility),
      }));
      if (Math.abs(ampY) > 1e-6 || hasJelly) {
        for (const [i, spec] of specs.entries()) {
          const id = lagFilter(`ParamLift_${g.id}_${i}`, terms, spec.omega, spec.zeta);
          liftIds.push(id);
          terms.push({ id, gain: 2 });
        }
      }

      let shapeLag = '';
      let lateralLag = '';
      if (hasJelly && liftIds.length) {
        const { omega, zeta } = specs[0];
        shapeLag = lagFilter(`ParamShapeLag_${g.id}`, [{ id: liftIds[0], gain: 2 }], omega * 0.9, zeta * 0.72);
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
        signals: (values: number[]) => Record<symbol, any>,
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
          const pose: Record<string, any> = {};
          for (const p of parts) {
            const u = normalizeUuid(p.uuid);
            const form = sampled(partBboxByUuid.get(u)!, 12, 16, r => evaluator.apply(p.id, r, neutral));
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
            source: 'hair-physics',
            mode: 'blend',
            axes: axes.map(a => ({ ...a, outOfRange: 'clamp' as const })),
            keyforms,
          });
        }
      };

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
      if (hasJelly && liftIds.length) {
        const shapeAxis = (parameterId: string) => ({ parameterId, keys: [-1.5, -0.65, -0.25, -0.08, 0, 0.08, 0.25, 0.65, 1.5] });
        bind(
          'yield',
          [shapeAxis(liftIds[0]), shapeAxis(shapeLag)],
          ([v, lag]) => ({ [squashChannel]: Math.tanh(1.3 * 0.95 * (Math.tanh(0.95 * v) + 0.95 * lag)) }),
        );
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

  const deformerTree: DeformerTreeDocument = {
    version: 3,
    kind: 'deformer-tree',
    deformers,
    parents,
    ...(Object.keys(layerOverrides).length ? { layerOverrides } : {}),
  };

  const parametersDoc: ParameterDocument = {
    version: 1,
    kind: 'parameters',
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', ...xSpec },
      { id: 'ParamAngleY', name: '角度 Y', ...ySpec },
      ...(headRollForm ? [{ id: 'ParamAngleZ', name: '角度 Z', ...zSpec }] : []),
      ...physParams,
    ],
    bindings: [
      {
        id: 'headXY',
        source: 'head-xy',
        mode: 'primary',
        axes: [
          ...(xKeys.length >= 2 ? [{ parameterId: 'ParamAngleX', keys: xKeys, interpolation: 'linear' as const, outOfRange: 'clamp' as const }] : []),
          ...(yKeys.length >= 2 ? [{ parameterId: 'ParamAngleY', keys: yKeys, interpolation: 'linear' as const, outOfRange: 'clamp' as const }] : []),
        ],
        keyforms: xKeys.length >= 2 && yKeys.length >= 2
          ? xyKeyforms
          : Object.fromEntries(Object.entries(xyKeyforms).map(([k, v]) => {
            const [ix, iy] = k.split(',');
            return [xKeys.length >= 2 ? ix : iy, v];
          })),
      },
      ...(headRollForm ? [{
        id: 'headRollZ',
        source: 'head-roll',
        mode: 'primary' as const,
        axes: [{ parameterId: 'ParamAngleZ', keys: [-rollRange, 0, rollRange], interpolation: 'linear' as const, outOfRange: 'clamp' as const }],
        keyforms: { '0': 'rollLeft', '1': 'rest', '2': 'rollRight' },
      }] : []),
      ...sourceBindings,
      ...physBindings,
    ],
  };

  const physicsDoc: PhysicsDocument | undefined = physicsGroups.length ? {
    version: 2,
    kind: 'physics3',
    fps: rawPhy?.fps ?? 60,
    ...(rawPhy?.gravity ? { gravity: rawPhy.gravity } : {}),
    ...(rawPhy?.wind ? { wind: rawPhy.wind } : {}),
    groups: physicsGroups,
  } : undefined;

  // 5. Standard VTube Studio .vtube.json
  const sc = rawCpl?.secondaryCoupling ?? null;
  const smoothing = sc ? Math.round(Math.max(0, ((sc.lagMs ?? 30) * 60) / 1000)) : 2;
  const xSpan = Math.max(Math.abs(xSpec.min), Math.abs(xSpec.max));
  const ySpan = Math.max(Math.abs(ySpec.min), Math.abs(ySpec.max));
  const vtubeDoc: VTubeDocument = {
    Version: '1.0',
    Name: basename(dstRoot),
    ParameterSettings: [
      {
        Name: 'Head Angle X',
        Input: 'FaceAngleX',
        OutputLive2D: 'ParamAngleX',
        InputRangeLower: -30,
        InputRangeUpper: 30,
        OutputRangeLower: xSpec.min,
        OutputRangeUpper: xSpec.max,
        ClampInput: true,
        ClampOutput: true,
        Smoothing: 2,
      },
      {
        Name: 'Head Angle Y',
        Input: 'FaceAngleY',
        OutputLive2D: 'ParamAngleY',
        InputRangeLower: -30,
        InputRangeUpper: 30,
        OutputRangeLower: ySpec.min,
        OutputRangeUpper: ySpec.max,
        ClampInput: true,
        ClampOutput: true,
        Smoothing: 2,
      },
      ...(headRollForm ? [{
        Name: sc ? 'Head Angle Z (coupled)' : 'Head Angle Z',
        Input: 'FaceAngleZ',
        OutputLive2D: 'ParamAngleZ',
        InputRangeLower: -rollRange,
        InputRangeUpper: rollRange,
        OutputRangeLower: -rollRange * (sc?.headXYToZ ?? 1),
        OutputRangeUpper: rollRange * (sc?.headXYToZ ?? 1),
        ClampInput: true,
        ClampOutput: true,
        Smoothing: smoothing,
      }] : []),
    ],
  };

  if (headRollForm && sc) {
    const rollMap = vtubeDoc.ParameterSettings[2];
    const headXToZ = sc.headXToZ ?? 0;
    const headXYToZ = sc.headXYToZ ?? 0;
    const curve = sc.curve ?? 1;
    const extras: [string, string, number, (t: number) => number][] = [];
    if (Math.abs(headXToZ) > 1e-6) {
      extras.push(['ParamFollowYaw', 'FaceAngleX', xSpan, t => rollRange * headXToZ * t]);
    }
    if (Math.abs(headXYToZ) > 1e-6 && Math.abs(curve - 1) > 1e-6) {
      extras.push([
        'ParamFollowDiagonal',
        'FaceAngleZ',
        rollRange,
        t => rollRange * headXYToZ * (Math.sign(t) * Math.abs(t) ** curve - t),
      ]);
    }
    for (const [id, input, span, angle] of extras) {
      parametersDoc.parameters.push({ id, min: -1, max: 1, default: 0 });
      vtubeDoc.ParameterSettings.push({
        ...rollMap,
        Name: id,
        Input: input,
        OutputLive2D: id,
        InputRangeLower: -span,
        InputRangeUpper: span,
        OutputRangeLower: -1,
        OutputRangeUpper: 1,
      });
      const keys = Array.from({ length: 17 }, (_, i) => {
        const t = (i - 8) / 8;
        return id === 'ParamFollowDiagonal' ? t * Math.abs(t) : t;
      });
      const keyforms: Record<string, string> = {};
      keys.forEach((t, i) => {
        if (!t) {
          keyforms[String(i)] = 'rest';
          return;
        }
        const name = id + i;
        headRollForm.poses[name] = { headRoll: { rotation: { angle: angle(t) } } };
        keyforms[String(i)] = name;
      });
      parametersDoc.bindings.push({
        id,
        source: 'head-roll',
        mode: 'blend',
        axes: [{ parameterId: id, keys }],
        keyforms,
        baseKeyIndex: 8,
      });
    }
    if (Math.abs(headXToZ) > 1e-6) {
      for (const g of physicsGroups) {
        const roll = g.inputs.find(i => i.param === 'ParamAngleZ');
        if (!roll) continue;
        g.normalization.angle = range(rollRange * (1 + Math.abs(headXToZ)));
        roll.weight /= 1 + Math.abs(headXToZ);
        g.inputs.push({
          ...roll,
          param: 'ParamFollowYaw',
          weight: roll.weight * Math.abs(headXToZ),
          reflect: headXToZ >= 0 ? roll.reflect : !roll.reflect,
        });
      }
    }
  }

  // 6. Write migrated step snapshot
  if (alreadyMigrated && options.force) {
    await rm(outDir, { recursive: true, force: true });
  }
  await mkdir(outDir, { recursive: true });
  const dstKra = join(outDir, 'character.kra');
  const existingKra = await stat(dstKra).then(() => true, () => false);
  if (existingKra) {
    if (createHash('sha256').update(await readFile(dstKra)).digest('hex') !== digest) {
      await copyFile(kraSrc, dstKra);
    }
  } else {
    await copyFile(kraSrc, dstKra);
  }

  if (dstRoot !== srcRoot) {
    await writeFile(
      join(dstRoot, 'run.json'),
      JSON.stringify({ version: 1, name: basename(dstRoot), status: 'completed', sections: {} }, null, 2),
      { flag: 'wx' },
    ).catch((e: any) => {
      if (e?.code !== 'EEXIST') throw e;
    });
  }

  const forms = new Map<string, FormGroupDocument>([['head-xy', headXyForm]]);
  const writableForms = ['head-xy'];
  if (Object.keys(sourcePoses).length) {
    forms.set('source-axes', { version: 1, kind: 'form-group', id: 'source-axes', poses: sourcePoses });
    writableForms.push('source-axes');
  }
  if (headRollForm) {
    forms.set('head-roll', headRollForm);
    writableForms.push('head-roll');
  }
  if (Object.keys(physPoses).length) {
    forms.set('hair-physics', { version: 1, kind: 'form-group', id: 'hair-physics', poses: physPoses });
    writableForms.push('hair-physics');
  }

  const snapshot: StepSnapshot = {
    canvas,
    layers,
    deformers: deformerTree,
    parameters: parametersDoc,
    forms,
    ...(physicsDoc ? { physics: physicsDoc } : {}),
    vtube: vtubeDoc,
  };

  await saveStepSnapshot(dstRoot, OUTPUT_STEP_DIR, snapshot, { writableForms });

  return {
    status: 'migrated',
    srcRoot,
    dstRoot,
    sourceStep: found.step,
    destination: outDir,
    deformers: deformerTree.deformers.length,
    boundLayers: Object.keys(parents).length,
    clipOverrides: Object.keys(layerOverrides).length,
    parameters: parametersDoc.parameters.length,
    bindings: parametersDoc.bindings.length,
    physicsGroups: physicsGroups.length,
    vtubeSettings: vtubeDoc.ParameterSettings.length,
  };
}

async function discoverTasks(runsRoot: string, suffix: string): Promise<string[]> {
  const entries = await readdir(runsRoot, { withFileTypes: true });
  const tasks: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.') || (suffix && entry.name.endsWith(suffix))) continue;
    const candidate = join(runsRoot, entry.name);
    if (await findLegacyDeformers(candidate)) tasks.push(candidate);
  }
  return tasks.sort();
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      all: { type: 'boolean', default: false },
      dir: { type: 'string' },
      out: { type: 'string' },
      suffix: { type: 'string', default: '-cubism-v3' },
      'in-place': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      krita: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: true,
  });

  if (values.help || (!values.all && positionals.length === 0)) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  }
  if (values.out && (values.all || positionals.length > 1 || values['in-place'])) {
    throw new Error('--out 仅适用于单个任务且不能与 --all 或 --in-place 同时使用');
  }

  const targets = values.all
    ? await discoverTasks(resolve(values.dir || join(REPO_ROOT, '.run')), values.suffix)
    : positionals.map(p => resolve(p));

  if (!targets.length) {
    console.log('未发现需要迁移的旧版头部九轴任务。');
    return;
  }

  let migrated = 0;
  let skipped = 0;
  let failed = 0;

  for (const srcRoot of targets) {
    const dstRoot = values['in-place']
      ? srcRoot
      : values.out
        ? resolve(values.out)
        : join(dirname(srcRoot), basename(srcRoot) + values.suffix);
    try {
      const result = await migrateHeadNineAxisTask({
        srcRoot,
        dstRoot,
        force: values.force,
        krita: values.krita,
      });
      if (result.status === 'migrated') {
        migrated++;
        console.log(
          `[OK] ${basename(srcRoot)} (${result.sourceStep}) -> ${result.destination}` +
          ` | deformers=${result.deformers} layers=${result.boundLayers} clips=${result.clipOverrides}` +
          ` params=${result.parameters} physics=${result.physicsGroups} vtube=${result.vtubeSettings}`,
        );
      } else {
        skipped++;
        console.log(`[SKIP] ${basename(srcRoot)}: ${result.reason}`);
      }
    } catch (err: any) {
      failed++;
      console.error(`[FAIL] ${basename(srcRoot)}: ${err?.message || err}`);
    }
  }

  console.log(`\n完成：迁移 ${migrated} 个，跳过 ${skipped} 个，失败 ${failed} 个。`);
  if (failed > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err?.stack || err?.message || err);
    process.exit(1);
  });
}
