import { readFile } from 'node:fs/promises';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { sourceFile } from '../workflow/export.ts';
import type { TaskRun } from '../workflow/state.ts';
import { headModelCandidates, headSnapshotSteps, nineAxisArtifacts, previousHeadPath } from '../shared/nine-axis.ts';
import { headSnapshotFiles, nativeHeadStep } from '../shared/step-deliveries.ts';
import { hasPreparedHead, preparedHeadCoupling, preparedHeadModels, preparedHeadPhysics } from '../shared/head-archive.ts';
import { bodyStages } from '../body-nine-axis/physics-stage.ts';
import { snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import { bodyNineAxisArtifacts } from '../shared/body-nine-axis.ts';
import { normalDepthDirectory, legacyNormalDepthDirectory, shadowArtifacts } from '../shared/shadow.ts';
import { hasHeadSecondaryCoupling, validateHeadCouplingDocument, validateHeadNineAxis, nodes } from '../shared/nine-axis-model.js';
import { hasBodySecondaryCoupling, validateBodyNineAxis } from '../shared/body-nine-axis-model.js';
import { validatePhysics } from '../shared/physics.js';
import { kraLayers } from '../shadow/delivery.ts';
import { savedLayerVisible } from '../nine-axis/materials.ts';
import { layerPartName } from '../shared/layer-names.ts';
import { parseXml } from '../shared/xml.ts';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { discoverRigSteps, isOfficialNineAxisStep, parseRigCatalog, resolveStepKraPath } from '../shared/deformer/kra-catalog.ts';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
import { facialRigSteps } from '../shared/facial-rig.ts';
import { currentFacialVerification, facialArtworkSource, facialSource, stepContentVersion } from '../facial-rig/preparation.ts';
import { readInheritance } from '../facial-rig/inheritance.ts';

export type Diagnostic = { severity: 'info' | 'loss' | 'blocker'; code: string; message: string; objectId?: string };
export type Shadow = { id: string; shadowLayerUuid: string; clipBaseLayerUuid?: string;
  casterLayerUuids: string[]; receiverLayerUuids: string[]; follow?: string; blendMode?: string };
export const uuidKey = (value?: string) => value?.replace(/[{}]/g, '').toLowerCase() ?? '';
export const inheritsAlpha = (layer: Record<string, string>) =>
  layer.alphainherit === '1' || layer.colorspacename === 'RGBA' && layer.channelflags === '1110';
export const supportedPaint = new Set(['paintlayer', 'shapelayer', 'filelayer', 'clonelayer', 'generatorlayer']);
export const supportedBlend = (blend?: string) => !blend || ['normal', 'over', 'multiply', 'add', 'linear_dodge'].includes(blend);

const headModels = [...headModelCandidates, nineAxisArtifacts.angleXYDeformers];
const bodyModels = [bodyNineAxisArtifacts.bodyLeanDeformers, bodyNineAxisArtifacts.bodyZDeformers,
  bodyNineAxisArtifacts.bodyXDeformers, bodyNineAxisArtifacts.bodyYDeformers];

async function requireFile(root: string, path: string) {
  const file = await sourceFile(root, path);
  if (!file) throw Error('完成记录缺少正式产物：' + path);
  return file;
}

async function officialJson(root: string, path: string) {
  if (!await sourceFile(root, posix.join(posix.dirname(path), '.completed'))) return;
  return JSON.parse(await readFile(await requireFile(root, path), 'utf8'));
}

async function latestModel(root: string, paths: string[]) {
  for (const path of paths) {
    const result = await officialJson(root, path);
    if (result !== undefined) return result;
  }
}

export async function readCubismSources(root: string, run: TaskRun) {
  const discovered = await discoverRigSteps(root);
  const officialUpstream = async () => {
    for (const step of discovered) {
      if (step === '.' || await isOfficialNineAxisStep(root, step, run.sections)) return step;
    }
  };
  let staleFacial = false;
  const usable = async (step: string) => {
    if (step === '.') return true;
    if (step.startsWith('facial-rig/')) {
      const modernFinal = step === 'facial-rig/step09_expressions' || step === 'facial-rig/step08_facial-vtube';
      if ((!modernFinal && step !== 'facial-rig/step95_legacy-verify' && step !== 'facial-rig/step08_verify' && step !== 'facial-rig/step07_verify' && step !== 'facial-rig/step06_verify')
        || !await sourceFile(root, posix.join(step, '.completed'))) return false;
      const source = modernFinal ? await facialArtworkSource(root) : await facialSource(root);
      if (!source) {
        staleFacial = true;
        return false;
      }
      const upstream = await officialUpstream();
      const upstreamDoc = source.upstreamDocument ?? source.document;
      if (upstream === undefined || source.step !== upstream || upstreamDoc !== await resolveStepKraPath(root, upstream)
        || (source.inputVersion !== undefined && source.inputVersion !== await stepContentVersion(root, upstream, upstreamDoc))) {
        staleFacial = true;
        return false;
      }
      if (source.inputVersion === undefined) return true;
      const stepsToCheck = modernFinal
        ? facialRigSteps.slice(0, facialRigSteps.indexOf(posix.basename(step) as (typeof facialRigSteps)[number]) + 1)
        : facialRigSteps.filter(id => id !== 'step09_expressions');
      let previous: string | undefined;
      for (const id of stepsToCheck) {
        const current = posix.join('facial-rig', id);
        const needsInheritance = previous && id !== 'step02_clean-overlays' && id !== 'step05_eye-detail' && id !== 'step91_legacy-preparation';
        const reusable = await sourceFile(root, posix.join(current, '.completed'))
          && (!needsInheritance || (await readInheritance(root, current))?.version === await stepContentVersion(root, previous!));
        if (!reusable) {
          staleFacial = true;
          return false;
        }
        previous = current;
      }
      if (modernFinal) return true;
      staleFacial = !await currentFacialVerification(root, step);
      return !staleFacial;
    }
    return isOfficialNineAxisStep(root, step, run.sections);
  };
  const ordered = [
    ...discovered.filter(s => s === 'facial-rig/step09_expressions' || s === 'facial-rig/step08_facial-vtube'),
    ...discovered.filter(s => s !== 'facial-rig/step09_expressions' && s !== 'facial-rig/step08_facial-vtube'),
  ];
  let rigStep: string | undefined;
  for (const step of ordered) {
    if (await usable(step)) {
      rigStep = step;
      break;
    }
  }
  // Discovery skips broken table pairs. Never silently fall back to an older
  // face-only model if a later completed native head snapshot lost a table.
  if (rigStep !== '.' && !rigStep?.startsWith('facial-rig/')) {
    for (const stage of bodyStages.toReversed()) {
      if (!await sourceFile(root, stage.path + '/.completed')) continue;
      await snapshotFiles(root, stage, true);
      if (rigStep !== stage.path) throw Error('已完成的身体模型无法读取：' + stage.path);
      break;
    }
  }
  const nine = join(root, 'nine-axis');
  for (const id of headSnapshotSteps.toReversed()) {
    const path = 'nine-axis/' + id;
    if (rigStep && rigStep !== '.' && (!rigStep.startsWith('nine-axis/') || rigStep > path)) break;
    if (rigStep !== path && !await sourceFile(root, path + '/.completed')) continue;
    if (!await nativeHeadStep(nine, id)) continue;
    await headSnapshotFiles(nine, id, true);
    if (rigStep !== path) throw Error('已完成的模型无法读取：' + path);
    break;
  }
  const prepared = !rigStep && await hasPreparedHead(root);
  const [rawHead, rawBody, rawPhysics, rawCoupling] = rigStep ? [] : await Promise.all([
    latestModel(root, prepared ? preparedHeadModels : headModels), latestModel(root, bodyModels),
    latestModel(root, prepared ? [preparedHeadPhysics] : [nineAxisArtifacts.headPhysics, previousHeadPath(nineAxisArtifacts.headPhysics)]),
    prepared ? latestModel(root, [preparedHeadCoupling]) : undefined,
  ]);
  const head = rawHead ? validateHeadNineAxis(rawHead) : undefined;
  const body = rawBody ? validateBodyNineAxis(rawBody) : undefined;
  const physics = rawPhysics ? validatePhysics(rawPhysics, head) : undefined;
  if (!rigStep && run.to === 'nine-axis' && (!head || !physics && !run.archive)) {
    throw Error('头部九轴路线缺少已完成的九轴模型或物理产物');
  }
  if (rawCoupling && head) head.secondaryCoupling = validateHeadCouplingDocument(rawCoupling).secondaryCoupling;
  const shadowDoc = rigStep ? undefined : await officialJson(root, shadowArtifacts.bindings);
  const shadows: Shadow[] = shadowDoc?.shadows ?? [];
  const fallback = shadowDoc ? shadowArtifacts.maskDocument : kraTaskPaths.characterAssembled;
  const locations = [head?.source?.document, body?.source?.document].filter((path): path is string => Boolean(path));
  const files = await Promise.all(locations.map(path => requireFile(root, relative(root, resolve(root, path)).split(sep).join('/'))));
  if (new Set(files).size > 1) throw Error('头部和身体九轴绑定了不同的 KRA，请从同一份已保存 KRA 交付');
  const document = files[0] ?? await requireFile(root, rigStep ? await resolveStepKraPath(root, rigStep) : fallback);
  // Read the ZIP directory and XML only. PNG and Krita decoding are deferred.
  const entry = unzipSync(await readFile(document), { filter: file => {
    if (file.name !== 'maindoc.xml') return false;
    if (file.originalSize > 4_000_000) throw Error('KRA 元数据过大');
    return true;
  } })['maindoc.xml'];
  if (!entry) throw Error('KRA 缺少 maindoc.xml');
  const xml = strFromU8(entry), image = parseXml(xml).getElementsByTagName('IMAGE')[0];
  const width = Number(image?.getAttribute('width')), height = Number(image?.getAttribute('height'));
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw Error('KRA 画布尺寸无效');
  const layers = kraLayers(xml);
  const rig = rigStep ? await loadStepSnapshot(root, rigStep, parseRigCatalog(xml, layers).layers, { canvas: [width, height] }) : undefined;
  const diagnostics: Diagnostic[] = [];
  const add = (code: string, message: string, objectId?: string, severity: Diagnostic['severity'] = 'loss') =>
    diagnostics.push({ code, message, objectId, severity });
  if (staleFacial) add('FACIAL_RIG_STALE', '五官验收对应的上游或快照已变化，当前选用最近正式九轴模型');
  const names = Map.groupBy([...layers], ([, layer]) => layerPartName(layer.name ?? '').name);
  for (const model of [head, body]) for (const part of model?.parts ?? []) {
    if (part.material === 'transparent') continue;
    const candidates = names.get(part.id) ?? [];
    part.uuid = uuidKey(part.uuid || (candidates.length === 1 ? candidates[0][0] : undefined));
    if (!layers.has(part.uuid)) add('MISSING_LAYER_UUID', `九轴部件 ${part.id} 找不到绑定的 KRA 图层`, part.id, 'blocker');
  }
  if (run.normalDepth || run.shadowMode === 'normal-depth' || await sourceFile(root, normalDepthDirectory + '/.completed')
    || await sourceFile(root, legacyNormalDepthDirectory + '/.completed')) {
    add('UNSUPPORTED_NORMAL_DEPTH', '2.5D 动态光照贴图不会写入 Cubism');
  }
  if (head?.secondaryCoupling && hasHeadSecondaryCoupling(head)) {
    add('NONLINEAR_HEAD_COUPLING', '头部联动曲线会省略，保留各轴独立控制');
  }
  if (body && (hasBodySecondaryCoupling(body) || body.headCoupling && Object.values(body.headCoupling.gain ?? {}).some(Boolean))) {
    add('BODY_PARAMETER_COUPLING', '头身自动参数联动会省略，身体挂载头部的几何关系仍保留');
  }
  if (body?.yDynamics || body?.leanDynamics) add('BODY_SPRING_DYNAMICS', '身体弹簧会省略，保留静态关键形');
  if (body?.squatShadow) add('SQUAT_SHADOW_APPROXIMATED', '下蹲阴影转换为随身体 Y 轴变化的乘算图层', undefined, 'info');
  if (head && nodes(head).some(node => node.parameterInterpolation?.x === 'ellipse')) {
    add('ELLIPSE_KEYFORM_SAMPLED', '椭圆插值使用加密关键形近似', undefined, 'info');
  }
  if (physics?.groups.some(group => group.enabled !== false && (group.inputs.some(item => item.type === 'y')
    || group.outputs.some(item => item.type === 'y') || group.primitives.some(p => p.verticalAmplitude || p.type === 'sway' && p.flare)))) {
    add('PHYSICS_Y_APPROXIMATED', '物理垂直输入、输出与弹簧通过横向摆锤通道近似', undefined, 'info');
  }
  if (physics?.groups.some(group => group.enabled !== false && (group.inputs.some(item => item.scale !== undefined || item.normalization)
    || group.gravity || group.wind || group.primitives.some(p => p.type === 'jelly' && p.squash)))) {
    add('PHYSICS_ENGINE_APPROXIMATED', '物理输入归一化、分组环境力与果冻响应由 Cubism 摆锤近似', undefined, 'info');
  }
  const childrenByParent = Map.groupBy([...layers.keys()], id => layers.get(id)!.parent);
  const visiblePaintCache = new Map<string, boolean>();
  function hasVisiblePaint(groupId: string): boolean {
    const cached = visiblePaintCache.get(groupId);
    if (cached !== undefined) return cached;
    visiblePaintCache.set(groupId, false);
    const result = (childrenByParent.get(groupId) ?? []).some(childId => {
      const child = layers.get(childId);
      if (!child || child.visible === '0') return false;
      return child.nodetype === 'grouplayer' ? hasVisiblePaint(childId) : supportedPaint.has(child.nodetype);
    });
    visiblePaintCache.set(groupId, result);
    return result;
  }
  for (const [id, layer] of layers) {
    if (!savedLayerVisible(layers, id)) continue;
    if (!rig?.deformers.layerOverrides?.[id]?.blendMode && !supportedBlend(layer.compositeop)) {
      add('KRA_BLEND_UNSUPPORTED', `图层 ${layer.name} 的混合模式 ${layer.compositeop} 会改用普通混合`, id);
    }
    const parentLayer = layers.get(layer.parent);
    const parentGroup = parentLayer?.nodetype === 'grouplayer' && parentLayer.passthrough !== '1' && hasVisiblePaint(layer.parent);
    if (parentGroup && layer.nodetype.endsWith('mask') && !['transparencymask', 'selectionmask'].includes(layer.nodetype)) {
      add('KRA_GROUP_MASK_UNSUPPORTED', `组蒙版 ${layer.name} 的类型 ${layer.nodetype} 会省略`, id);
    }
    if (!supportedPaint.has(layer.nodetype) && !layer.nodetype.endsWith('mask') && layer.nodetype !== 'grouplayer') {
      add('KRA_LAYER_UNSUPPORTED', `图层 ${layer.name} 的类型 ${layer.nodetype} 会省略`, id);
    }
    if (!rig && parentGroup && layer.nodetype === 'transparencymask') {
      add('KRA_GROUP_MASK_SAMPLED', `组蒙版 ${layer.name} 的运动使用组内绑定部件近似`, id, 'info');
    }
  }
  return { document, width, height, layers, head, body, physics, shadows, diagnostics, rig };
}

type TaskSources = Awaited<ReturnType<typeof readCubismSources>>;
export type Sources = Omit<TaskSources, 'rig'> & { rig?: TaskSources['rig'] };
