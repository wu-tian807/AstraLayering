import { modelSteps } from '../workflow/model-files.ts';
import { loadRigMaterials, parseKraCatalog, type RigLayerExporter } from '../shared/deformer/materials.ts';
import { paintHierarchy } from '../shared/deformer/paint.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { loadAuthoringSnapshot } from '../shared/deformer/snapshot.js';
import type { Bbox, DeformerTreeDocument, KraLayerSnapshot, ObjectSnapshot } from '../shared/deformer/types.js';
import { safeTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

/** 按名称归类后的五官候选图层，供 agent 确认实际 UUID。 */
export type FacialLayerCandidate = {
  uuid: string;
  name: string;
  path: string;
  side?: 'left' | 'right';
  /** 图层绘制范围，省去 agent 反复扫描大量 JSON。 */
  bbox?: Bbox;
  /** 最近的父级变形器，用于确认承载节点。 */
  parentDeformer?: string;
  /** 上游裁切来源图层，用于核对眼白/虹膜与口内遮挡。 */
  clipBy?: string[];
  /** 当前 ArtMesh 网格密度；未覆盖时为默认 2×2。 */
  mesh?: [number, number];
};

/** 画稿候选只记录图案类别。step02_clean-overlays 在 Krita 中处理默认显隐。 */
type FacialSpecialKind = 'blush' | 'tear' | 'sweat' | 'anger' | 'gloom' | 'specialEye' | 'tongueOut' | 'symbol';
type FacialSpecialCandidate = FacialLayerCandidate & { kind: FacialSpecialKind };

/** 缺失的基础五官部件记录（用于原画缺少常规瞳孔/高光/眉/唇/口腔时的兜底补绘）。 */
export type FacialMissingPart = {
  region: 'eye' | 'brow' | 'mouth';
  side?: 'left' | 'right';
  part: 'upper_eyelid' | 'sclera' | 'iris' | 'highlight' | 'eyebrow' | 'upper_lip' | 'lower_lip' | 'mouth_interior';
  /** 是否疑似被同侧特殊眼符号（如星星眼、爱心眼）替代。 */
  replacedBySpecial?: boolean;
};

/** 单眼上缘三层结构检查（睫毛底 + 睫毛 + 眼睑），与 part-layering 眼部先验统一。 */
export type UpperEyeStructure = {
  eyelid: boolean;
  lashes: boolean;
  crease: boolean;
};

/** step01 对基础五官部件完整性的检查摘要。 */
export type FacialPartsAudit = {
  /** 仅表示基础部件齐全。开口是否可用由画稿审计结合实际遮挡判断。 */
  complete: boolean;
  missing: FacialMissingPart[];
  emptyMasks: { uuid: string; name: string; affected: string[] }[];
  upperEye: {
    left: UpperEyeStructure;
    right: UpperEyeStructure;
  };
};

/** step01 输出的候选清单。 */
export type FacialPartsManifest = {
  version: 1;
  step: string;
  canvas: [number, number];
  groups: {
    eye: FacialLayerCandidate[];
    brow: FacialLayerCandidate[];
    mouth: FacialLayerCandidate[];
    special: FacialSpecialCandidate[];
  };
  audit: FacialPartsAudit;
};

/** 由图层父子关系还原可读路径。 */
function pathMap(layers: readonly KraLayerSnapshot[]): Map<string, string> {
  const byId = new Map(layers.map(layer => [layer.uuid, layer])), paths = new Map<string, string>();
  const resolve = (uuid: string): string => {
    const cached = paths.get(uuid);
    if (cached) return cached;
    const layer = byId.get(uuid)!;
    const value = layer.parentUuid && byId.has(layer.parentUuid)
      ? resolve(layer.parentUuid) + '/' + layer.name : layer.name;
    paths.set(uuid, value);
    return value;
  };
  for (const layer of layers) resolve(layer.uuid);
  return paths;
}

/** 开口拟合与网格压缩检查使用相同的图层名称。 */
export const openingLayers = {
  sclera: /(?:^|\/)\s*(?:sclera|eye[ _-]?white|眼白)\s*$/i,
  interior: /(?:^|\/)\s*(?:mouth[ _-]?interior|oral[ _-]?cavity|口腔)\s*$/i,
};

/** 按路径判断左右；无法判断时保持未指定，由 agent 结合原画确认。 */
function sideOf(path: string): FacialLayerCandidate['side'] {
  if (/(^|[^a-z])left([^a-z]|$)|左/i.test(path)) return 'left';
  if (/(^|[^a-z])right([^a-z]|$)|右/i.test(path)) return 'right';
  return undefined;
}

/** 非脸部配饰/服饰路径，避免把发夹、衣饰上的爱心/星星等误判为面部表情符号。 */
const nonFacialOverlayPath = /(?:^|\/)(?:head_accessories|hair_?accessories|hair_?clip|accessories|clothes|outfit|jacket|coat|skirt|dress|sleeve|ribbon|bow|shoe|sock|leg|arm|hand|body)(?=$|\/|[_ -])|发夹|发饰|头饰|耳环|项链|服装|外套|裙|袖|蝴蝶结|鞋|袜/i;

/** 显式特殊表情图案匹配规则（不含原画常驻底妆腮红/脸底）。 */
const specialOverlayPatterns: readonly [FacialSpecialKind, RegExp][] = [
  ['specialEye', /星星眼|爱心眼|心形眼|蚊香眼|晕晕眼|豆豆眼|钱眼|美元眼|人民币眼|(?:^|[^a-z])(?:star_?eyes?|heart_?eyes?|spiral_?eyes?|dizzy_?eyes?|dot_?eyes?)(?=$|[^a-z])/i],
  ['tongueOut', /外舌头?|吐舌|伸舌|(?:^|[^a-z])(?:tongue_?out|protruding_?tongue|sticking_?tongue)(?=$|[^a-z])/i],
  ['tear', /眼泪|泪目|泪珠|流泪|哭泣|(?:^|[^a-z])(?:tears?|tear_?drops?|crying)(?=$|[^a-z])/i],
  ['sweat', /汗滴|流汗|冷汗|大汗|(?:^|[^a-z])(?:sweat(?:_?drops?)?)(?=$|[^a-z])/i],
  ['anger', /生气|怒筋|青筋|愤怒|井字|(?:^|[^a-z])(?:anger(?:_?mark)?|angry|vein)(?=$|[^a-z])/i],
  ['gloom', /黑脸|阴沉|黑线|额头阴影|(?:^|[^a-z])(?:gloom|dark_?face|shadow_?face|forehead_?shadow)(?=$|[^a-z])/i],
  ['symbol', /问号|感叹号|无语|省略号|表情符号|(?:^|[^a-z])(?:question_?mark|exclamation_?mark|speechless|emotion_?mark|facial_?symbol)(?=$|[^a-z])/i],
  ['blush', /脸红|害羞|羞涩|红晕|(?:^|[^a-z])(?:blush(?:es)?|shy(?:ness)?|tere)(?=$|[^a-z])/i],
];

function specialOverlayKind(path: string, name: string): FacialSpecialKind | undefined {
  if (nonFacialOverlayPath.test(path)) return undefined;
  // 原图自带的底妆腮红属于角色底色，不在基础五官阶段隐藏。
  if (/腮红|底妆|face_?base|cheek_?base/i.test(name)) return undefined;
  for (const [kind, pattern] of specialOverlayPatterns) {
    if (pattern.test(path)) return kind;
  }
  return undefined;
}

/**
 * 从 KRA 图层名和路径提取眼、眉、嘴候选与需默认隐藏的特殊表情图案。
 * 只作为索引，仍需 agent 核对透明像素与遮挡关系。
 * @param layers 原生图层目录
 * @param tree 变形器树；提供时补充父级、裁切与网格摘要
 * @returns 分组后的候选清单
 */
export function facialCandidates(layers: readonly KraLayerSnapshot[],
  tree?: DeformerTreeDocument): FacialPartsManifest['groups'] {
  const paths = pathMap(layers);
  const groups: FacialPartsManifest['groups'] = { eye: [], brow: [], mouth: [], special: [] };
  for (const layer of layers) {
    if (layer.nodeType !== 'paintlayer' || !layer.bbox) continue;
    const path = paths.get(layer.uuid) ?? layer.name;
    // A cast shadow belongs to its caster. Its receiver name can contain 眉心 or 眼白.
    if (/^\s*(?:\d+\s+)?投影\s*\/.*→/.test(layer.name)) continue;
    const override = tree?.layerOverrides?.[layer.uuid];
    const candidate: FacialLayerCandidate = {
      uuid: layer.uuid, name: layer.name, path, side: sideOf(path), bbox: layer.bbox,
      parentDeformer: tree?.parents?.[layer.uuid],
      ...(override?.clip?.by?.length ? { clipBy: override.clip.by } : layer.alphaInheritedFrom?.length ? { clipBy: layer.alphaInheritedFrom } : {}),
      mesh: override?.mesh ?? [2, 2],
    };
    // 先分流特殊表情图案（如星星眼、泪目、脸红、汗滴），避免混入常规眼/眉/嘴候选。
    const specialKind = specialOverlayKind(path, layer.name);
    if (specialKind) {
      groups.special.push({ ...candidate, kind: specialKind });
      continue;
    }
    // 先判断眉毛：eyebrow 同时包含 eye 与 brow，必须避免归入眼部。
    if (/brow|眉/i.test(path)) groups.brow.push(candidate);
    else if (openingLayers.sclera.test(layer.name)
      || /(?:^|[^a-z])(?:eyes?|eyelids?|eyelash(?:es)?|iris|sclera|pupil)(?=$|[^a-z])|眼|睫毛/i.test(path)) groups.eye.push(candidate);
    else if (openingLayers.interior.test(layer.name)
      || /(?:^|[^a-z])(?:mouth|lips?|teeth|tongue|oral)(?=$|[^a-z])|嘴|唇|口腔|口型|牙|舌/i.test(path)) groups.mouth.push(candidate);
  }
  return groups;
}

const eyeRolePatterns = {
  upper_eyelid: /upper_?eyelid|上眼睑|上眼线|睫毛底/i,
  upper_eyelashes: /upper_?eyelash(?:es)?|上睫毛|睫毛簇/i,
  eyelid_crease: /eyelid_?crease|双眼皮|眼睑折痕|上眼睑线/i,
  sclera: /sclera|eye[ _-]?white|眼白/i,
  iris: /iris|pupil|虹膜|瞳孔|眼珠/i,
  highlight: /highlight|高光/i,
};

const mouthRolePatterns = {
  upper_lip: /upper_?lip|上唇/i,
  lower_lip: /lower_?lip|下唇/i,
  mouth_interior: /mouth[ _-]?interior|oral[ _-]?cavity|口腔/i,
};

// The paint stack determines which group masks apply. A masked paint layer's
// empty projection alone cannot tell us whether its mask or its artwork is empty.
function emptyOpeningMasks(groups: FacialPartsManifest['groups'], layers: readonly KraLayerSnapshot[]) {
  const { siblings, groups: masked } = paintHierarchy(layers);
  const candidates = new Set([...groups.eye, ...groups.mouth].map(layer => layer.uuid));
  const affectedBy = (parent: string): string[] => (siblings.get(parent) ?? []).flatMap(layer => {
    if (!layer.effectiveVisible || !layer.effectiveOpacity) return [];
    if (layer.nodeType === 'grouplayer') return affectedBy(layer.uuid);
    return candidates.has(layer.uuid) ? [layer.uuid] : [];
  });
  const emptyMasks: FacialPartsAudit['emptyMasks'] = [];
  for (const [id, group] of masked) {
    if (!group.empty) continue;
    const affected = affectedBy(id);
    if (!affected.length) continue;
    for (const { uuid, name, maskBounds } of group.masks) {
      if (maskBounds === null) emptyMasks.push({ uuid, name, affected });
    }
  }
  return emptyMasks;
}

/**
 * 对照 part-layering 眼/脸/嘴先验，检查基础五官部件是否齐全。
 * 上眼记录「睫毛底（upper_eyelid）+ 睫毛（upper_eyelashes）+ 眼睑（eyelid_crease）」三层结构；
 * 若原画用星星眼等特殊图案代替了常规虹膜/高光，会在此明确标出，便于触发补绘兜底。
 */
export function auditFacialParts(groups: FacialPartsManifest['groups'], layers: readonly KraLayerSnapshot[]): FacialPartsAudit {
  const missing: FacialMissingPart[] = [];
  const upperEye: FacialPartsAudit['upperEye'] = {
    left: { eyelid: false, lashes: false, crease: false },
    right: { eyelid: false, lashes: false, crease: false },
  };
  const hasSpecialEye = (side: 'left' | 'right') =>
    groups.special.some(item => item.kind === 'specialEye' && (!item.side || item.side === side));

  for (const side of ['left', 'right'] as const) {
    const sideEyes = groups.eye.filter(item => item.side === side);
    if (sideEyes.length || hasSpecialEye(side)) {
      const has = (pattern: RegExp) => sideEyes.some(item => pattern.test(item.name) || pattern.test(item.path));
      const hasEyelid = has(eyeRolePatterns.upper_eyelid);
      const hasLashes = has(eyeRolePatterns.upper_eyelashes);
      const hasCrease = has(eyeRolePatterns.eyelid_crease);
      upperEye[side] = { eyelid: hasEyelid, lashes: hasLashes, crease: hasCrease };
      const replaced = hasSpecialEye(side);
      if (!hasEyelid && !hasLashes) missing.push({ region: 'eye', side, part: 'upper_eyelid' });
      if (!has(eyeRolePatterns.sclera)) missing.push({ region: 'eye', side, part: 'sclera' });
      if (!has(eyeRolePatterns.iris)) missing.push({ region: 'eye', side, part: 'iris', ...(replaced ? { replacedBySpecial: true } : {}) });
      if (replaced && !has(eyeRolePatterns.highlight)) {
        missing.push({ region: 'eye', side, part: 'highlight', replacedBySpecial: true });
      }
    } else if (groups.eye.length === 0) {
      missing.push({ region: 'eye', side, part: 'upper_eyelid' });
      missing.push({ region: 'eye', side, part: 'sclera' });
      missing.push({ region: 'eye', side, part: 'iris' });
    }

    const sideBrows = groups.brow.filter(item => item.side === side);
    if (!sideBrows.length && !groups.brow.some(item => !item.side)) {
      missing.push({ region: 'brow', side, part: 'eyebrow' });
    }
  }

  if (groups.mouth.length) {
    const hasMouth = (pattern: RegExp) => groups.mouth.some(item => pattern.test(item.name) || pattern.test(item.path));
    if (!hasMouth(mouthRolePatterns.upper_lip)) missing.push({ region: 'mouth', part: 'upper_lip' });
    if (!hasMouth(mouthRolePatterns.lower_lip)) missing.push({ region: 'mouth', part: 'lower_lip' });
    if (!hasMouth(mouthRolePatterns.mouth_interior)) missing.push({ region: 'mouth', part: 'mouth_interior' });
  } else {
    missing.push({ region: 'mouth', part: 'upper_lip' });
    missing.push({ region: 'mouth', part: 'lower_lip' });
    missing.push({ region: 'mouth', part: 'mouth_interior' });
  }

  return { complete: missing.length === 0, missing, upperEye, emptyMasks: emptyOpeningMasks(groups, layers) };
}

export async function discoverFacialUpstream(root: string): Promise<string> {
  const upstream = (await modelSteps(root, true)).find(entry => /^(body-)?nine-axis\//.test(entry.step));
  if (!upstream) throw Error('未找到正式九轴模型，请先完成九轴。');
  return upstream.step;
}

export async function readFacialModel(root: string, options?: {
  injectedAgents?: boolean; materialBounds?: boolean; krita?: string; exporter?: RigLayerExporter;
}) {
  const path = await safeTaskPath(root, kraTaskPaths.characterAssembled);
  const { canvas, layers } = !options || options.injectedAgents && !options.materialBounds
    ? parseKraCatalog(await readFile(path))
    : await loadRigMaterials(root, '.', { kraPath: path, krita: options.krita, exporter: options.exporter });
  return loadAuthoringSnapshot(root, '.', layers, { canvas, includeLocalForms: true });
}

export async function writeFacialManifest(root: string, upstream: string, snapshot: ObjectSnapshot) {
  const groups = facialCandidates(snapshot.layers, snapshot.deformers);
  const manifest: FacialPartsManifest = { version: 1, step: upstream, canvas: snapshot.canvas, groups,
    audit: auditFacialParts(groups, snapshot.layers) };
  await writeAtomic(join(root, 'facial_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
