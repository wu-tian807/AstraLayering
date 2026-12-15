import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { previewSize, readCrop, renderRigFrames, selectedLayers } from '../shared/tools/rig-preview.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { expressionFormGroup, expressionFormGroups, type ExpressionCatalog } from '../shared/expressions.ts';
import { facialTongueLayers } from '../shared/facial-rig.ts';

/** 用实际差分像素确定人脸范围，保留脸外的问号、泪滴与闪光。 */
function expressionCrop(snapshot: StepSnapshot) {
  const ids = new Set<string>();
  for (const source of [expressionFormGroups.face, expressionFormGroups.eyeStyle]) {
    let poses: Record<string, Record<string, { visible?: boolean }>> = {};
    try { poses = expressionFormGroup(snapshot.forms, source).poses as typeof poses; } catch { /* 缺失组按空处理 */ }
    for (const pose of Object.values(poses)) {
      for (const [id, patch] of Object.entries(pose)) if (patch.visible) ids.add(id);
    }
  }
  const boxes = snapshot.layers.flatMap(layer => layer.nodeType === 'paintlayer' && ids.has(layer.uuid) && layer.bbox ? [layer.bbox] : []);
  if (!boxes.length) return readCrop(snapshot, 'head');
  const [width, height] = snapshot.canvas;
  const left = Math.min(...boxes.map(b => b[0])), top = Math.min(...boxes.map(b => b[1]));
  const right = Math.max(...boxes.map(b => b[2])), bottom = Math.max(...boxes.map(b => b[3]));
  const size = Math.ceil(Math.max(right - left, bottom - top) * 1.3);
  if (size <= 0 || size > Math.min(width, height)) return readCrop(snapshot, 'head');
  const x = Math.max(0, Math.min(width - size, Math.floor((left + right - size) / 2)));
  const y = Math.max(0, Math.min(height - size, Math.floor((top + bottom - size) / 2)));
  return readCrop(snapshot, [x, y, x + size, y + size]);
}

export function galleryFrames(catalog: ExpressionCatalog, defaults: Record<string, number>) {
  const presets = catalog.presets.filter(p => p.available);
  const frame = (id: string, label: string, values: Record<string, number>) =>
    ({ id, label, params: { ...defaults, ...values } });
  const byId = (id: string) => {
    const item = presets.find(p => p.id === id);
    if (!item) throw Error('缺少对照表情 ' + id);
    return item.params;
  };
  // Mouth poses are only for the contact sheet. Preserve speech in the live control and exp3.
  const portraits = [frame('neutral', '原始表情', {}), ...presets.map(p => {
    const mouth: Record<string, number> = p.id === 'tongue-out' ? { ParamMouthOpenY: 0.5 } :
      ['cry-hold', 'cry-flow', 'comic-tears', 'angry', 'dark-face', 'speechless'].includes(p.id)
        ? { ParamMouthOpenY: 0, ParamMouthForm: -0.45 } : {};
    return frame(p.id, p.label, { ...p.params, ...mouth });
  })];
  const checks = [
    frame('blush-heart', '脸红 + 爱心眼', { ...byId('blush'), ...byId('heart-eyes') }),
    frame('star-combo', '星光 + 星星眼', { ...byId('star-sparkle'), ...byId('star-eyes') }),
    frame('blink', '爱心眼 · 闭眼', { ...byId('heart-eyes'), ParamEyeLOpen: 0, ParamEyeROpen: 0 }),
    frame('turn', '转头 · 侧看', { ...byId('heart-eyes'), ParamAngleX: 25, ParamEyeBallX: 0.7 }),
    // 缺少原舌时 tongue-out 不可用；其余 14 项继续生成对照，不阻断验收。
    ...(presets.some(p => p.id === 'tongue-out') ? [
      frame('closed-mouth', '吐舌 · 闭口', { ...byId('tongue-out'), ParamMouthOpenY: 0 }),
      frame('tongue-smile', '吐舌 · 微笑', { ...byId('tongue-out'), ParamMouthOpenY: 0.5, ParamMouthForm: 1 }),
      frame('tongue-frown', '吐舌 · 撇嘴', { ...byId('tongue-out'), ParamMouthOpenY: 0.5, ParamMouthForm: -1 }),
      frame('tongue-turn', '吐舌 · 转头', { ...byId('tongue-out'), ParamMouthOpenY: 0.5, ParamAngleX: 25 }),
    ] : []),
    frame('reset', '复位', {}),
  ];
  return { portraits, checks };
}

async function sheet(items: { label: string; png: Buffer }[], size: [number, number], cols = 3) {
  const [w, h] = size, gap = 14, row = h + 60;
  const width = cols * (w + gap) + gap, height = Math.ceil(items.length / cols) * row + gap;
  const labels = items.map(({ label }, i) => {
    const x = gap + i % cols * (w + gap), y = gap + Math.floor(i / cols) * row;
    const title = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `<rect x="${x}" y="${y}" width="${w}" height="${h + 46}" rx="15" fill="#fff8f8"/>
      <text x="${x + w / 2}" y="${y + h + 30}" text-anchor="middle" font-size="21" font-family="Microsoft YaHei, sans-serif" fill="#452639">${title}</text>`;
  });
  const base = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#eddae2"/>${labels.join('')}</svg>`);
  return sharp(base).composite(items.map(({ png }, i) => ({
    input: png, left: gap + i % cols * (w + gap), top: gap + Math.floor(i / cols) * row,
  }))).png().toBuffer();
}

export async function renderGallery(context: RigToolContext, catalog: ExpressionCatalog, directory: string,
  signal: AbortSignal, shadows?: unknown) {
  const rig = await readRig(context);
  const defaults = Object.fromEntries(rig.snapshot.parameters.parameters.map(spec => [spec.id, spec.default]));
  const { portraits, checks } = galleryFrames(catalog, defaults);
  const irises = catalog.presets.filter(p => p.available && p.eyeStyle?.replacement === 'iris');
  const turns = irises.flatMap(p => [-1, 1].map(sign => ({
    id: p.id + (sign < 0 ? '-left' : '-right'), label: p.label,
    params: { ...defaults, ...p.params, ParamAngleX: sign * 25, ParamEyeBallX: sign * 0.7 },
  })));
  const controls = [
    { id: 'mouth-open', label: '口型对照', params: { ...defaults, ParamMouthOpenY: 0.5 } },
    { id: 'mouth-closed', label: '闭口对照', params: { ...defaults, ParamMouthOpenY: 0, ParamMouthForm: -0.45 } },
  ];
  const frames: typeof portraits = [...portraits, ...checks, ...turns, ...controls];
  const crop = expressionCrop(rig.snapshot), size = previewSize(crop, 420);
  const output = await renderRigFrames(rig, frames, selectedLayers(rig.snapshot), crop, size, signal, shadows);
  const tiles = frames.map((frame, i) => ({ ...frame, png: output[i].png }));
  await mkdir(join(directory, 'portraits'), { recursive: true });
  for (const tile of tiles) {
    signal.throwIfAborted();
    if (!/^[a-z0-9-]+$/.test(tile.id)) throw Error('无效表情标识 ' + tile.id);
    await writeAtomic(join(directory, 'portraits', tile.id + '.png'), tile.png);
  }
  await writeAtomic(join(directory, 'expressions-overview.png'), await sheet(tiles.slice(0, portraits.length), size, 4));
  const end = portraits.length + checks.length;
  await writeAtomic(join(directory, 'expressions-checks.png'), await sheet(tiles.slice(portraits.length, end), size));
  const tonguePair = facialTongueLayers(rig.snapshot.layers);
  const tongueForm = [...rig.snapshot.forms.entries()].find(([source]) =>
    source === 'facial-mouth' || source.endsWith('/forms/facial-mouth.json'))?.[1];
  const tonguePose = tongueForm?.poses ?? {};
  const tongueBinding = rig.snapshot.parameters.bindings.find(binding => binding.id === 'mouth-tongue');
  const tongueReady = Boolean(tonguePair.source?.bbox && tonguePair.outer?.bbox && tongueBinding)
    && Object.entries(tongueBinding?.keyforms ?? {}).some(([, pose]) =>
      Object.keys(tonguePose[pose] ?? {}).some(id => tonguePair.source!.uuid === id || tonguePair.outer!.uuid === id));
  if (tongueReady) {
    const [x, y, right, bottom] = tonguePair.source!.bbox!;
    const w = right - x;
    const box = readCrop(rig.snapshot, [x - w, y - w * 0.68, right + w, bottom + w * 1.15]);
    const size = previewSize(box, 330);
    const defaultOpen = defaults.ParamMouthOpenY ?? 0;
    const opens = [...new Set([0, 0.25, 0.5, 0.7, 1, defaultOpen])].sort((a, b) => a - b);
    const samples = opens.flatMap(open => [0, 0.5, 1].map(value => ({
      label: (value ? '伸舌 ' + Math.round(value * 100) + '%' : '原口型') + ' · ' + Math.round(open * 100) + '%',
      params: { ...defaults, ParamMouthOpenY: open, ParamTongue: value },
    })));
    const images = await renderRigFrames(rig, samples, selectedLayers(rig.snapshot), box, size, signal, shadows);
    await writeAtomic(join(directory, 'expressions-tongue.png'), await sheet(images.map(({ png }, i) =>
      ({ label: samples[i].label, png })), size, 3));
    const at = (open: number, tongue: number) => images[samples.findIndex(sample =>
      sample.params.ParamMouthOpenY === open && sample.params.ParamTongue === tongue)].png;
    if (!at(0, 0).equals(at(0, 1))) throw Error('闭口时吐舌未收回');
    const baseline = (await renderRigFrames(rig, [{ label: 'base', params: { ...defaults } }],
      selectedLayers(rig.snapshot), box, size, signal, shadows))[0].png;
    if (!baseline.equals(at(defaultOpen, 0))) throw Error('吐舌参数归零时未恢复原口型');
  }
  let face: Record<string, Record<string, { visible?: boolean }>> = {};
  try { face = expressionFormGroup(rig.snapshot.forms, expressionFormGroups.face).poses as typeof face; } catch { /* 缺失组按空处理 */ }
  const rims = rig.snapshot.layers.filter(l => l.bbox && face['tear-hold']?.[l.uuid]?.visible).map(l => l.bbox!);
  if (rims.length) {
    const left = Math.min(...rims.map(b => b[0])), right = Math.max(...rims.map(b => b[2]));
    const mid = (Math.min(...rims.map(b => b[1])) + Math.max(...rims.map(b => b[3]))) / 2;
    const span = right - left;
    const detail = readCrop(rig.snapshot, [left - span * 0.16, mid - span * 0.47, right + span * 0.16, mid + span * 0.42]);
    const detailSize = previewSize(detail, 510);
    const samples = ['neutral', 'cry-hold', 'comic-tears', 'cry-flow'].map(id => {
      const { label, params } = portraits.find(p => p.id === id)!;
      return { label: id === 'neutral' ? '原眼' : label, params: { ...params, ParamMouthOpenY: 0, ParamMouthForm: -0.45 } };
    });
    const closeups = await renderRigFrames(rig, samples, selectedLayers(rig.snapshot), detail, detailSize, signal, shadows);
    await writeAtomic(join(directory, 'expressions-tears.png'), await sheet(closeups.map(({ png }, i) =>
      ({ label: samples[i].label, png })), detailSize, 2));
  }
  await writeAtomic(join(directory, 'gallery.json'), JSON.stringify({ crop, size, frames }, null, 2) + '\n');
  if (!tiles[0].png.equals(tiles[end - 1].png)) throw Error('复位帧与原始帧不一致');
  // Render each side without its replacement. A fully clipped or detached iris contributes no pixels.
  const styles = expressionFormGroup(rig.snapshot.forms, expressionFormGroups.eyeStyle).poses;
  const split = [new Set<string>(), new Set<string>()];
  for (const item of irises) {
    const pose = styles[item.requiresPoses!['eye-style'][0]];
    const parts = rig.snapshot.layers.filter(l => l.bbox && pose[l.uuid]?.visible && l.nodeType === 'paintlayer');
    const centers = parts.map(l => (l.bbox![0] + l.bbox![2]) / 2);
    const middle = (Math.min(...centers) + Math.max(...centers)) / 2;
    if (parts.length < 2 || centers.every(x => x === middle)) throw Error(item.label + '需要左右分层');
    parts.forEach((l, i) => split[Number(centers[i] > middle)].add(l.uuid));
  }
  for (const excluded of split) {
    const selected = selectedLayers(rig.snapshot).filter(id => !excluded.has(id));
    const comparison = await renderRigFrames(rig, turns, selected, crop, size, signal, shadows);
    for (const [index, tile] of comparison.entries()) {
      if (tile.png.equals(tiles[end + index].png)) throw Error(turns[index].id + ' 转头后单侧虹膜不可见');
    }
  }
  for (const tile of tiles.slice(1, portraits.length)) {
    const base = tile.id === 'tongue-out' ? tiles.at(-2)! :
      tile.params.ParamMouthForm === -0.45 && tile.params.ParamMouthOpenY === 0 ? tiles.at(-1)! : tiles[0];
    if (tile.png.equals(base.png)) throw Error(tile.label + '与同口型对照帧相同，请核对显隐与裁切');
  }
}
