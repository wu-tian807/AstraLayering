import { join } from 'node:path';
import { angleScale, type AngleScale } from './angles.ts';
import { buildContinuation, checkStageProtection, isAccessoryNode, prepareEditableStage, syncAuthorAndExportRecord } from './continuation.ts';
import type { Built } from './legacy-head-geometry.ts';
import type { MaterialBuilt, MaterialLoader } from './kra-materials.ts';
import { withinPart, partVisible } from './ownership.ts';
import { normalizeUuid, readOptionalJson } from './internal.ts';
import type { HeadNineAxis } from '../shared/nine-axis-model.js';

export const isAccessoryId = (partId:string) => withinPart(partId,'head_accessories');
export const accessoryPreviewScope = {
  allows:isAccessoryId,
  includes:(part:Parameters<typeof partVisible>[0],doc?:HeadNineAxis)=>partVisible(part,doc,
    partId=>['face','neck','hair','head_accessories'].some(root=>withinPart(partId,root))),
  allowsPose:(_x:number,y:number)=>y===0,
  label:'头部饰品 left/right 预览只允许 Y=0',
};

/** The next editable stage owns one KRA, copied from the actual hair source.
 * Preparation binds UUIDs only; the maker selects and registers accessories. */
export async function prepareAccessories(directory:string,upstreamDirectory:string,root:string,materialize:MaterialLoader,
  scale:AngleScale=angleScale(),signal?:AbortSignal) {
  await prepareEditableStage(directory, upstreamDirectory, root, scale, signal, {
    stage: 'accessories',
    missingOwnedKra: '饰品作者文件已存在，但本步 KRA 缺失；不能覆盖已修改画稿',
    missingUpstreamKra: '头部饰品阶段缺少上游 KRA 来源',
  });
}

export const buildAccessories=(directory:string,upstream:string,scale:AngleScale=angleScale(),materialize?:MaterialLoader):Promise<Built>=>
  buildContinuation(directory,upstream,'accessories',scale,materialize);

export async function checkAccessories(before:MaterialBuilt,after:MaterialBuilt) {
  for(const part of before.doc.parts.filter(p=>p.level==='accessory'&&p.context&&p.uuid))
    if(!after.doc.parts.some(p=>isAccessoryNode(p)&&!p.shadow&&p.uuid===part.uuid))throw Error(`尚未注册剩余 KRA 头部饰品 ${part.uuid}`);
  await checkStageProtection(before, after, {
    scope: accessoryPreviewScope, level: 'accessory', label: '头部饰品阶段', newNodeError: '头部饰品阶段新增节点须属于头饰部件',
  });
}

/** Ready native shadow dependencies must not be silently left behind. Other
 * body/clothing dependencies stay deferred until their real parts exist. */
export async function checkAccessoryShadows(root:string,doc:Built['doc']) {
  const value = await readOptionalJson(join(root,'shadow/step01_mask/shadows.json'));
  if (value === undefined) return;
  const parts=doc.parts.filter(p=>p.uuid&&!p.shadow);
  for(const shadow of value.shadows??[]) {
    const casters=(shadow.casterLayerUuids??[]).map(normalizeUuid),receivers=(shadow.receiverLayerUuids??[]).map(normalizeUuid);
    if(!casters.length||!receivers.length)continue;
    const dependencies=[...casters,...receivers];
    if(!dependencies.every(id=>parts.some(p=>p.uuid===id))||!parts.some(p=>isAccessoryNode(p)&&dependencies.includes(p.uuid!)))continue;
    if(!doc.parts.some(p=>p.shadow&&p.uuid===normalizeUuid(shadow.shadowLayerUuid)))throw Error(`头部饰品投影 ${shadow.id} 的依赖已齐全，但尚未注册独立阴影`);
  }
}

export async function finishAccessories(directory:string,upstream:string,scale:AngleScale=angleScale(),materialize?:MaterialLoader) {
  const built=await buildAccessories(directory,upstream,scale,materialize);
  await syncAuthorAndExportRecord(directory, 'accessories', built);
  return built.doc.parts.filter(p=>isAccessoryNode(p)&&!p.shadow).length;
}
