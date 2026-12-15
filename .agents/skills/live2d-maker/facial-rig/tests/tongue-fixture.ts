import { resolveGroup, rigGeometry, setLayerOverride } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import type { Bbox, NodePoseForm, StepSnapshot, Vec2 } from '../../shared/deformer/types.js';
import { facialTongueBinding, facialTongueLayers } from '../../shared/facial-rig.ts';
import { checkLattice, putPose } from '../../shared/tools/rig-form-state.ts';

/**
 * 计算吐舌在指定开合与强度下的目标控制点。
 * 保持舌根宽度和位置，向尖端逐渐收窄并略偏向一侧，伸出的长度按嘴宽六分之一标定半开状态。
 * @param bbox 原舌包围盒
 * @param cols 网格列数
 * @param rows 网格行数
 * @param mouthWidth 嘴部宽度
 * @param open 嘴部开合
 * @param tongue 吐舌强度
 * @returns 目标控制点
 */
export function tongueDesiredPoints(bbox: Bbox, cols: number, rows: number, mouthWidth: number,
  open: number, tongue: number): Vec2[] {
  const [left, , right] = bbox;
  const width = right - left;
  const center = (left + right) / 2;
  // 半开后由下唇带动舌尖，不再额外伸长。
  const openGain = Math.min(1, Math.max(0, open) / 0.5);
  const tongueGain = Math.min(1, Math.max(0, tongue));
  const extend = mouthWidth / 6 * openGain * tongueGain;
  const rest = buildRestLattice(bbox, cols, rows);
  const points: Vec2[] = [];
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const index = 2 * (row * (cols + 1) + col);
      const x = rest[index], y = rest[index + 1];
      const t = row / rows, side = 2 * col / cols - 1;
      // 舌根 t=0 保持原位；中段到舌尖逐渐下伸并收窄，尖端保持短圆略偏。
      const taper = 1 - 0.16 * t * t;
      const shiftX = -width * 0.055 * t;
      const stretchY = extend * Math.pow(t, 1.6) * (1 + 0.045 * side);
      points.push([center + (x - center) * taper + shiftX, y + stretchY]);
    }
  }
  return points;
}

/**
 * 为五官画稿补齐外舌网格覆盖和吐舌联合关键形。
 * 口内原舌与外舌副本共享同一控制点；吐舌时隐藏原舌、显示外舌，闭口与强度为零保持 rest。
 * @param snapshot 已准备五官参数与原有嘴形的累计快照
 * @returns 补齐吐舌关键形的快照；缺少原舌或外舌副本时原样返回
 */
export function authorFacialTonguePoses(snapshot: StepSnapshot): StepSnapshot {
  const pair = facialTongueLayers(snapshot.layers);
  const plan = snapshot.parameters.bindings.find(binding => binding.id === 'mouth-tongue');
  const source = pair.source, outer = pair.outer;
  if (!source?.bbox || !outer?.bbox || !plan) return snapshot;
  // 已有任一吐舌关键形时保留手工稿，缺失项由验收指出。
  const group = resolveGroup(snapshot.forms, plan.source);
  if (Object.values(plan.keyforms).some(pose => pose !== 'rest' && Object.keys(group.poses[pose] ?? {}).length)) return snapshot;
  const sourceBbox: Bbox = source.bbox;
  const [cols, rows] = snapshot.deformers.layerOverrides?.[source.uuid]?.mesh ?? [12, 4];
  let next = snapshot;
  for (const layer of [source, outer]) {
    next = {
      ...next,
      deformers: setLayerOverride(next.deformers, layer.uuid, {
        ...next.deformers.layerOverrides?.[layer.uuid], mesh: [cols, rows],
      }, { layers: next.layers }),
    };
  }
  const sourceGroup = resolveGroup(next.forms, plan.source);
  const mouthShape = next.parameters.bindings.find(binding => binding.id === 'mouth-shape');
  // 嘴形绑定对内外舌使用同源几何，保持任意开合和嘴形下两层对齐。
  for (const pose of new Set(Object.values(mouthShape?.keyforms ?? {}))) {
    if (pose === 'rest') continue;
    const inner = sourceGroup.poses[pose]?.[source.uuid];
    if (!inner?.points || !inner.cols || !inner.rows) continue;
    next = putPose(next, plan.source, pose, outer.uuid, {
      cols: inner.cols, rows: inner.rows, points: structuredClone(inner.points),
    });
  }
  const lips = next.layers.filter(layer => layer.nodeType === 'paintlayer' && layer.bbox
    && /^(?:upper[ _-]?lip|lower[ _-]?lip|上唇|下唇)$/i.test(layer.name.split(/[\\/]/).at(-1)?.trim() ?? ''));
  const mouthWidth = lips.length
    ? Math.max(...lips.map(layer => layer.bbox![2] - layer.bbox![0])) : (sourceBbox[2] - sourceBbox[0]) * 1.2;
  const lower = lips.find(l => /(?:^|[\\/])(?:lower[ _-]?lip|下唇)$/i.test(l.name.trim()));
  const mouthRest = next.parameters.parameters.find(spec => spec.id === 'ParamMouthOpenY')?.default ?? 0;
  const contract = facialTongueBinding(mouthRest);
  const rest = buildRestLattice(sourceBbox, cols, rows);
  // 用同一几何求值器在网格控制点上取嘴形已经施加的位移，避免受其他姿势网格密度影响。
  const shapes = new Map<number, ReturnType<typeof rigGeometry>>();
  const shapeGeometry = (open: number) => {
    let geometry = shapes.get(open);
    if (!geometry) {
      geometry = rigGeometry(next, { ParamMouthOpenY: open, ParamTongue: 0 });
      shapes.set(open, geometry);
    }
    return geometry;
  };
  for (const [slot, pose] of Object.entries(plan.keyforms)) {
    if (pose === 'rest' || !contract.poses.includes(pose)) continue;
    const indices = slot.split(',').map(Number);
    const tongueKey = plan.axes[0].keys[indices[0]];
    const openKey = plan.axes[1].keys[indices[1]];
    const geometry = shapeGeometry(openKey);
    const lip = lower?.bbox;
    const edge = lip && lower
      ? geometry.point(lower.uuid, [(lip[0] + lip[2]) / 2, lip[3]])[1]
      : geometry.point(source.uuid, [(sourceBbox[0] + sourceBbox[2]) / 2, sourceBbox[3]])[1];
    const desired = tongueDesiredPoints(sourceBbox, cols, rows, mouthWidth, openKey, tongueKey);
    const points: Vec2[] = [];
    for (let i = 0; i < desired.length; i++) {
      const x = rest[i * 2], y = rest[i * 2 + 1];
      const current = geometry.point(source.uuid, [x, y]);
      // 舌根跟随当前嘴形，向舌尖过渡到当前下唇边缘，避免小开口时反而伸出更多。
      const t = Math.floor(i / (cols + 1)) / rows;
      const offset = (edge - sourceBbox[3]) * t + (current[1] - y) * (1 - t);
      points.push([desired[i][0], desired[i][1] + offset - current[1] + y]);
    }
    const base: NodePoseForm = { cols, rows, points };
    const innerForm: NodePoseForm = { ...base, points: structuredClone(base.points), visible: false, opacity: 0 };
    const outerForm: NodePoseForm = { ...base, points: structuredClone(base.points), visible: true, opacity: 1 };
    checkLattice(next, source.uuid, innerForm, 0.02);
    checkLattice(next, outer.uuid, outerForm, 0.02);
    next = putPose(next, plan.source, pose, source.uuid, innerForm);
    next = putPose(next, plan.source, pose, outer.uuid, outerForm);
  }
  return next;
}
