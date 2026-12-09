import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { kraReferences, nodes, validateHeadNineAxis } from '../shared/nine-axis-model.js';
import { toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/part/groups.ts';
import { kraContents } from '../shadow/delivery.ts';
import { angleScale, type AngleScale } from './angles.ts';
import { buildContinuation, isAccessoryNode, readUpstream, startContinuation, type AuthoredHead } from './continuation.ts';
import { writeBuilt, type Built } from './head.ts';
import { bindKraDocument, checkNativeProtection, type MaterialBuilt, type MaterialLoader } from './kra-materials.ts';
import { editableKra, exists, modelDocument, withDocument } from './source.ts';
import { withinPart, ownsNode, partVisible } from './ownership.ts';
import { normalizeUuid, readOptionalJson, sameImagePixels } from './internal.ts';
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
  const document=editableKra(directory),author=join(directory,'accessories.json');
  if(await exists(author, { ignoreErrors: true })) {
    await access(document).catch(error=>{throw Error('饰品作者文件已存在，但本步 KRA 缺失；不能覆盖已修改画稿',{cause:error});});return;
  }
  const upstream=await readUpstream(upstreamDirectory),source=modelDocument(root, upstream.doc);
  if(!source)throw Error('头部饰品阶段缺少上游 KRA 来源');
  await mkdir(directory,{recursive:true});
  if(!await exists(document, { ignoreErrors: true }))await copyFile(source,document,constants.COPYFILE_EXCL).catch(error=>{if(error.code!=='EEXIST')throw error;});
  signal?.throwIfAborted();
  const inherited=await bindKraDocument(root, upstream.doc);
  const doc=kraReferences(startContinuation(withDocument(inherited,root,document) as AuthoredHead,'accessories',scale));
  validateHeadNineAxis(doc);
  await writeFile(join(directory,'character-nine-axis.png'),kraContents(await readFile(document)).merged);
  await writeFile(join(directory,'source.json'),JSON.stringify({version:1,sourceDocument:toTaskPath(root,document),upstreamDocument:toTaskPath(root,source),upstreamModel:toTaskPath(root,join(upstreamDirectory,'deformers.json'))},null,2)+'\n');
  await writeAtomic(author, JSON.stringify(doc)+'\n', { createParent: false, cleanupTemporary: false });
  await writeBuilt(directory,{doc,textures:new Map()});
}

export const buildAccessories=(directory:string,upstream:string,scale:AngleScale=angleScale(),materialize?:MaterialLoader):Promise<Built>=>
  buildContinuation(directory,upstream,'accessories',scale,materialize);

export async function checkAccessories(before:MaterialBuilt,after:MaterialBuilt) {
  for(const part of before.doc.parts.filter(p=>p.level==='accessory'&&p.context&&p.uuid))
    if(!after.doc.parts.some(p=>isAccessoryNode(p)&&!p.shadow&&p.uuid===part.uuid))throw Error(`尚未注册剩余 KRA 头部饰品 ${part.uuid}`);
  const editable=new Set(after.doc.parts.filter(p=>ownsNode(after.doc,p,accessoryPreviewScope)).map(p=>p.uuid));
  checkNativeProtection(before, after, new Set([...editable].filter(uuid => uuid !== undefined)));
  const current=(n:any)=>ownsNode(before.doc,n,accessoryPreviewScope)||n.level==='accessory'&&n.context&&!!n.uuid&&editable.has(n.uuid);
  const find=(list:any[],n:any)=>list.find(p=>p.id===n.id)??(n.uuid?list.find(p=>p.uuid===n.uuid):undefined);
  for(const node of nodes(before.doc).filter(n=>!current(n))) {
    const next=find(nodes(after.doc),node);
    if(!next||JSON.stringify(kraReferences({parts:[next]}))!==JSON.stringify(kraReferences({parts:[node]})))throw Error(`${node.id}：头部饰品阶段不能修改其他已有节点`);
  }
  for(const node of nodes(after.doc))if(!nodes(before.doc).some(p=>p.id===node.id)&&!ownsNode(after.doc,node,accessoryPreviewScope))throw Error('头部饰品阶段新增节点须属于头饰部件');
  await Promise.all(before.doc.parts.filter(p=>!current(p)).map(async p=>{
    const next=find(after.doc.parts,p);
    if (!await sameImagePixels(before.textures.get(p.texture!)!, after.textures.get(next.texture!)!))
      throw Error(`${p.id}：头部饰品阶段修改了其他图层画稿`);
  }));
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
  const built=await buildAccessories(directory,upstream,scale,materialize);await writeBuilt(directory,built);
  const path=join(directory,'accessories.json'),author=JSON.parse(await readFile(path,'utf8'));author.source=built.doc.source;
  for(const part of author.parts) {
    const bound=built.doc.parts.find(p=>p.id===part.id)!;
    if(bound.uuid)part.uuid=bound.uuid;if(bound.partId)part.partId=bound.partId;part.level=bound.level;if(bound.material)part.material=bound.material;if(bound.shadow)part.shadow=bound.shadow;
  }
  await writeFile(path,JSON.stringify(kraReferences(author))+'\n');
  await writeFile(join(directory,'export-record.json'),JSON.stringify({version:2,document:built.doc.source?.document,parts:built.doc.parts.map(({id,uuid,material,textureBounds,shadow})=>({id,uuid,material,textureBounds,...shadow?{shadow}:{}}))},null,2)+'\n');
  return built.doc.parts.filter(p=>isAccessoryNode(p)&&!p.shadow).length;
}
