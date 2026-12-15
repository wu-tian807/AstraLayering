import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createFormGroup, resolveGroup } from '../shared/deformer/mutate.js';
import { buildRestLattice } from '../shared/deformer/uv-grid.js';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { validateFormGroup } from '../shared/deformer/validate.js';
import type { FormGroupDocument, KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { expressionBindingPlans, expressionFormGroup, expressionFormGroups } from '../shared/expressions.ts';
import { facialTongueLayers } from '../shared/facial-rig.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { outerTongueName, outerTongueUuid } from '../facial-rig/tongue.ts';
import { expressionsSource } from './preparation.ts';

/** Older presets replaced the entire eye. Reuse the character's own wet rim and shorten the running drops. */
export function preserveOriginalEyes(snapshot: StepSnapshot) {
  const face = expressionFormGroup(snapshot.forms, expressionFormGroups.face).poses;
  const eyes = expressionFormGroup(snapshot.forms, expressionFormGroups.eyeStyle).poses;
  const old = eyes['eye-style-comic-tear'];
  if (!Object.values(old).some(p => p.visible === false)) return;
  const rim = face['tear-hold'];
  const wet: FormGroupDocument['poses'][string] = {};
  for (const [id, patch] of Object.entries({ ...face['tear-flow'], ...rim })) {
    const bounds = snapshot.layers.find(l => l.uuid === id)?.bbox;
    if (!patch.visible || !bounds) continue;
    const pool = !!rim[id];
    const anchor = pool ? bounds[3] : bounds[1];
    const middle = (bounds[0] + bounds[2]) / 2;
    const points = Array.from(buildRestLattice(bounds, 2, 2), (v, i) =>
      i % 2 ? anchor + (v - anchor) * (pool ? 1.45 : 0.47) : middle + (v - middle) * (pool ? 1 : 0.74));
    const tint = { screenColor: [0.46, 0.16, 0.07] as [number, number, number] };
    wet[id] = { visible: true, opacity: pool ? 0.92 : 0.83, cols: 2, rows: 2, points, ...tint };
    for (const pose of [rim, face['tear-flow']]) {
      if (pose[id]?.visible) pose[id] = { ...pose[id], ...tint, opacity: pool ? 0.74 : 0.84 };
    }
  }
  if (!Object.keys(wet).length) throw Error('旧泪目没有可复用的独立泪光');
  eyes['eye-style-comic-tear'] = wet;
}

/** 比较原生图层目录时忽略稳定外舌副本。 */
function baseLayers(layers: readonly KraLayerSnapshot[]) {
  const { source, outer } = facialTongueLayers(layers);
  const clone = source && outer?.name === outerTongueName && outer.uuid === outerTongueUuid(source.uuid) ? outer.uuid : undefined;
  return layers.filter(layer => layer.uuid !== clone)
    .map(layer => JSON.stringify([layer.uuid, layer.nodeType, layer.name, layer.parentUuid, layer.visible,
      Math.round(layer.opacity * 255), layer.blendMode, layer.bbox]));
}

/**
 * 比较两个 KRA 的原生图层身份，忽略默认隐藏的外舌副本，用于旧六步工程的显式兼容复用。
 * @param bytes KRA 字节
 * @returns 画布与归一化图层签名
 */
function kraBaseSignature(bytes: Uint8Array) {
  const { canvas, layers } = parseKraCatalog(bytes);
  return { canvas: canvas.join('x'), layers: baseLayers(layers).sort() };
}

/**
 * 判断目标差分画稿副本是否仍只是来源画稿或其外舌迁移结果，用于草稿保护。
 * 不比较内容哈希；按原生图层目录、显隐与稳定外舌身份核对。
 * @param existingBytes 当前副本字节
 * @param sourceBytes 来源已验收画稿字节
 * @returns source 原样副本，migrated 已补齐外舌副本，other 含其他改动
 */
export function classifyReusedArtwork(existingBytes: Uint8Array, sourceBytes: Uint8Array): 'source' | 'migrated' | 'other' {
  let existing, source;
  try {
    existing = parseKraCatalog(existingBytes);
    source = parseKraCatalog(sourceBytes);
  } catch {
    return 'other';
  }
  if (existing.canvas[0] !== source.canvas[0] || existing.canvas[1] !== source.canvas[1]) return 'other';
  const sourceOuter = facialTongueLayers(source.layers).outer;
  const existingOuter = facialTongueLayers(existing.layers).outer;
  if (sourceOuter) {
    if (!existingOuter) return 'other';
    if (JSON.stringify(baseLayers(existing.layers)) !== JSON.stringify(baseLayers(source.layers))) return 'other';
    return existingOuter.uuid === sourceOuter.uuid ? 'source' : 'other';
  }
  if (JSON.stringify(existing.layers.map(layer => JSON.stringify([layer.uuid, layer.nodeType, layer.name,
    layer.parentUuid, layer.visible, Math.round(layer.opacity * 255), layer.blendMode, layer.bbox])))
    === JSON.stringify(source.layers.map(layer => JSON.stringify([layer.uuid, layer.nodeType, layer.name,
      layer.parentUuid, layer.visible, Math.round(layer.opacity * 255), layer.blendMode, layer.bbox])))) return 'source';
  const sourceTongue = facialTongueLayers(source.layers).source;
  if (!sourceTongue || !existingOuter) return 'other';
  const expectedOuter = outerTongueUuid(sourceTongue.uuid);
  const filtered = existing.layers.filter(layer => layer.uuid !== existingOuter.uuid);
  if (filtered.length !== source.layers.length || existingOuter.uuid !== expectedOuter
    || existingOuter.name !== outerTongueName || existingOuter.visible || existingOuter.effectiveVisible) return 'other';
  if (JSON.stringify(filtered.map(layer => JSON.stringify([layer.uuid, layer.nodeType, layer.name,
    layer.parentUuid, layer.visible, Math.round(layer.opacity * 255), layer.blendMode, layer.bbox])))
    !== JSON.stringify(source.layers.map(layer => JSON.stringify([layer.uuid, layer.nodeType, layer.name,
      layer.parentUuid, layer.visible, Math.round(layer.opacity * 255), layer.blendMode, layer.bbox])))) return 'other';
  return 'migrated';
}

/** Only reuse validated artwork, expression keyforms and their clipping masks. */
export async function readReusableExpressions(task: string, origin: string) {
  const target = await expressionsSource(task);
  if (!target) throw Error('缺少表情准备来源记录，请先完成 step01_preparation');
  const modern = await hasFile(join(origin, 'expressions/step04_verify/validation.json'));
  const section = modern ? 'expressions' : 'expressions-motions';
  const final = section + (modern ? '/step04_verify' : '/step06_verify');
  const json = async (file: string) => JSON.parse(await readFile(join(origin, file), 'utf8'));
  const source = await json(section + '/step01_preparation/source.json');
  if (typeof source?.step !== 'string' || typeof source?.document !== 'string') {
    throw Error('复用来源缺少有效的五官来源记录');
  }
  const legacy = source.step === 'facial-rig/step06_verify';
  const targetBytes = await readFile(fromTaskPath(task, target.document)).catch(() => undefined);
  const originBytes = await readFile(fromTaskPath(origin, source.document)).catch(() => undefined);
  if (!targetBytes || !originBytes) throw Error('复用来源或目标的底模画稿无法读取');
  const targetSignature = kraBaseSignature(new Uint8Array(targetBytes));
  const originSignature = kraBaseSignature(new Uint8Array(originBytes));
  if (JSON.stringify(targetSignature) !== JSON.stringify(originSignature)) {
    throw Error(legacy
      ? '旧六步工程需通过显式兼容入口并保持同一底模画稿'
      : '复用来源与当前五官或底稿不一致');
  }
  const completed = await stat(join(origin, final, '.completed'))
    .then(info => info.isFile(), () => false);
  if (!completed) throw Error('来源表情尚未通过验收');
  const report = await json(final + '/validation.json');
  if (report?.stage !== 'all'
    || (Array.isArray(report.diagnostics) && report.diagnostics.some((d: { severity: string }) => d.severity === 'error'))) {
    throw Error('来源表情验收已失效或包含错误');
  }
  const bytes = await readFile(join(origin, section, 'step02_artwork/character.kra'));
  const { layers } = parseKraCatalog(bytes);
  const parameters = await json(final + '/parameters.json').catch(() => {
    throw Error('来源表情参数表无法读取');
  });
  const tree = await json(final + '/deformers.json').catch(() => {
    throw Error('来源表情变形器表无法读取');
  });
  const groups = new Map<string, FormGroupDocument>();
  for (const id of Object.values(expressionFormGroups)) {
    const plan = expressionBindingPlans.find(item => item.source === id);
    const binding = parameters?.bindings?.find((item: { id?: string }) => item.id === plan?.id);
    if (!binding || typeof binding.source !== 'string') throw Error('来源缺少表情绑定 ' + id);
    const candidates = binding.source.includes('/')
      ? [join(origin, binding.source), join(origin, section, 'step03_binding/forms', id + '.json'), join(origin, final, 'forms', id + '.json')]
      : [join(origin, final, 'forms', binding.source + '.json'), join(origin, section, 'step03_binding/forms', binding.source + '.json')];
    let group: FormGroupDocument | undefined;
    for (const path of candidates) {
      try {
        group = validateFormGroup(JSON.parse(await readFile(path, 'utf8')));
        break;
      } catch {
        // 尝试下一个归属位置。
      }
    }
    if (!group) throw Error('来源缺少表情关键形组 ' + id);
    for (const pose of Object.values(group.poses)) {
      for (const target of Object.keys(pose)) {
        if (!layers.some(layer => layer.uuid === target)) {
          throw Error(`来源表情关键形引用了画稿中不存在的图层：${target}`);
        }
      }
    }
    groups.set(id, group);
  }
  const upstreamIds = new Set(parseKraCatalog(targetBytes).layers.map(layer => layer.uuid));
  const reused = [...new Set([...groups.values()].flatMap(group => Object.values(group.poses)
    .flatMap(targets => Object.keys(targets).filter(id => upstreamIds.has(id)))))];
  return { bytes, reused, apply(snapshot: StepSnapshot) {
    for (const source of Object.values(expressionFormGroups)) {
      const group = groups.get(source)!;
      const poses: FormGroupDocument['poses'] = {};
      for (const plan of expressionBindingPlans.filter(p => p.source === source)) {
        for (const key of plan.poses) {
          // 旧任务的 tongue 姿势由五官 ParamTongue 联合关键形接管，不再迁移旧舌拉伸与贴图。
          const pose = group.poses[key];
          if (!pose) throw Error('来源缺少差分姿势 ' + key);
          poses[key] = structuredClone(pose);
          for (const [id, patch] of Object.entries(pose)) {
            const clip = tree.layerOverrides?.[id]?.clip;
            if (patch.visible && clip) {
              const overrides = snapshot.deformers.layerOverrides ??= {};
              overrides[id] = { ...overrides[id], clip: structuredClone(clip) };
            }
          }
        }
      }
      snapshot.forms.set(source, createFormGroup(source, poses));
    }
    preserveOriginalEyes(snapshot);
  } };
}
