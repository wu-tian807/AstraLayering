import { ensureStepKra } from '../shared/kra/document.ts';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { submitJob, type BridgeResult } from '../shared/krita/bridge/client.mjs';
import type { SectionKrita } from '../shared/krita/section-krita.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/part/groups.ts';
import {
  BODY_AXIS_LIMIT,
  checkBodyWarpGeometry,
  lattice,
  validateBodyNineAxis,
  type BodyDeformer,
  type BodyGuides,
  type BodyLevel,
  type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import { kraReferences, type Point } from '../shared/nine-axis-model.js';
import { prepareNeutralBridge } from '../nine-axis/neutral.ts';
import { bodyMaterialSelection, type BodyInput } from './materials.ts';

type Bounds = [number, number, number, number];
export type BodyScale = { x: [number, number]; y: [number, number]; z: [number, number] };
export const defaultBodyScale = (): BodyScale => ({
  x: [-BODY_AXIS_LIMIT, BODY_AXIS_LIMIT],
  y: [-BODY_AXIS_LIMIT, BODY_AXIS_LIMIT],
  z: [-BODY_AXIS_LIMIT, BODY_AXIS_LIMIT],
});

export type BodyNeutralLayer = {
  id: string;
  group: string;
  textureBounds: Bounds;
  bbox: Bounds;
  uuid: string;
  layerName: string;
  nodeType: string;
  parentUuid: string;
  order: number;
  stackPath: number[];
  visible: boolean;
  layerOpacity: number;
  blendingMode: string;
  scope: BodyLevel;
  partId: string;
  materialRole?: 'shadow';
  casterPartId?: string;
  receiverPartIds?: string[];
  receiverLayerUuids?: string[];
  follow?: string;
};

export type BodyNeutralManifest = {
  version: 1;
  sourceKra: string;
  sourceColor?: string;
  upstreamHeadModel?: string;
  upstreamHeadPhysics?: string;
  canvas: [number, number];
  method: string;
  order: 'top-to-bottom';
  guides: BodyGuides;
  parts: BodyNeutralLayer[];
  shadowLayers: BodyNeutralLayer[];
  headLayerUuids: string[];
};

export type BodyNeutralBuilt = {
  doc: BodyNineAxis;
  directory: string;
  path: string;
  manifestPath: string;
  exportRecordPath: string;
  sourcePath: string;
  manifest: BodyNeutralManifest;
  source: Record<string, string>;
};

export const bodyLevels: BodyNineAxis['levels'] = [
  { id: 'body', name: '脖子＋素体＋配饰', includes: ['body'] },
  { id: 'full', name: '完整身体＋衣物', includes: ['body', 'clothing'] },
];

export function bodyAngleParameter(id: string, name: string, [min, max]: [number, number], authored = false) {
  return {
    id,
    name,
    min,
    default: 0,
    max,
    keys: authored ? [min, 0, max] : [0],
    ...(authored ? {} : { status: '未制作' }),
  };
}

function queryScript(document: string, materialSelection: Awaited<ReturnType<typeof bodyMaterialSelection>>): string {
  const payload = {
    document,
    selections: materialSelection.selections,
  };
  return `from krita import Krita
import json
config = json.loads(${JSON.stringify(JSON.stringify(payload))})
doc = Krita.instance().openDocument(config['document'])
if doc is None:
    raise RuntimeError('Cannot open source KRA: ' + config['document'])
try:
    doc.setBatchmode(True)
    doc.waitForDone()
    if doc.rootNode() is None or doc.colorModel() != 'RGBA' or doc.colorDepth() != 'U8':
        raise RuntimeError('Source KRA must have an RGBA/U8 projection')
    parts, shadows, nodes, original = [], [], {}, {}
    def collect(parent, path):
        for index, node in enumerate(reversed(parent.childNodes())):
            key = node.uniqueId().toString().strip('{}').lower()
            nodes[key] = (node, parent, path + [index])
            original[key] = node.visible()
            collect(node, path + [index])
    collect(doc.rootNode(), [])
    seen = set()
    selections = {row['uuid']: row for row in config['selections']}
    for key, entry in nodes.items():
        if key not in selections:
            continue
        row = selections[key]
        node, parent, stack = entry
        b = node.bounds()
        x, y, w, h = b.x(), b.y(), b.width(), b.height()
        if w <= 0 or h <= 0:
            continue
        is_shadow = row.get('role') == 'shadow'
        order = len(parts) + len(shadows)
        name = row['id']
        if not is_shadow and name in seen:
            raise RuntimeError('Duplicate semantic id: ' + name)
        if not is_shadow:
            seen.add(name)
        record = dict(row, id=name, group=name.rsplit('/', 1)[0] if '/' in name else row.get('scope', 'body'),
            textureBounds=[x, y, w, h], bbox=[x, y, x + w, y + h],
            layerName=node.name(), nodeType=node.type(), parentUuid=parent.uniqueId().toString(),
            order=order, stackPath=stack, visible=original[key], layerOpacity=node.opacity(), blendingMode=node.blendingMode())
        record.pop('role', None)
        if is_shadow:
            record['materialRole'] = 'shadow'
        (shadows if is_shadow else parts).append(record)
    exported = dict(canvas=[doc.width(), doc.height()], parts=parts, shadowLayers=shadows)
finally:
    doc.close()
result = exported
`;
}

function bridgeFailure(stage: string, reply: BridgeResult): Error {
  const detail = reply.error?.trim() || reply.stderr?.trim() || reply.hints?.filter(h => h.trim()).join('\n')
    || reply.dialogs?.map(d => d.title).join('、') || '桥接未返回成功结果';
  return Error(`body-neutral：Krita ${stage}失败：${detail}`, { cause: reply });
}

function unionBounds(items: { bbox: Bounds }[]): Bounds | undefined {
  if (!items.length) return undefined;
  return [
    Math.min(...items.map(i => i.bbox[0])),
    Math.min(...items.map(i => i.bbox[1])),
    Math.max(...items.map(i => i.bbox[2])),
    Math.max(...items.map(i => i.bbox[3])),
  ];
}

/** Deterministically derive anatomical guides (framing, axis, waist, head pivot, bottom anchor). */
export function deriveBodyGuides(
  canvas: [number, number],
  parts: BodyNeutralLayer[],
  input: Pick<BodyInput, 'headAxis' | 'headPivot' | 'headBounds'>,
): { guides: BodyGuides; view: { x: number; y: number; width: number; height: number }; headMountBbox: Bounds } {
  const [width, height] = canvas;
  const bodyUnion = unionBounds(parts) ?? [0, 0, width, height];
  const neckParts = parts.filter(p => p.id === 'neck' || p.id.startsWith('neck/') || p.partId === 'character:neck');
  const neckBounds = unionBounds(neckParts);
  const torsoParts = parts.filter(p => p.partId.includes('body/torso') || p.partId === 'character:body');
  const torsoBounds = unionBounds(torsoParts);
  const waistParts = parts.filter(p => /waist/i.test(p.id) || /waist/i.test(p.partId));
  const waistBounds = unionBounds(waistParts);
  const pelvisParts = parts.filter(p => p.partId.includes('pelvis') || p.id.startsWith('pelvis'));
  const pelvisBounds = unionBounds(pelvisParts);
  const legParts = parts.filter(p => p.partId.includes('legs') || p.id.startsWith('legs'));
  const legBounds = unionBounds(legParts);

  const axis = input.headAxis
    ?? (neckBounds ? (neckBounds[0] + neckBounds[2]) / 2 : torsoBounds ? (torsoBounds[0] + torsoBounds[2]) / 2 : width / 2);

  const headPivot: Point = input.headPivot
    ?? (neckBounds
      ? [(neckBounds[0] + neckBounds[2]) / 2, neckBounds[1] + (neckBounds[3] - neckBounds[1]) * 0.25]
      : [axis, bodyUnion[1]]);

  const bottomAnchorY = bodyUnion[3];
  const waistY = waistBounds
    ? (waistBounds[1] + waistBounds[3]) / 2
    : pelvisBounds
      ? pelvisBounds[1]
      : torsoBounds
        ? torsoBounds[1] + (torsoBounds[3] - torsoBounds[1]) * 0.68
        : headPivot[1] + (bottomAnchorY - headPivot[1]) * 0.35;

  const touchesBottom = bottomAnchorY >= height * 0.96;
  const framing: BodyGuides['framing'] = legBounds && legBounds[3] - legBounds[1] > height * 0.18
    ? 'full-body'
    : (pelvisBounds || waistBounds || (!touchesBottom && bodyUnion[3] - headPivot[1] > height * 0.35))
      ? 'half-body'
      : 'bust';

  const allLeft = Math.min(bodyUnion[0], input.headBounds?.[0] ?? bodyUnion[0]);
  const allTop = Math.min(bodyUnion[1], input.headBounds?.[1] ?? bodyUnion[1]);
  const allRight = Math.max(bodyUnion[2], input.headBounds?.[2] ?? bodyUnion[2]);
  const allBottom = Math.max(bodyUnion[3], input.headBounds?.[3] ?? bodyUnion[3]);
  const padX = Math.max(16, Math.round((allRight - allLeft) * 0.06));
  const padY = Math.max(16, Math.round((allBottom - allTop) * 0.04));
  const vx0 = Math.max(0, Math.floor(allLeft - padX));
  const vy0 = Math.max(0, Math.floor(allTop - padY));
  const vx1 = Math.min(width, Math.ceil(allRight + padX));
  const vy1 = Math.min(height, Math.ceil(allBottom + padY));

  const mountHalfW = neckBounds ? Math.max(24, (neckBounds[2] - neckBounds[0]) * 0.75) : Math.max(24, width * 0.06);
  const mountHalfH = neckBounds ? Math.max(24, (neckBounds[3] - neckBounds[1]) * 0.75) : Math.max(24, height * 0.05);
  const headMountBbox: Bounds = [
    Math.round(headPivot[0] - mountHalfW),
    Math.round(headPivot[1] - mountHalfH),
    Math.round(headPivot[0] + mountHalfW),
    Math.round(headPivot[1] + mountHalfH),
  ];

  return {
    guides: {
      framing,
      axis: Math.round(axis * 10) / 10,
      ...(neckBounds ? { neckBounds } : {}),
      headPivot: [Math.round(headPivot[0] * 10) / 10, Math.round(headPivot[1] * 10) / 10],
      waistY: Math.round(waistY * 10) / 10,
      bottomAnchorY: Math.round(bottomAnchorY * 10) / 10,
      bodyBounds: bodyUnion,
    },
    view: { x: vx0, y: vy0, width: Math.max(1, vx1 - vx0), height: Math.max(1, vy1 - vy0) },
    headMountBbox,
  };
}

/** Deterministic step01 preparation for body nine-axis:
 * Read-only KRA metadata query (UUIDs, bounds, visibility, shadow relations),
 * zero pixel export, zero KRA copy, identity meshes + virtual head_mount + guides.
 */
export async function prepareBodyNeutral(
  directory: string,
  input: BodyInput,
  krita: SectionKrita,
  scale: BodyScale = defaultBodyScale(),
  signal?: AbortSignal,
  taskRoot?: string,
): Promise<BodyNeutralBuilt> {
  signal?.throwIfAborted();
  const root = resolve(taskRoot ?? directory);
  const output = taskRoot ? fromTaskPath(root, directory) : resolve(directory);
  const { path: document } = await ensureStepKra({
    stepDir: output, upstreamKra: fromTaskPath(root, input.document), hasKritaTool: false,
  });
  for (const range of [scale.x, scale.y, scale.z]) {
    if (range.length !== 2 || !range.every(Number.isFinite) || !(range[0] < 0 && range[1] > 0)) {
      throw Error('body-neutral：角度范围须包含负值与正值');
    }
  }

  const materialSelection = await bodyMaterialSelection(document, root, {
    upstreamHeadModel: input.upstreamHeadModel ? fromTaskPath(root, input.upstreamHeadModel) : undefined,
  });
  await prepareNeutralBridge(krita, signal);
  signal?.throwIfAborted();

  const temporary = await mkdtemp(join(tmpdir(), 'body-nine-axis-neutral-'));
  let exported: { canvas: [number, number]; parts: BodyNeutralLayer[]; shadowLayers: BodyNeutralLayer[] };
  try {
    const script = join(temporary, 'query_body_layers.py');
    await writeFile(script, queryScript(document, materialSelection));
    const reply = await submitJob(krita.bridge!, script, { signal });
    if (!reply.ok) throw bridgeFailure('原 KRA 元数据读取', reply);
    exported = reply.result as typeof exported;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }

  signal?.throwIfAborted();
  if (!exported) throw Error('body-neutral：原 KRA 读取没有结果');
  const [width, height] = exported.canvas ?? [];
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw Error('body-neutral：源 KRA 画布尺寸无效');
  }
  if (!Array.isArray(exported.parts) || !exported.parts.length) {
    throw Error('body-neutral：源 KRA 中未找到可绑定的身体或衣物图层');
  }

  const { guides, view, headMountBbox } = deriveBodyGuides([width, height], exported.parts, input);

  const makeIdentityPart = (layer: BodyNeutralLayer): BodyDeformer => {
    const part = {
      id: layer.id,
      name: layer.layerName,
      group: layer.group,
      level: layer.scope,
      uuid: layer.uuid,
      partId: layer.partId,
      textureBounds: layer.textureBounds,
      bbox: layer.bbox,
      cols: 4,
      rows: 4,
      interpolation: 'smooth' as const,
    };
    const rest = lattice(part);
    const points = Array.from({ length: rest.length / 2 }, (_, i): Point => [rest[i * 2], rest[i * 2 + 1]]);
    return { ...part, keyforms: { '0': points } };
  };

  // Bottom-to-top draw order in deformers.json, mirroring head nine-axis neutral.
  const parts: BodyDeformer[] = exported.parts.toReversed().map(makeIdentityPart);

  // Add the virtual head_mount node so body warps (upper_body / neck) can carry
  // the entire completed head seamlessly without altering head nine-axis data.
  const mountRest = lattice({ bbox: headMountBbox, cols: 2, rows: 2 });
  const mountPoints = Array.from({ length: mountRest.length / 2 }, (_, i): Point => [mountRest[i * 2], mountRest[i * 2 + 1]]);
  parts.push({
    id: 'head_mount',
    name: '整头承载锚点',
    group: 'neck',
    level: 'body',
    material: 'transparent',
    role: 'head_mount',
    textureBounds: [headMountBbox[0], headMountBbox[1], headMountBbox[2] - headMountBbox[0], headMountBbox[3] - headMountBbox[1]],
    bbox: headMountBbox,
    cols: 2,
    rows: 2,
    interpolation: 'smooth',
    keyforms: { '0': mountPoints },
  });

  // Auto-attach cast shadows whose casters and receivers are both present in the body parts.
  const byUuid = new Map(parts.filter(p => p.uuid).map(p => [p.uuid!, p.id]));
  const byPartId = Map.groupBy(parts.filter(p => p.partId && !p.role), p => p.partId!);
  for (const shadow of (exported.shadowLayers ?? []).toReversed()) {
    const casters = (shadow.casterPartId ? (byPartId.get(shadow.casterPartId) ?? []).map(p => p.id) : []);
    const receivers = [...new Set([
      ...(shadow.receiverLayerUuids ?? []).map(id => byUuid.get(id)).filter((id): id is string => !!id),
      ...(shadow.receiverPartIds ?? []).flatMap(pid => (byPartId.get(pid) ?? []).map(p => p.id)),
    ])];
    if (!casters.length || !receivers.length) continue;
    const base = makeIdentityPart(shadow);
    parts.push({
      ...base,
      cols: 2,
      rows: 2,
      keyforms: { '0': Array.from({ length: 9 }, (_, i): Point => {
        const r = Math.floor(i / 3), c = i % 3;
        return [
          shadow.bbox[0] + (shadow.bbox[2] - shadow.bbox[0]) * c / 2,
          shadow.bbox[1] + (shadow.bbox[3] - shadow.bbox[1]) * r / 2,
        ];
      }) },
      shadow: { casters, receivers },
      clip: { by: receivers },
    });
  }

  const doc: BodyNineAxis = validateBodyNineAxis({
    version: 2,
    kind: 'body-nine-axis',
    canvas: [width, height],
    axis: guides.axis,
    source: {
      document: toTaskPath(root, document),
      ...(input.upstreamHeadModel ? { upstreamHeadModel: toTaskPath(root, fromTaskPath(root, input.upstreamHeadModel)) } : {}),
      ...(input.upstreamHeadPhysics ? { upstreamHeadPhysics: toTaskPath(root, fromTaskPath(root, input.upstreamHeadPhysics)) } : {}),
    },
    view,
    guides,
    headMount: { nodeId: 'head_mount', pivot: guides.headPivot },
    levels: structuredClone(bodyLevels),
    parameters: [
      bodyAngleParameter('ParamBodyAngleX', '身体旋转 X', scale.x, false),
      bodyAngleParameter('ParamBodyAngleY', '身体旋转 Y', scale.y, false),
      bodyAngleParameter('ParamBodyAngleZ', '身体旋转 Z', scale.z, false),
    ],
    notes: '身体九轴 neutral；已绑定 KRA 图层 UUID、投影与 head_mount 承载锚点，X/Y/Z 尚未制作。',
    deformers: [],
    parts,
  });
  for (const part of doc.parts) checkBodyWarpGeometry(part);

  const manifest: BodyNeutralManifest = {
    version: 1,
    sourceKra: doc.source!.document,
    ...(input.sourceColor ? { sourceColor: toTaskPath(root, fromTaskPath(root, input.sourceColor)) } : {}),
    ...(doc.source?.upstreamHeadModel ? { upstreamHeadModel: doc.source.upstreamHeadModel } : {}),
    ...(doc.source?.upstreamHeadPhysics ? { upstreamHeadPhysics: doc.source.upstreamHeadPhysics } : {}),
    canvas: [width, height],
    method: 'Saved KRA layer UUIDs and metadata only; no pixel export',
    order: 'top-to-bottom',
    guides,
    parts: exported.parts,
    shadowLayers: exported.shadowLayers ?? [],
    headLayerUuids: [...materialSelection.headLayerUuids].sort(),
  };

  signal?.throwIfAborted();
  await mkdir(output, { recursive: true });
  const deformersPath = join(output, 'deformers.json');
  const manifestPath = join(output, 'body_parts_manifest.json');
  const exportRecordPath = join(output, 'export-record.json');
  const sourcePath = join(output, 'source.json');

  await writeAtomic(deformersPath, JSON.stringify(kraReferences(doc)) + '\n');
  await writeAtomic(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await writeAtomic(exportRecordPath, JSON.stringify({
    version: 1,
    sourceKra: doc.source!.document,
    canvas: doc.canvas,
    order: 'bottom-to-top',
    parts: doc.parts,
    shadowLayers: manifest.shadowLayers,
  }, null, 2) + '\n');
  const source: Record<string, string> = {
    sourceDocument: doc.source!.document,
    ...(manifest.sourceColor ? { sourceColor: manifest.sourceColor } : {}),
    ...(doc.source?.upstreamHeadModel ? { upstreamHeadModel: doc.source.upstreamHeadModel } : {}),
    ...(doc.source?.upstreamHeadPhysics ? { upstreamHeadPhysics: doc.source.upstreamHeadPhysics } : {}),
  };
  await writeAtomic(sourcePath, JSON.stringify({ version: 1, ...source }, null, 2) + '\n');

  return { doc, directory: output, path: deformersPath, manifestPath, exportRecordPath, sourcePath, manifest, source };
}
