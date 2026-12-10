import '../../shared/tests/ignore-local-env.ts';
import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {zipSync,unzipSync,strToU8,strFromU8} from 'fflate';
import sharp from 'sharp';
import {joint,grid,pts} from './axis-fixtures.ts';
import { prepareAccessories, buildAccessories, checkAccessories, checkAccessoryShadows, accessoryPreviewScope } from '../accessories.ts';
import {KraMaterials,type MaterialLoader} from '../kra-materials.ts';
import { editNineAxis } from '../../shared/nine-axis-edit.js';
import { writeStepSession } from '../../shared/agents/step-session.ts';
import {readStep} from '../../shared/step-chain.ts';
import {runSection} from '../../shared/step-section.ts';

const uuid=(i:number)=>`00000000-0000-0000-0000-${String(i).padStart(12,'0')}`;
async function fixture(t:TestContext){
  const root=await mkdtemp(join(tmpdir(),'nine-accessories-')),task=join(root,'case'),nine=join(task,'nine-axis');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const upstream=join(nine,'step07_hair'),output=join(nine,'step08_head-accessories');await mkdir(upstream,{recursive:true});
  const doc=joint();doc.parts.forEach((p,i)=>p.uuid=uuid(i+1));
  for(const a of doc.axisSources!)a.doc.parts.forEach((p,i)=>p.uuid=uuid(i+1));
  const hair=grid('hair/bangs',[10,10,90,90]);hair.level='hair';hair.keyforms=Object.fromEntries([-30,0,30].map(x=>[x,pts(hair)]));
  doc.deformers.push({...hair,id:'hair/turn'});
  doc.parts.push({...hair,uuid:uuid(5),parent:'hair/turn',textureBounds:[10,10,80,80]});doc.levels.push({id:'hair',includes:['face','hair']});
  doc.parameters=[{id:'ParamAngleX',min:-30,max:30,keys:[-30,0,30]},{id:'ParamAngleY',min:0,max:0,keys:[0]}];
  doc.source={document:'nine-axis/step07_hair/character-nine-axis.kra',geometryDocument:'original.kra'};
  const layerIds=[...doc.parts.map(p=>p.id),'head_accessories/object','accessory-shadow'];
  const xml='<DOC><IMAGE><layers>'+layerIds.toReversed().map((id)=>`<layer uuid="{${uuid(layerIds.indexOf(id)+1)}}" name="${id}" nodetype="paintlayer" visible="1" opacity="${id==='accessory-shadow'?100:255}" compositeop="${id==='accessory-shadow'?'multiply':'normal'}"/>`).join('')+'</layers></IMAGE></DOC>';
  const colors=Object.fromEntries(layerIds.map(id=>[id,'#ddaa88']));
  const makeKra=async(paint=colors)=>zipSync({'maindoc.xml':strToU8(xml),'mergedimage.png':await sharp({create:{width:100,height:100,channels:4,background:'#ddaa88'}}).png().toBuffer(),'colors.json':strToU8(JSON.stringify(paint))});
  const source=join(upstream,'character-nine-axis.kra');await writeFile(source,await makeKra());
  for(const file of ['hair.json','deformers.json'])await writeFile(join(upstream,file),JSON.stringify(doc));
  for(const file of ['source.json','export-record.json','notes.md','character-nine-axis.png'])await writeFile(join(upstream,file),file.endsWith('.json')?'{}':'fixture');
  await writeFile(join(upstream,'.completed'),'');await writeFile(join(upstream,'hair-progress.json'),JSON.stringify({version:2,completed:['front','side','back','remaining'],next:'done'}));
  await writeStepSession(nine,'step07_hair',{threadId:'accepted-hair',harness:'codex'});
  {await mkdir(join(task,'shadow/step01_mask'),{recursive:true});await writeFile(join(task,'shadow/step01_mask/shadows.json'),JSON.stringify({shadows:[{id:'object-hair',casterPartId:'character:head_accessories/object',receiverPartIds:['character:hair/bangs'],casterLayerUuids:[uuid(6)],receiverLayerUuids:[uuid(5)],shadowLayerUuid:uuid(7)}]}));}
  const materials=new KraMaterials(async(document,dir,rows)=>{
    const paint=JSON.parse(strFromU8(unzipSync(await readFile(document))['colors.json']));
    return Promise.all(rows.map(async row=>{
      const bounds=row.bounds??[10,10,30,30] as [number,number,number,number],id=layerIds[Number(row.uuid!.slice(-12))-1];
      await sharp({create:{width:bounds[2],height:bounds[3],channels:4,background:paint[id]}}).png().toFile(join(dir,row.texture));return {...row,bounds};
    }));
  });
  const materialize:MaterialLoader=(dir,built,signal,context)=>materials.resolve(task,dir,built,signal,context);
  const edit = async (operations: Parameters<typeof editNineAxis>[1]) => {
    const file = join(output, 'accessories.json');
    const author = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify(editNineAxis(author, operations)));
  };
  const build=async()=>materialize(output,await buildAccessories(output,upstream,undefined,materialize));
  const select=async(shadow=true)=>{
    const part={id:'head_accessories/object',uuid:uuid(6),level:'accessory',bbox:[10,10,40,40],cols:4,rows:4};
    const operations:any[]=[{action:'add_part',part}];
    if(shadow)operations.push({action:'add_part',part:{...part,id:'head_accessories/object/shadow',uuid:uuid(7),shadow:{casters:[part.id],receivers:['hair/bangs']},clip:{by:['hair/bangs']}}});
    await edit(operations);
  };
  return { task, upstream, output, source, doc, colors, makeKra, materialize, edit, build, select };
}

test('accessories bind only UUIDs, preserve the owned KRA on continue, and inherit all face/hair axes',async t=>{
  const f=await fixture(t);await prepareAccessories(f.output,f.upstream,f.task,f.materialize);
  const before=await f.build();await f.select(true);await checkAccessories(before,await f.build());
  await f.edit([{action:'reparent',targets:['head_accessories/object'],parent:'hair/turn'}]);
  await checkAccessories(before,await f.build());
  const built=await f.build(),shadow=built.doc.parts.find(p=>p.shadow)!;
  assert.deepEqual(shadow.shadow,{casters:['head_accessories/object'],receivers:['hair/bangs']});
  assert.deepEqual(shadow.shadow!.receivers,['hair/bangs']);
  const author=JSON.parse(await readFile(join(f.output,'accessories.json'),'utf8'));
  assert.ok(author.parts.every((p:any)=>p.uuid&&!p.texture));
  assert.deepEqual(author.parts.find((p:any)=>p.id==='hair/bangs').keyformsY,undefined);
  assert.deepEqual(author.parts.find((p:any)=>p.id==='face/face_base').keyformsXY,f.doc.parts[0].keyformsXY);
  const own=join(f.output,'character-nine-axis.kra'),modified=await f.makeKra({...f.colors,'head_accessories/object':'#ffaacc'});
  await writeFile(own,modified);await prepareAccessories(f.output,f.upstream,f.task,f.materialize);
  assert.deepEqual(await readFile(own),Buffer.from(modified));assert.notDeepEqual(await readFile(f.source),Buffer.from(modified));
  await rm(own);await assert.rejects(prepareAccessories(f.output,f.upstream,f.task,f.materialize),Error);
});

test('accessories reject unbound static ornaments and changes to completed hair artwork',async t=>{
  const f=await fixture(t);await prepareAccessories(f.output,f.upstream,f.task,f.materialize);const before=await f.build();
  await assert.rejects(checkAccessories(before,before),Error);await f.select();
  await writeFile(join(f.output,'character-nine-axis.kra'),await f.makeKra({...f.colors,'hair/bangs':'#ff0000'}));
  await assert.rejects(f.build(),Error);
});

test('accessories continue with legacy fingerprints and upstream metadata changes while retaining their owned artwork',async t=>{
  const f=await fixture(t);await prepareAccessories(f.output,f.upstream,f.task,f.materialize);
  const path=join(f.output,'accessories.json'),author=JSON.parse(await readFile(path,'utf8'));
  assert.deepEqual(author.authoring,{stage:'accessories'});
  author.authoring.upstreamSha256='legacy-fingerprint';
  await writeFile(path,JSON.stringify(author));
  const own=await readFile(join(f.output,'character-nine-axis.kra'));
  await writeFile(join(f.upstream,'deformers.json'),JSON.stringify({...f.doc,notes:'updated explanation'},null,2));
  await prepareAccessories(f.output,f.upstream,f.task,f.materialize);
  await f.select();
  assert.ok((await f.build()).doc.parts.some(p=>p.id==='head_accessories/object'));
  assert.deepEqual(await readFile(join(f.output,'character-nine-axis.kra')),own);
});

test('native accessory shadows are required when their actual dependencies exist',async t=>{
  const f=await fixture(t);await prepareAccessories(f.output,f.upstream,f.task,f.materialize);await f.select(false);
  await assert.rejects(checkAccessoryShadows(f.task,(await f.build()).doc),Error);
});

test('preview includes completed face/hair and registered accessories, with no static placeholders or Y poses',async()=>{
  for(const p of [{id:'face/face_base',level:'face'},{id:'hair/braid',level:'hair'},{id:'head_accessories/object',level:'accessory'}])assert.ok(accessoryPreviewScope.includes(p));
  assert.equal(accessoryPreviewScope.includes({id:'__kra__/unknown',level:'accessory',context:true}),false);

});

test('a saved round that is still waiting stops the sequential chain before accessories',async t=>{
  const root=await mkdtemp(join(tmpdir(),'nine-accessory-order-'));t.after(()=>rm(root,{recursive:true,force:true}));let started=false;
  await runSection({directory:root,steps:[{number:8,note:'hair'},{number:9,note:'head-accessories'}],async step(s){return async()=>{if(s.id==='step08_head-accessories')started=true;};},async finished(){return false;}});
  assert.equal(started,false);assert.equal((await readStep(join(root,'step08_head-accessories'))).status,'absent');
});
