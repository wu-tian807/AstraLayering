import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkOwnedEdit, nodeOwners, ownsNode, previewAvailability } from '../ownership.ts';
import type { HeadDeformer, HeadNineAxis } from '../../shared/nine-axis-model.js';
import { hairRoundLabel, type HairRound } from '../hair-progress.ts';
import { withinPart, partVisible } from '../ownership.ts';

const isFrontHair = (partId: string) => withinPart(partId,'hair/bangs') || withinPart(partId,'hair/front_hair');
const isSideHair = (partId: string) => withinPart(partId,'hair/side_hair');
const isBackHair = (partId: string) => withinPart(partId,'hair/back_hair');
const isHeadHair = (id: string) => isFrontHair(id) || isSideHair(id) || isBackHair(id);
const isHairId = (partId:string) => withinPart(partId,'hair');
// Remaining hair is selected from the actual document, not a fixed list of styles.
const hairRoundAllows = (round: HairRound) => round === 'front' ? isFrontHair : round === 'side' ? isSideHair : round === 'back' ? isHeadHair : isHairId;
const hairPreviewScope = (round: HairRound) => ({
  allows:hairRoundAllows(round),
  includes: (part: { id: string; level: string; partId?: string; context?: boolean; shadow?: HeadDeformer['shadow'] }, doc?: HeadNineAxis): boolean => {
    const visible=(partId:string)=>withinPart(partId,'face')||withinPart(partId,'neck')||isFrontHair(partId)
      ||round!=='front'&&isSideHair(partId)||round==='back'&&isBackHair(partId)||round==='remaining'&&isHairId(partId);
    return partVisible(part,doc,visible);
  },
  allowsPose: (_x: number, y: number) => y === 0,
  label: `${hairRoundLabel(round)}轮次 left/right 预览只允许 Y=0`,
});
const isAccessoryId = (partId:string) => withinPart(partId,'head_accessories');
const accessoryPreviewScope = {
  allows:isAccessoryId,
  includes:(part:Parameters<typeof partVisible>[0],doc?:HeadNineAxis)=>partVisible(part,doc,
    partId=>['face','neck','hair','head_accessories'].some(root=>withinPart(partId,root))),
  allowsPose:(_x:number,y:number)=>y===0,
  label:'头部饰品 left/right 预览只允许 Y=0',
};


const grid = { bbox:[0,0,10,10],cols:1,rows:1,keyforms:{'0':[[0,0],[10,0],[0,10],[10,10]]} };
function fixture(): any {
  return {version:2,kind:'head-nine-axis',levels:[{id:'hair',includes:['face','hair']}],
    deformers:[{...structuredClone(grid),id:'carrier-17',level:'hair'}],
    parts:[
      {...structuredClone(grid),id:'paint-A',partId:'character:hair/bangs',level:'hair',parent:'carrier-17'},
      {...structuredClone(grid),id:'paint-B',partId:'character:hair/side_hair/left',level:'hair'},
      {...structuredClone(grid),id:'skin',partId:'character:face/face_base',level:'face'},
      {...structuredClone(grid),id:'unrelated-shadow-name',partId:'character:hair/bangs',level:'hair',parent:'carrier-17',shadow:{casters:['paint-A'],receivers:['skin']}},
      {...structuredClone(grid),id:'deferred-shadow',partId:'character:hair/bangs',level:'hair',shadow:{casters:['paint-A'],receivers:['paint-B']}},
    ]};
}
test('part ownership, carrier permissions and preview survive arbitrary node renaming',()=>{
  const original=fixture(),renamed=structuredClone(original),names=new Map([...renamed.parts,...renamed.deformers].map((n:any,i:number)=>[n.id,'arbitrary-'+i]));
  for(const n of [...renamed.parts,...renamed.deformers]) {
    n.id=names.get(n.id);if(n.parent)n.parent=names.get(n.parent);
    if(n.shadow)for(const key of ['casters','receivers'])n.shadow[key]=n.shadow[key].map((id:string)=>names.get(id));
  }
  const front=hairPreviewScope('front');
  for(const doc of [original,renamed]) {
    assert.deepEqual([...nodeOwners(doc,doc.deformers[0])],['hair/bangs','face/face_base']);
    assert.equal(ownsNode(doc,doc.deformers[0],front),true);
    const visible=doc.parts.map((p:any)=>hairPreviewScope('front').includes(p,doc));
    assert.deepEqual(visible,[true,false,true,true,false]);
    assert.equal(hairPreviewScope('side').includes(doc.parts[4],doc),true);
  }
});
test('a carrier containing protected hair cannot acquire permission through its name',()=>{
  const before=fixture();before.parts[1].parent=before.deformers[0].id;
  before.deformers[0].id='hair/bangs/claim';for(const p of before.parts)if(p.parent)p.parent='hair/bangs/claim';
  const after=structuredClone(before);after.deformers[0].keyforms['0'][0][0]+=1;
  const front=hairPreviewScope('front');
  assert.equal(ownsNode(before,before.deformers[0],front),false);
  assert.throws(()=>checkOwnedEdit(before,after,front),Error);
});
test('side parts can attach to a read-only front carrier without acquiring permission to edit it',()=>{
  const before=fixture(),after=structuredClone(before),side=hairPreviewScope('side');
  after.parts[1].parent=after.deformers[0].id;
  checkOwnedEdit(before,after,side);
  const changed=structuredClone(after);changed.deformers[0].keyforms['0'][0][0]+=1;
  assert.throws(()=>checkOwnedEdit(after,changed,side),Error);
});
test('a projection is deferred until both endpoints are available and belongs to the round making either endpoint',()=>{
  const doc=fixture(),front=hairPreviewScope('front'),side=hairPreviewScope('side');
  const toFace=doc.parts[3],toSide=doc.parts[4];
  assert.equal(ownsNode(doc,toFace,front),true);assert.equal(ownsNode(doc,toFace,side),false);
  assert.equal(ownsNode(doc,toSide,front),false);assert.equal(ownsNode(doc,toSide,side),true);
  assert.deepEqual(previewAvailability(doc,toSide,front.includes),{available:false,waitingFor:['paint-B']});
  assert.deepEqual(previewAvailability(doc,toSide,side.includes),{available:true,waitingFor:[]});
  assert.equal(ownsNode(doc,doc.parts[0],side),false,'a relation never grants editing its completed caster');
});
test('hair-to-accessory projection becomes editable at the accessory endpoint while the hair remains protected',()=>{
  const doc=fixture(),ornament={...structuredClone(grid),id:'object-X',partId:'character:head_accessories/object',level:'accessory'};
  const shadow={...structuredClone(grid),id:'projection-Y',partId:'character:hair/bangs',level:'hair' as const,shadow:{casters:['paint-A'],receivers:['object-X']}};
  doc.parts.push(ornament,shadow);
  assert.equal(ownsNode(doc,shadow,hairPreviewScope('remaining')),false);
  assert.equal(ownsNode(doc,shadow,accessoryPreviewScope),true);
  assert.equal(ownsNode(doc,doc.parts[0],accessoryPreviewScope),false);
  assert.equal(accessoryPreviewScope.includes(shadow,doc),true);
});
test('unregistered context and future receivers stay out of the current round',()=>{
  const doc=fixture();doc.parts[0].context=true;
  assert.equal(hairPreviewScope('front').includes(doc.parts[0],doc),false);
  assert.equal(hairPreviewScope('front').includes(doc.parts[4],doc),false);
});
