import type { HeadDeformer, HeadNineAxis } from '../shared/nine-axis-model.js';
import { angleScale, type AngleScale } from './angles.ts';
import { buildContinuation, checkStageProtection, isHairNode, prepareEditableStage, syncAuthorAndExportRecord } from './continuation.ts';
import type { Built } from './legacy-head-geometry.ts';
import type { MaterialBuilt, MaterialLoader } from './kra-materials.ts';
import { hairRoundLabel, type HairRound } from './hair-progress.ts';
import { withinPart, partVisible } from './ownership.ts';
export { hairRounds, hairRoundLabel, readHairProgress, completeHairRound, type HairRound, type HairProgress } from './hair-progress.ts';

export const isFrontHair = (partId: string) => withinPart(partId,'hair/bangs') || withinPart(partId,'hair/front_hair');
const isSideHair = (partId: string) => withinPart(partId,'hair/side_hair');
export const isBackHair = (partId: string) => withinPart(partId,'hair/back_hair');
const isHeadHair = (id: string) => isFrontHair(id) || isSideHair(id) || isBackHair(id);
export const isHairId = (partId:string) => withinPart(partId,'hair');
// Remaining hair is selected from the actual document, not a fixed list of styles.
export const hairRoundAllows = (round: HairRound) => round === 'front' ? isFrontHair : round === 'side' ? isSideHair : round === 'back' ? isHeadHair : isHairId;
export const hairPreviewScope = (round: HairRound) => ({
  allows:hairRoundAllows(round),
  includes: (part: { id: string; level: string; partId?: string; context?: boolean; shadow?: HeadDeformer['shadow'] }, doc?: HeadNineAxis): boolean => {
    const visible=(partId:string)=>withinPart(partId,'face')||withinPart(partId,'neck')||isFrontHair(partId)
      ||round!=='front'&&isSideHair(partId)||round==='back'&&isBackHair(partId)||round==='remaining'&&isHairId(partId);
    return partVisible(part,doc,visible);
  },
  allowsPose: (_x: number, y: number) => y === 0,
  label: `${hairRoundLabel(round)}轮次 left/right 预览只允许 Y=0`,
});
export const frontPreviewScope = hairPreviewScope('front');

/** Front/side preserve earlier rounds. Back coordinates the three head-hair
 * regions; remaining may coordinate all hair while protecting non-hair nodes. */
export async function checkHairRound(before: MaterialBuilt, after: MaterialBuilt, round: HairRound) {
  const allowsPart=hairRoundAllows(round),label=hairRoundLabel(round)+'轮次';
  const current=round==='back'?isBackHair:allowsPart;
  if(round==='remaining') {
    // Static KRA context exposes visible, unbound hair. It must be explicitly
    // registered rather than silently left unmoving or omitted from previews.
    for(const part of before.doc.parts.filter(p=>p.level==='hair'&&p.context&&p.uuid))
      if(!after.doc.parts.some(p=>!p.context&&p.partId&&isHairId(p.partId)&&!p.shadow&&p.uuid===part.uuid))throw Error(`${label}尚未注册剩余 KRA 发片 ${part.uuid}`);
  } else if(!after.doc.parts.some(part=>!part.context&&!!part.partId&&current(part.partId)&&!part.shadow))throw Error(`${label}尚未注册制作发片`);
  await checkStageProtection(before, after, {
    scope: hairPreviewScope(round), level: 'hair', label, newNodeError: `${label}新增节点须属于当前发片`,
  });
}
export const checkFrontRound = (before: Built, after: Built) => checkHairRound(before,after,'front');

/** One owned KRA and cumulative author for the entire hair step. Continue
 * preserves both, even if the upstream KRA subsequently receives another save. */
export async function prepareHair(directory: string, upstreamDirectory: string, root: string, materialize: MaterialLoader,
  scale: AngleScale = angleScale(), signal?: AbortSignal) {
  await prepareEditableStage(directory, upstreamDirectory, root, scale, signal, {
    stage: 'hair',
    missingOwnedKra: '头发作者文件已存在，但本步 KRA 缺失；不能用上游工程替代已修改画稿',
    missingUpstreamKra: '头发阶段缺少上游 KRA 来源',
  });
}

export const buildHair = (directory: string, upstream: string, scale: AngleScale = angleScale(), materialize?: MaterialLoader): Promise<Built> =>
  buildContinuation(directory,upstream,'hair',scale,materialize);

export async function finishHair(directory: string, upstream: string, scale: AngleScale = angleScale(), materialize?: MaterialLoader) {
  const built=await buildHair(directory,upstream,scale,materialize);
  if(!built.doc.parts.some(isHairNode))throw Error('尚未注册本轮制作部件');
  await syncAuthorAndExportRecord(directory, 'hair', built);
  return built.doc.parts.filter(isHairNode).length;
}
