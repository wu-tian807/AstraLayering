import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { joint } from './axis-fixtures.ts';
import { prepareHair, buildHair, checkFrontRound, checkHairRound, hairRoundAllows, hairPreviewScope, isFrontHair, isBackHair, isHairId, hairRounds, readHairProgress, completeHairRound } from '../hair.ts';
import { editNineAxis } from '../../shared/nine-axis-edit.js';
import { KraMaterials, type MaterialLoader } from '../kra-materials.ts';
import { withDocument } from '../source.ts';
import { readStepSession, writeStepSession } from '../../shared/agents/step-session.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { evaluatePoints } from '../../shared/nine-axis-model.js';

const hairIds=['hair/bangs','hair/side_hair/side_hair_left','hair/back_hair','hair/free_form_bundle'];
const uuid=(index: number)=>`00000000-0000-0000-0000-${String(index).padStart(12,'0')}`;
async function fixture(t: TestContext, withShadows = false) {
  const root=await mkdtemp(join(tmpdir(),'nine-hair-front-')),task=join(root,'case'),nine=join(task,'nine-axis');
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  const upstream=join(nine,'step06_jaw-line'),output=join(nine,'step07_hair');
  await mkdir(upstream,{recursive:true});
  const doc=joint(); doc.parts.forEach((part,i)=>{part.uuid=uuid(i+1);});
  doc.parameters=[{id:'ParamAngleX',min:-30,max:30,keys:[-30,0,30]},{id:'ParamAngleY',min:-25,max:25,keys:[-25,0,25]}];
  const layerIds=[...doc.parts.map(p=>p.id),...hairIds,...withShadows?['shadow/bangs-face','shadow/bangs-side','shadow/side-face']:[],'head_accessories/bell'];
  const xml='<DOC><IMAGE><layers>'+layerIds.toReversed().map(id=>`<layer uuid="{${uuid(layerIds.indexOf(id)+1)}}" name="${id}" nodetype="paintlayer" visible="1" opacity="${id.startsWith('shadow/')?41:255}" compositeop="${id.startsWith('shadow/')?'multiply':'normal'}"/>`).join('')+'</layers></IMAGE></DOC>';
  if(withShadows){
    const id=(name:string)=>uuid(layerIds.indexOf(name)+1);
    await mkdir(join(task,'shadow/step01_mask'),{recursive:true});
    await writeFile(join(task,'shadow/step01_mask/shadows.json'),JSON.stringify({shadows:[
      {id:'bangs-face',casterPartId:'character:hair/bangs',receiverPartIds:['character:face/face_base'],casterLayerUuids:[id('hair/bangs')],receiverLayerUuids:[id('face/face_base')],shadowLayerUuid:id('shadow/bangs-face'),follow:'caster'},
      {id:'bangs-side',casterPartId:'character:hair/bangs',receiverPartIds:['character:'+hairIds[1]],casterLayerUuids:[id('hair/bangs')],receiverLayerUuids:[id(hairIds[1])],shadowLayerUuid:id('shadow/bangs-side'),follow:'caster'},
      {id:'side-face',casterPartId:'character:'+hairIds[1],receiverPartIds:['character:face/face_base'],casterLayerUuids:[id(hairIds[1])],receiverLayerUuids:[id('face/face_base')],shadowLayerUuid:id('shadow/side-face'),follow:'caster'},
    ]}));
  }
  const colors=Object.fromEntries(layerIds.map(id=>[id,'#ddaa88']));
  const makeKra=async(next=colors)=>zipSync({'maindoc.xml':strToU8(xml),'mergedimage.png':await sharp({create:{width:100,height:100,channels:4,background:'#ddaa88'}}).png().toBuffer(),'test-colours.json':strToU8(JSON.stringify(next))});
  const source=join(upstream,'character-nine-axis.kra'),kra=await makeKra();
  await writeFile(join(task,'original.kra'),kra);
  await writeFile(source,kra);
  doc.source=withDocument(doc,task,source).source;
  await writeFile(join(upstream,'deformers.json'),JSON.stringify(doc)); await writeFile(join(upstream,'.completed'),'');
  await writeStepSession(nine,'step06_jaw-line',{threadId:'jaw-thread',harness:'codex'});
  const materialRequests:any[]=[];
  const materials=new KraMaterials(async(document,directory,rows)=>{
    materialRequests.push(...rows);
    const zip=unzipSync(await readFile(document)),paint=JSON.parse(strFromU8(zip['test-colours.json']));
    return Promise.all(rows.map(async row=>{
      const id=layerIds[Number(row.uuid!.slice(-12))-1],bounds=row.bounds??[5,5,30,30] as [number,number,number,number];
      await sharp({create:{width:bounds[2],height:bounds[3],channels:4,background:paint[id]}}).png().toFile(join(directory,row.texture));
      return {...row,bounds};
    }));
  });
  const materialize: MaterialLoader=(directory,built,signal,context)=>materials.resolve(task,directory,built,signal,context);
  const edit = async (operations: Parameters<typeof editNineAxis>[1]) => {
    const file = join(output, 'hair.json');
    const author = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify(editNineAxis(author, operations)));
  };
  const build=async()=>materialize(output,await buildHair(output,upstream,undefined,materialize));
  return { root, task, nine, upstream, output, doc, source, colors, makeKra, materialize, materialRequests, edit, build };
}

async function selectFront(f: Awaited<ReturnType<typeof fixture>>, shadow=false){
  const part={id:'hair/bangs',uuid:uuid(f.doc.parts.length+1),level:'hair',bbox:[5,5,35,35],cols:6,rows:6};
  const operations:any[]=[{action:'add_part',part}];
  if(shadow)operations.push({action:'add_part',part:{...part,id:'hair/bangs/shadow',uuid:uuid(f.doc.parts.length+hairIds.length+1),shadow:{casters:['hair/bangs'],receivers:['face/face_base']},clip:{by:['face/face_base']}}});
  await f.edit(operations);
}
async function selectSide(f: Awaited<ReturnType<typeof fixture>>){
  await f.edit([{action:'add_part',part:{id:hairIds[1],uuid:uuid(f.doc.parts.length+2),level:'hair',bbox:[5,5,35,35],cols:6,rows:6}}]);
}
async function selectBack(f: Awaited<ReturnType<typeof fixture>>){
  await f.edit([{action:'add_part',part:{id:hairIds[2],uuid:uuid(f.doc.parts.length+3),level:'hair',bbox:[5,5,35,35],cols:6,rows:6}}]);
}

test('preparation retains UUID references only; maker explicitly selects a part and shadow and controls their grouping',async t=>{
  const f=await fixture(t,true);await prepareHair(f.output,f.upstream,f.task,f.materialize);
  const initial=JSON.parse(await readFile(join(f.output,'hair.json'),'utf8'));
  assert.equal(initial.parts.filter((p:any)=>p.level==='hair').length,0);
  assert.equal(f.materialRequests.length,0,'preparation must not read pixels');
  await selectFront(f,true);
  const before=await f.build(),shadow=before.doc.parts.find(p=>p.shadow)!;
  assert.deepEqual(shadow.shadow,{casters:['hair/bangs'],receivers:['face/face_base']});
  assert.ok(f.materialRequests.some(row=>row.uuid===shadow.uuid&&row.raw===true));
  await f.edit([{action:'create_warp',id:'hair/bangs/turn',targets:['hair/bangs']}]);
  let after=await f.build();assert.equal(after.doc.parts.find(p=>p.id===shadow.id)!.parent,undefined,'targets must not silently include a related part');
  await f.edit([{action:'reparent',targets:[shadow.id],parent:'hair/bangs/turn'},{action:'transform',id:'hair/bangs/turn',x:-30,translate:[-8,0]}]);
  after=await f.build();const moved=after.doc.parts.find(p=>p.id===shadow.id)!;
  const a=evaluatePoints(after.doc,moved,0,0),b=evaluatePoints(after.doc,moved,-30,0);assert.ok(Math.abs(b[0]-a[0]+8)<.01);
  await checkFrontRound(before,after);
  const author=JSON.parse(await readFile(join(f.output,'hair.json'),'utf8'));
  assert.ok(author.parts.every((p:any)=>!p.texture&&p.uuid));
  await assert.rejects(access(join(f.output,'layers')),{code:'ENOENT'});
});

test('hair copies the actually referenced jaw KRA once and preserves its own saved copy on continue',async t=>{
  const f=await fixture(t),source=await readFile(f.source);
  await prepareHair(f.output,f.upstream,f.task,f.materialize);
  const own=join(f.output,'character-nine-axis.kra'),author=JSON.parse(await readFile(join(f.output,'hair.json'),'utf8'));
  assert.deepEqual(await readFile(own),source);
  assert.equal(author.source.document,'nine-axis/step07_hair/character-nine-axis.kra');
  assert.equal(author.authoring.stage,'hair'); assert.equal(author.parts.filter((p:any)=>p.level==='hair').length,0);
  const edited=await f.makeKra({...f.colors,'hair/bangs':'#ffaacc'}); await writeFile(own,edited);
  await prepareHair(f.output,f.upstream,f.task,f.materialize);
  assert.deepEqual(await readFile(own),Buffer.from(edited));assert.deepEqual(await readFile(f.source),source);
  await rm(f.source);await prepareHair(f.output,f.upstream,f.task,f.materialize);
  assert.deepEqual(await readFile(own),Buffer.from(edited));
  await rm(own);
  await assert.rejects(prepareHair(f.output,f.upstream,f.task,f.materialize),Error);
});

test('the first-round check catches changes to other hair in the KRA',async t=>{
  const f=await fixture(t); await prepareHair(f.output,f.upstream,f.task,f.materialize);
  await selectFront(f);
  const before=await f.build();
  await f.edit([{action:'create_warp',id:'hair/bangs/turn',targets:['hair/bangs']},{action:'transform',id:'hair/bangs/turn',x:-30,translate:[-2,0]}]);
  await checkFrontRound(before,await f.build());
  await writeFile(join(f.output,'character-nine-axis.kra'),await f.makeKra({...f.colors,'hair/back_hair':'#224466'}));
  await assert.rejects(checkFrontRound(before,await f.build()),Error);
});

test('front preservation matches exact node IDs before a shared KRA UUID',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);await selectFront(f);
  const before=await f.build(),neck=before.doc.parts.find(part=>part.id==='neck')!;
  const extension={...structuredClone(neck),id:'neck_top_extension',texture:'layers/neck-extension.png',textureBounds:[0,0,3,2] as [number,number,number,number]};
  before.doc.parts.splice(before.doc.parts.indexOf(neck)+1,0,extension);
  const original=join(f.root,'neck-extension.png'),changed=join(f.root,'neck-extension-changed.png');
  await sharp({create:{width:3,height:2,channels:4,background:'#224466'}}).png().toFile(original);
  await sharp({create:{width:3,height:2,channels:4,background:'#775533'}}).png().toFile(changed);
  before.textures.set(extension.texture,original);
  const after={doc:structuredClone(before.doc),textures:new Map(before.textures)};
  await checkFrontRound(before,after);
  const current=after.doc.parts.find(part=>part.id===extension.id)!;
  current.bbox=[...current.bbox];current.bbox[0]+=1;
  await assert.rejects(checkFrontRound(before,after),Error);
  current.bbox=structuredClone(extension.bbox);
  after.textures.set(extension.texture,changed);
  await assert.rejects(checkFrontRound(before,after),Error);
});

test('remaining scope accepts arbitrary hair structures while excluding context and accessories',()=>{
  const scope=hairPreviewScope('remaining');
  for(const id of ['hair/braid','hair/cowlick','hair/free_form_bundle','hair/custom-uuid/strand','hair/bangs/shadow','hair/side_hair/extra_temples']){
    assert.ok(scope.includes({id,partId:id,level:'hair'}));assert.ok(hairRoundAllows('remaining')(id));
  }
  assert.ok(isHairId('hair/custom-uuid/strand'));assert.ok(isHairId('hair/back_hair/strand'));
  assert.ok(!scope.includes({id:'__kra__/unregistered',level:'hair',context:true}));
  assert.ok(!scope.includes({id:'head_accessories/bell',level:'accessory'}));assert.equal(scope.allowsPose(0,25),false);
});

test('remaining work is selected by unbound KRA UUID, even when its original name belongs to an earlier region',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);
  await selectFront(f);await selectSide(f);await selectBack(f);const before=await f.build();
  await f.edit([{action:'add_part',part:{id:'hair/side_hair/extra_temples',uuid:uuid(f.doc.parts.length+4),level:'hair',bbox:[5,5,35,35],cols:6,rows:6}}]);
  await checkHairRound(before,await f.build(),'remaining');
});

test('back round can keep artwork unchanged or coordinate front/side/back KRA paint while protecting the face',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);await selectFront(f);await selectSide(f);
  const before=await f.build();
  await assert.rejects(checkHairRound(before,before,'back'),Error);
  await selectBack(f);await checkHairRound(before,await f.build(),'back');
  for(const id of hairIds.slice(0,3))await f.edit([{action:'transform',id,x:-30,translate:[1,0]}]);
  await writeFile(join(f.output,'character-nine-axis.kra'),await f.makeKra({...f.colors,'hair/bangs':'#ffaacc',[hairIds[1]]:'#aaccff','hair/back_hair':'#cc8844'}));
  await checkHairRound(before,await f.build(),'back');
  await writeFile(join(f.output,'character-nine-axis.kra'),await f.makeKra({...f.colors,'face/face_base':'#224466'}));
  await assert.rejects(f.build(),Error);
});

test('an interrupted back round resumes its pending progress after a generic session reset',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);
  await writeFile(join(f.output,'.running'),'');
  await completeHairRound(f.output,'front');await completeHairRound(f.output,'side');
  await writeStepSession(f.nine,'step07_hair',{threadId:'hair-thread',harness:'codex'});
  const kra=await readFile(join(f.output,'character-nine-axis.kra'));
  await applyStepAction({name:'case',dir:f.root,section:'nine-axis',step:'step07_hair',action:'resume'});
  assert.equal(await readStepSession(f.nine,'step07_hair'),undefined);
  assert.equal((await readHairProgress(f.output)).next,'back');
  assert.deepEqual(await readFile(join(f.output,'character-nine-axis.kra')),kra);
});

test('side edits and preservation protect completed front geometry and native pixels',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);await selectFront(f);
  const before=await f.build();
  await selectSide(f);
  await f.edit([{action:'transform',id:hairIds[1],x:-30,translate:[-3,0]}]);
  const after=await f.build();await checkHairRound(before,after,'side');
  const front=after.doc.parts.find(p=>p.id==='hair/bangs')!;
  const original=structuredClone(front.bbox);front.bbox[0]+=1;
  await assert.rejects(checkHairRound(before,after,'side'),Error);
  front.bbox=original;
  await writeFile(join(f.output,'character-nine-axis.kra'),await f.makeKra({...f.colors,'hair/bangs':'#224466'}));
  await assert.rejects(checkHairRound(before,await f.build(),'side'),Error);
});

test('side preview scope includes completed front and active sides at Y=0',()=>{
  const scope=hairPreviewScope('side');
  for(const id of ['face/face_base','hair/bangs','hair/bangs/shadow','hair/side_hair/left','hair/side_hair/shadow'])assert.ok(scope.includes({id,partId:id,level:id.startsWith('face')?'face':'hair'}));
  for(const id of ['hair/back_hair','hair/braid','hair/accessory'])assert.ok(!scope.includes({id,partId:id,level:'hair'}));
  assert.equal(scope.allowsPose(-30,25),false);
});

test('hair progress rejects out-of-order, duplicate and skipped rounds',async t=>{
  const f=await fixture(t);await mkdir(f.output,{recursive:true});
  await assert.rejects(completeHairRound(f.output,'side'),Error);
  await assert.rejects(completeHairRound(f.output,'back'),Error);
  await completeHairRound(f.output,'front');
  await assert.rejects(completeHairRound(f.output,'front'),Error);
  await completeHairRound(f.output,'side');
  await assert.rejects(completeHairRound(f.output,'side'),Error);
  await completeHairRound(f.output,'back');
  assert.deepEqual(await readHairProgress(f.output),{version:2,completed:['front','side','back'],next:'remaining'});
  await assert.rejects(completeHairRound(f.output,'back'),Error);
  await completeHairRound(f.output,'remaining');
  assert.equal((await readHairProgress(f.output)).next, 'up');
  await assert.rejects(completeHairRound(f.output,'xy'),Error);
  for (const id of ['up','down','xy'] as const) await completeHairRound(f.output,id);
  assert.deepEqual(await readHairProgress(f.output),{version:2,completed:[...hairRounds],next:'done'});
  await assert.rejects(completeHairRound(f.output,'remaining'),Error);
  await writeFile(join(f.output,'hair-progress.json'),JSON.stringify({version:2,completed:['side'],next:'back'}));
  await assert.rejects(readHairProgress(f.output),Error);
});

test('back preview scope includes front, sides and back at Y=0',()=>{
  const scope=hairPreviewScope('back');
  for(const id of ['face/face_base',...hairIds.slice(0,3),'hair/back_hair/shadow','hair/bangs/shadow'])assert.ok(scope.includes({id,partId:id,level:id.startsWith('face')?'face':'hair'}));
  for(const id of ['hair/braid','head_accessories/bell']){assert.ok(!scope.includes({id,partId:id,level:'hair'}));assert.ok(!hairRoundAllows('back')(id));}
  assert.equal(scope.allowsPose(30,25),false);
  assert.ok(isBackHair('hair/back_hair/shadow'));assert.ok(!isBackHair('hair/back_hair_other'));
});

test('hair exposes only X while retaining completed face Y/XY and creates no vertical hair keys',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);
  await selectFront(f);
  await f.edit([{action:'create_warp',id:'hair/bangs/turn',targets:['hair/bangs']}]);
  const author=JSON.parse(await readFile(join(f.output,'hair.json'),'utf8'));
  const y=author.parameters.find((p:any)=>p.id==='ParamAngleY');
  assert.deepEqual([y.min,y.max,y.keys],[0,0,[0]]);
  for(const original of f.doc.parts){
    const current=author.parts.find((p:any)=>p.id===original.id);
    assert.deepEqual(current.keyformsY,original.keyformsY);
    assert.deepEqual(current.keyformsXY,original.keyformsXY);
  }
  for(const node of [...author.parts,...author.deformers].filter((p:any)=>isFrontHair(p.id))){
    assert.equal(node.keyformsY,undefined);assert.equal(node.keyformsXY,undefined);
  }
});

test('horizontal handoff preserves inherited Y/XY data and forbids changing its key set',async t=>{
  const f=await fixture(t),count=f.doc.parts.length;
  const hair={...structuredClone(f.doc.parts[0]),id:'hair/bangs',level:'hair' as const,uuid:uuid(count+1)};
  hair.keyformsY!['25'][0][0]+=2;
  f.doc.parts.push(hair);await writeFile(join(f.upstream,'deformers.json'),JSON.stringify(f.doc));
  await prepareHair(f.output,f.upstream,f.task,f.materialize);
  const path=join(f.output,'hair.json'),author=JSON.parse(await readFile(path,'utf8'));
  assert.deepEqual(author.parts.find((p:any)=>p.id===hair.id).keyformsY,hair.keyformsY);
  assert.deepEqual(author.parts.find((p:any)=>p.id===hair.id).keyformsXY,hair.keyformsXY);
  await buildHair(f.output,f.upstream);
  for(const change of ['add','delete']){
    const changed=structuredClone(author),part=changed.parts.find((p:any)=>p.id===hair.id);
    if(change==='add')part.keyformsY['12.5']=structuredClone(part.keyforms['0']);
    else delete part.keyformsY['25'];
    await writeFile(path,JSON.stringify(changed));
    await assert.rejects(buildHair(f.output,f.upstream),Error);
  }
});

test('hair build rejects a newly introduced vertical key',async t=>{
  const f=await fixture(t);await prepareHair(f.output,f.upstream,f.task,f.materialize);await selectFront(f);
  const path=join(f.output,'hair.json'),author=JSON.parse(await readFile(path,'utf8'));
  const front=author.parts.find((p:any)=>p.id==='hair/bangs');
  front.keyformsXY={'-30,25':structuredClone(front.keyforms['0'])};
  await writeFile(path,JSON.stringify(author));
  await assert.rejects(buildHair(f.output,f.upstream),Error);
});
