import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { loadRigMaterials, parseKraCatalog, resolveStepKraPath, sha256 } from '../shared/deformer/materials.ts';
import { discoverRigSteps, isOfficialNineAxisStep } from '../shared/deformer/kra-catalog.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { inheritStepSnapshot, loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { Bbox, DeformerTreeDocument, KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { shadowBindingsPath } from '../nine-axis/angle-artwork.ts';
import {
  facialSpecialSpecs, facialTongueLayers, seedFacialRig, type FacialSpecialKind,
} from '../shared/facial-rig.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath, safeTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { ensureOuterTongueInKra, outerTongueIssues, syncTongueParents, type TonguePair } from './tongue.ts';

/** step01_artwork 复制到本步骤目录的独立五官画稿文件名。 */
export const facialArtworkKraName = 'character-facial.kra';

/** 原舌与外舌副本的稳定 UUID 记录。 */
export type FacialTongueRecord = { source: string; outer: string };

/** 上游工程记录，写入 step01_artwork、step02_clean-overlays 与 step03_preparation 的 source.json。 */
export type FacialSource = {
  version: 1;
  step: string;
  document: string;
  /** step01_artwork 复制前的上游 KRA 路径，用于判断上游画稿是否变化。 */
  upstreamDocument?: string;
  /** 本阶段持有的 shadows.json 相对路径（由 step01_artwork 从上游复制）。 */
  shadows?: string;
  /** 上游步骤文件的内容版本，用于判断下游继承是否过期。 */
  inputVersion?: string;
  artworkVersion?: string;
  mouthRest?: number;
  /** 稳定的原舌与外舌副本 UUID；缺少可用原舌时省略。 */
  tongue?: FacialTongueRecord;
  canvas: [number, number];
  preparedAt: string;
};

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

/** 归类出的特殊表情图案（脸红、眼泪、汗滴、生气、黑脸、特殊眼符号等），默认在 step01 隐藏。 */
export type FacialSpecialCandidate = FacialLayerCandidate & {
  kind: FacialSpecialKind;
  parameterId: string;
};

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
  complete: boolean;
  missing: FacialMissingPart[];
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
  /** 稳定的原舌与外舌副本 UUID；缺少可用原舌时省略。 */
  tongue?: FacialTongueRecord;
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
      groups.special.push({ ...candidate, kind: specialKind, parameterId: facialSpecialSpecs[specialKind].parameterId });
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

/**
 * 对照 part-layering 眼/脸/嘴先验，检查基础五官部件是否齐全。
 * 上眼记录「睫毛底（upper_eyelid）+ 睫毛（upper_eyelashes）+ 眼睑（eyelid_crease）」三层结构；
 * 若原画用星星眼等特殊图案代替了常规虹膜/高光，会在此明确标出，便于触发补绘兜底。
 */
export function auditFacialParts(groups: FacialPartsManifest['groups']): FacialPartsAudit {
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

  return { complete: missing.length === 0, missing, upperEye };
}

/** 读取 run.json 的分节完成状态；缺失或损坏时返回空对象。 */
async function sectionStatus(taskRoot: string): Promise<Record<string, { status?: string }>> {
  try {
    const run = JSON.parse(await readFile(join(taskRoot, 'run.json'), 'utf8'));
    return run?.sections ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return {};
  }
}

export async function stepContentVersion(taskRoot: string, step: string, artwork?: string): Promise<string> {
  const directory = join(taskRoot, step), parts: [string, string][] = [];
  const entries = await readdir(join(directory, 'forms'), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = ['deformers.json', 'parameters.json', 'physics.json', 'vtube.json',
    ...entries.filter(entry => entry.isFile() && entry.name.endsWith('.json')).map(entry => join('forms', entry.name)).sort()];
  for (const file of files) {
    const bytes = await readFile(join(directory, file)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (bytes) parts.push([file, sha256(bytes)]);
    if (file === 'parameters.json' && bytes) {
      const { bindings } = JSON.parse(bytes.toString('utf8')) as StepSnapshot['parameters'];
      const shared = new Set(bindings.map(binding => binding.source).filter(source => source.split('/').length > 2));
      for (const source of [...shared].sort()) {
        parts.push([posix.normalize(source), sha256(await readFile(await safeTaskPath(taskRoot, source)))]);
      }
    }
  }
  if (artwork) parts.push([artwork, await artworkVersion(taskRoot, artwork)]);
  return sha256(JSON.stringify(parts));
}

export async function currentFacialVerification(taskRoot: string, step: string): Promise<boolean> {
  try {
    const report = JSON.parse(await readFile(await safeTaskPath(taskRoot, posix.join(step, 'validation.json')), 'utf8'));
    return report?.stage === 'all' && typeof report.outputVersion === 'string'
      && report.outputVersion === await stepContentVersion(taskRoot, step);
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function artworkVersion(taskRoot: string, document: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(await safeTaskPath(taskRoot, document))) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * 查找已完成且包含 Cubism v3 快照的上游九轴步骤。
 * 步骤自身的完成标记，或所在 section 的完成状态，视为正式交付；
 * 身体九轴快照包含头部，优先于纯头部九轴。
 * @param taskRoot 任务根目录
 * @returns 相对任务根目录的步骤路径
 */
export async function discoverFacialUpstream(taskRoot: string): Promise<string> {
  const status = await sectionStatus(taskRoot);
  const candidates = (await discoverRigSteps(taskRoot)).filter(step => !step.startsWith('facial-rig/'));
  for (const step of candidates) {
    if (step === '.' || await isOfficialNineAxisStep(taskRoot, step, status)) return step;
  }
  throw Error(`未找到正式九轴快照${candidates.length ? '，尚未完成：' + candidates.join('、') : ''}。请先完成九轴。`);
}

/**
 * 读取指定步骤的完整快照，包括本地 form 文件。
 * @param taskRoot 任务根目录
 * @param step 相对任务根目录的步骤路径
 */
export async function readFacialSnapshot(taskRoot: string, step: string,
  documentOverride?: string): Promise<{ snapshot: StepSnapshot; document: string }> {
  const document = documentOverride ?? toTaskPath(taskRoot, await resolveStepKraPath(taskRoot, step));
  const { canvas, layers } = parseKraCatalog(await readFile(fromTaskPath(taskRoot, document)));
  const snapshot = await loadStepSnapshot(taskRoot, step, layers, { canvas, includeLocalForms: true });
  return { snapshot, document };
}

/** 读取步骤记录的 KRA 来源；优先读取 step03_preparation，再回退 step02_clean-overlays、step01_artwork 或旧版 step01_preparation。 */
export async function facialDocument(taskRoot: string): Promise<string | undefined> {
  return (await facialSource(taskRoot))?.document;
}

async function readSourceFile(path: string): Promise<FacialSource | undefined> {
  try {
    const source = JSON.parse(await readFile(path, 'utf8'));
    if (source?.version === 1 && typeof source.step === 'string' && typeof source.document === 'string') return source;
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function facialArtworkSource(taskRoot: string): Promise<FacialSource | undefined> {
  return readSourceFile(join(taskRoot, 'facial-rig/step01_artwork/source.json'));
}

export async function facialCleanOverlaysSource(taskRoot: string): Promise<FacialSource | undefined> {
  return readSourceFile(join(taskRoot, 'facial-rig/step02_clean-overlays/source.json'));
}

export async function facialSource(taskRoot: string): Promise<FacialSource | undefined> {
  return await readSourceFile(join(taskRoot, 'facial-rig/step91_legacy-preparation/source.json'))
    ?? await readSourceFile(join(taskRoot, 'facial-rig/step03_preparation/source.json'))
    ?? await readSourceFile(join(taskRoot, 'facial-rig/step02_clean-overlays/source.json'))
    ?? await readSourceFile(join(taskRoot, 'facial-rig/step01_artwork/source.json'))
    ?? await readSourceFile(join(taskRoot, 'facial-rig/step01_preparation/source.json'));
}

/**
 * 读取原舌与外舌副本记录；两者都存在时返回稳定 UUID。
 * @param layers 当前画稿图层
 * @returns 舌层 UUID 记录或 undefined
 */
function tongueRecord(layers: readonly KraLayerSnapshot[]): FacialTongueRecord | undefined {
  const { source, outer } = facialTongueLayers(layers);
  return source && outer ? { source: source.uuid, outer: outer.uuid } : undefined;
}

/**
 * 为步骤生成完整候选清单与舌层记录。
 * @param step 上游步骤标识
 * @param canvas 画布尺寸
 * @param layers 当前画稿图层
 * @param deformers 当前变形器树
 */
function facialManifest(step: string, canvas: readonly [number, number], layers: readonly KraLayerSnapshot[],
  deformers: StepSnapshot['deformers']): FacialPartsManifest {
  const groups = facialCandidates(layers, deformers);
  const tongue = tongueRecord(layers);
  return {
    version: 1, step, canvas: [canvas[0], canvas[1]],
    groups,
    audit: auditFacialParts(groups),
    ...(tongue ? { tongue } : {}),
  };
}

/**
 * KRA 准备/清理类步骤的共用逻辑（step01_artwork 与 step02_clean-overlays 复用）：
 * - 通过 inheritStepSnapshot 自动继承前驱的 deformers/parameters/physics/vtube（原址引用上游 forms，不新增参数）；
 * - 复制前驱 KRA 为本步 character-facial.kra，并成对复制 shadows.json（续跑保留已编辑副本）；
 * - step02 在口腔蒙版外、下唇上方准备默认隐藏的外舌副本；
 * - 输出本步 source.json 与 facial_parts_manifest.json。
 */
export async function prepareFacialKraStage(
  taskRoot: string,
  stepDir: string,
  predecessorStep: string,
  options: { upstreamStep?: string; upstreamDocument?: string; prepareOuterTongue?: boolean } = {},
): Promise<{ snapshot: StepSnapshot; source: FacialSource; manifest: FacialPartsManifest }> {
  const prevSource = await readSourceFile(join(taskRoot, predecessorStep, 'source.json'));
  const { snapshot: predecessor, document: predecessorDoc } = await readFacialSnapshot(
    taskRoot, predecessorStep, prevSource?.document,
  );
  const targetDir = join(taskRoot, stepDir);
  await mkdir(targetDir, { recursive: true });
  const document = posix.join(stepDir, facialArtworkKraName);
  const targetKra = fromTaskPath(taskRoot, document);
  if (!await hasFile(targetKra)) {
    await copyFile(fromTaskPath(taskRoot, predecessorDoc), targetKra);
  }
  let tongue: TonguePair | undefined;
  if (options.prepareOuterTongue) {
    const prepared = await ensureOuterTongueInKra(targetKra);
    if (prepared) tongue = prepared;
  }
  const siblingShadows = prevSource?.shadows ?? posix.join(posix.dirname(predecessorDoc), 'shadows.json');
  const upstreamShadows = await hasFile(fromTaskPath(taskRoot, siblingShadows))
    ? siblingShadows
    : shadowBindingsPath(taskRoot, predecessorStep);
  let shadows: string | undefined;
  const targetShadows = posix.join(stepDir, 'shadows.json');
  if (await hasFile(fromTaskPath(taskRoot, targetShadows))) {
    shadows = targetShadows;
  } else if (await hasFile(fromTaskPath(taskRoot, upstreamShadows))) {
    await copyFile(fromTaskPath(taskRoot, upstreamShadows), fromTaskPath(taskRoot, targetShadows));
    shadows = targetShadows;
  }
  const inherited = predecessorStep === '.'
    ? predecessor
    : await inheritStepSnapshot(taskRoot, predecessorStep, predecessor);
  const { canvas, layers } = parseKraCatalog(await readFile(targetKra));
  const snapshot: StepSnapshot = { ...inherited, canvas: [...canvas] as [number, number], layers };
  const pair = syncTongueParents(snapshot);
  if (options.prepareOuterTongue && pair.source && !pair.outer) {
    throw Error('原舌存在但未能准备外舌副本，请核对画稿的下唇图层与口腔蒙版');
  }
  const manifest = facialManifest(options.upstreamStep ?? prevSource?.step ?? predecessorStep, canvas, layers, snapshot.deformers);
  if (tongue && !manifest.tongue) manifest.tongue = { source: tongue.source, outer: tongue.outer };
  const saved = await readSourceFile(join(targetDir, 'source.json'));
  const inputVersion = await stepContentVersion(taskRoot, predecessorStep, predecessorDoc);
  const source: FacialSource = {
    version: 1,
    step: options.upstreamStep ?? prevSource?.step ?? predecessorStep,
    document,
    upstreamDocument: options.upstreamDocument ?? prevSource?.upstreamDocument ?? predecessorDoc,
    ...(shadows ? { shadows } : {}),
    inputVersion,
    artworkVersion: await artworkVersion(taskRoot, document),
    ...(manifest.tongue ? { tongue: manifest.tongue } : {}),
    canvas: [...canvas] as [number, number],
    preparedAt: saved?.inputVersion === inputVersion ? saved.preparedAt : new Date().toISOString(),
  };
  await writeAtomic(join(targetDir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  await saveStepSnapshot(taskRoot, stepDir, snapshot, { writableForms: [] });
  await writeAtomic(join(targetDir, 'facial_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { snapshot, source, manifest };
}

/** 准备 step01_artwork：继承上游九轴轻量表，复制 KRA 与 shadows.json 供 Krita agent 审计与按需补绘。 */
export async function prepareFacialArtwork(taskRoot: string, stepDir: string, upstreamStep: string) {
  return prepareFacialKraStage(taskRoot, stepDir, upstreamStep, { upstreamStep });
}

/** 准备 step02_clean-overlays：继承 step01_artwork 轻量表，复制 KRA 与 shadows.json，并准备默认隐藏的外舌副本。 */
export async function prepareFacialCleanOverlays(taskRoot: string, stepDir: string, artworkStep = 'facial-rig/step01_artwork') {
  return prepareFacialKraStage(taskRoot, stepDir, artworkStep, { prepareOuterTongue: true });
}

/**
 * KRA 修改类步骤（step01_artwork / step02_clean-overlays）在 Krita agent 完成后重新解析画稿，刷新审计清单与画稿哈希。
 */
export async function finalizeFacialArtwork(taskRoot: string, stepDir: string): Promise<{
  source: FacialSource;
  manifest: FacialPartsManifest;
}> {
  const saved = await readSourceFile(join(taskRoot, stepDir, 'source.json'));
  if (!saved) throw Error(`缺少 ${stepDir}/source.json`);
  // step02 保存后再次核对外舌副本：幂等补齐缺失副本，并阻止误改默认隐藏或蒙版归属。
  if (posix.basename(stepDir.replace(/\\/g, '/')) === 'step02_clean-overlays') {
    await ensureOuterTongueInKra(fromTaskPath(taskRoot, saved.document));
  }
  const { snapshot } = await readFacialSnapshot(taskRoot, stepDir, saved.document);
  syncTongueParents(snapshot);
  const issues = outerTongueIssues(snapshot.layers, snapshot.deformers);
  if (issues.length) throw Error(`外舌副本检查失败：${issues.join('；')}`);
  const manifest = facialManifest(saved.step, snapshot.canvas, snapshot.layers, snapshot.deformers);
  const source: FacialSource = {
    ...saved,
    artworkVersion: await artworkVersion(taskRoot, saved.document),
    ...(manifest.tongue ? { tongue: manifest.tongue } : {}),
    canvas: [...snapshot.canvas] as [number, number],
  };
  if (!source.tongue) delete source.tongue;
  await saveStepSnapshot(taskRoot, stepDir, snapshot, { writableForms: [] });
  await writeAtomic(join(taskRoot, stepDir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  await writeAtomic(join(taskRoot, stepDir, 'facial_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { source, manifest };
}

export type FacialRepairCallback = (context: {
  taskRoot: string;
  stepDir: string;
  document: string;
  manifest: FacialPartsManifest;
}) => Promise<{ document?: string; layers?: readonly KraLayerSnapshot[] } | void>;

/**
 * 准备 step01：复制上游累计快照并补齐五官契约。
 * 重复执行时保留已制作的姿势，只补缺失参数与绑定。
 * 当基础五官部件齐全时直接跳过补绘；仅在 audit.complete === false 且提供 repair 回调时触发补绘兜底。
 * @param taskRoot 任务根目录
 * @param stepDir 本步骤相对任务根目录的路径
 * @param upstreamStep 上游步骤路径
 */
export async function prepareFacialRig(taskRoot: string, stepDir: string, upstreamStep: string,
  options: { mouthRest?: number; krita?: string; materialBounds?: boolean; documentOverride?: string; repair?: FacialRepairCallback } = {}): Promise<StepSnapshot> {
  const cleanStep = await facialCleanOverlaysSource(taskRoot);
  const artworkStep = cleanStep ?? await facialArtworkSource(taskRoot);
  const hasBrowsStep = await hasFile(join(taskRoot, 'facial-rig/step04_brows/parameters.json'));
  const hasMouthStep = await hasFile(join(taskRoot, 'facial-rig/step03_mouth/parameters.json'));
  const predecessorStep = hasBrowsStep && cleanStep && cleanStep.step === upstreamStep
    ? 'facial-rig/step04_brows'
    : hasMouthStep && cleanStep && cleanStep.step === upstreamStep
      ? 'facial-rig/step03_mouth'
      : cleanStep && cleanStep.step === upstreamStep
        ? 'facial-rig/step02_clean-overlays'
        : artworkStep && artworkStep.step === upstreamStep
          ? 'facial-rig/step01_artwork'
          : upstreamStep;
  const documentOverride = options.documentOverride ?? (artworkStep?.step === upstreamStep ? artworkStep.document : undefined);
  const { snapshot: upstream, document: resolvedDocument } = await readFacialSnapshot(taskRoot, predecessorStep, documentOverride);
  const upstreamDocument = artworkStep?.step === upstreamStep ? (artworkStep.upstreamDocument ?? resolvedDocument) : resolvedDocument;
  const saved = await readSourceFile(join(taskRoot, stepDir, 'source.json'));
  const mouthRest = options.mouthRest ?? upstream.parameters.parameters.find(spec => spec.id === 'ParamMouthOpenY')?.default
    ?? saved?.mouthRest ?? 0;
  // Root-local forms have no task-relative step owner. Keep those embedded.
  const inherited = predecessorStep === '.' ? upstream : await inheritStepSnapshot(taskRoot, predecessorStep, upstream);
  const baseSeeded = seedFacialRig(inherited, mouthRest);
  let document = resolvedDocument;
  let layers = options.materialBounds
    ? (await loadRigMaterials(taskRoot, join(taskRoot, stepDir), { kraPath: document, krita: options.krita })).layers
    : baseSeeded.layers;
  let groups = facialCandidates(layers, baseSeeded.deformers);
  let audit = auditFacialParts(groups);
  if (!audit.complete && options.repair) {
    const repaired = await options.repair({
      taskRoot, stepDir, document,
      manifest: { version: 1, step: upstreamStep, canvas: [...baseSeeded.canvas] as [number, number], groups, audit },
    });
    if (repaired?.document) document = repaired.document;
    if (repaired?.layers) {
      layers = [...repaired.layers];
    } else if (repaired?.document) {
      layers = options.materialBounds
        ? (await loadRigMaterials(taskRoot, join(taskRoot, stepDir), { kraPath: document, krita: options.krita })).layers
        : parseKraCatalog(await readFile(fromTaskPath(taskRoot, document))).layers;
    }
    groups = facialCandidates(layers, baseSeeded.deformers);
    audit = auditFacialParts(groups);
  }
  const seeded = layers === baseSeeded.layers ? baseSeeded : { ...baseSeeded, layers: [...layers] };
  const pair = syncTongueParents(seeded);
  if (pair.source && !pair.outer) {
    throw Error('五官画稿缺少外舌副本，请重新运行 facial-rig/step02_clean-overlays 准备舌层。');
  }
  groups = facialCandidates(layers, seeded.deformers);
  audit = auditFacialParts(groups);
  const tongue = pair.source && pair.outer ? { source: pair.source.uuid, outer: pair.outer.uuid } : undefined;
  const inputVersion = await stepContentVersion(taskRoot, upstreamStep, document);
  if (!saved && await hasFile(join(taskRoot, stepDir, 'parameters.json')) && await hasFile(join(taskRoot, stepDir, 'deformers.json'))) {
    const { snapshot } = await readFacialSnapshot(taskRoot, stepDir, document);
    const comparable = (value: StepSnapshot) => ({ ...value, forms: Object.fromEntries(value.forms) });
    if (!equalJson(comparable(snapshot), comparable(seeded))) {
      throw Error('现有五官准备快照缺少来源记录，且与当前九轴输入不一致。请恢复原 source.json 或重试准备步骤。');
    }
  }
  const source: FacialSource = {
    version: 1, step: upstreamStep, document, upstreamDocument,
    ...(artworkStep?.shadows ? { shadows: artworkStep.shadows } : {}),
    inputVersion, artworkVersion: await artworkVersion(taskRoot, document),
    mouthRest, ...(tongue ? { tongue } : {}), canvas: [...seeded.canvas] as [number, number],
    preparedAt: saved?.inputVersion === inputVersion ? saved.preparedAt : new Date().toISOString(),
  };
  const manifest: FacialPartsManifest = {
    version: 1, step: upstreamStep, canvas: [...seeded.canvas] as [number, number],
    groups,
    audit,
    ...(tongue ? { tongue } : {}),
  };
  // Persist provenance first so a partial snapshot can be reconstructed on restart.
  await writeAtomic(join(taskRoot, stepDir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  await saveStepSnapshot(taskRoot, stepDir, seeded, { writableForms: [...seeded.forms.keys()] });
  await writeAtomic(join(taskRoot, stepDir, 'facial_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return seeded;
}
