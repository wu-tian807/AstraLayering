import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startContinuation, checkContinuation } from '../continuation.ts';
import { mirrorDocument } from '../head.ts';
import { editNineAxis } from '../../shared/nine-axis-edit.js';
import { evaluatePoints } from '../../shared/nine-axis-model.js';
const box = [0,0,10,10], rest = [[0,0],[10,0],[0,10],[10,10]];
const part = (id:string):any=>({id,level:'face',group:'test',texture:'layers/a.png',textureBounds:box,bbox:box,cols:1,rows:1,keyforms:{'0':structuredClone(rest),'-30':structuredClone(rest),'30':structuredClone(rest)}});
const fixture=():any=>({version:2,kind:'head-nine-axis',axis:5,canvas:[20,20],source:{document:'source.kra',sha256:'x'},levels:[{id:'face',includes:['face']}],parameters:[{id:'ParamAngleX',keys:[-30,0,30]},{id:'ParamAngleY',keys:[0]}],deformers:[],parts:[part('a'),part('b'),part('neck')]});
test('Y parent movement and local correction preserve X and fixed neck; new warps author only the edited axis',()=>{
  const upstream=fixture(), y=startContinuation(upstream,'up');
  const doc=editNineAxis(y,[{action:'create_warp',id:'author-group',targets:['a','b']},{action:'create_warp',id:'local',parent:'author-group',targets:['a']},{action:'transform',id:'author-group',y:25,translate:[3,2]},{action:'transform',id:'local',y:25,translate:[1,0]}]);
  checkContinuation(doc,upstream,'up');
  assert.deepEqual([...evaluatePoints(doc,doc.parts[0],0,25)].slice(0,2),[4,2]);
  assert.deepEqual([...evaluatePoints(doc,doc.parts[1],0,25)].slice(0,2),[3,2]);
  for(const p of doc.parts)assert.deepEqual([...evaluatePoints(doc,p,-30,0)],rest.flat());
  assert.deepEqual([...evaluatePoints(doc,doc.parts[2],-30,25)],rest.flat());
  assert.deepEqual(Object.keys(doc.deformers[1].keyformsY!).sort(),['25']);
  assert.deepEqual(Object.keys(doc.deformers[1].keyforms),['0']);
  const changed=editNineAxis(doc,[{action:'transform',id:'a',x:-30,translate:[1,0]}]);
  assert.throws(()=>checkContinuation(changed,upstream,'up'),Error);
  assert.throws(()=>checkContinuation(doc,upstream,'down'),Error);
});
test('sparse Y warps and static registrations survive down and corner continuation without requiring unrelated axes',()=>{
  const original=fixture(),author=startContinuation(original,'up');
  const up=editNineAxis(author,[
    {action:'create_warp',id:'pitch-carrier',targets:['a']},
    {action:'transform',id:'pitch-carrier',y:25,translate:[2,1]},
    {action:'add_part',part:{id:'face/static-mask',level:'face',material:'transparent',role:'mask',bbox:box,cols:1,rows:1}},
  ]) as typeof author;
  const down=startContinuation(up,'down');checkContinuation(down,up,'down');
  const xy=startContinuation(down,'xy');checkContinuation(xy,down,'xy');
  const mask=xy.parts.find(p=>p.id==='face/static-mask')!;
  assert.deepEqual(Object.keys(mask.keyforms),['0']);
  assert.equal(mask.keyformsY,undefined);assert.equal(mask.keyformsXY,undefined);
  for(const x of [-30,0,30])assert.deepEqual([...evaluatePoints(xy,xy.parts[0],x,25)],[...evaluatePoints(up,up.parts[0],x,25)]);
  const damaged=structuredClone(xy);delete damaged.parts[0].keyformsXY!['-30,25'];
  assert.throws(()=>checkContinuation(damaged,down,'xy'),Error);
});
test('corner initialization fills missing main poses and preserves inherited main and auxiliary forms',()=>{
  const up=startContinuation(fixture(),'up'),upstream=startContinuation(up,'down');
  const part=upstream.parts[0];
  part.keyforms['-30']=rest.map(([x,y])=>[x+3,y]);
  part.keyformsY!['25']=rest.map(([x,y])=>[x,y+2]);
  part.keyformsXY={
    '-30,25':rest.map(([x,y])=>[x+4,y+3]),
    '-15,12.5':rest.map(([x,y])=>[x+1,y+1]),
  };
  const before=structuredClone(upstream),xy=startContinuation(upstream,'xy');
  checkContinuation(xy,upstream,'xy');
  assert.deepEqual(xy.parts[0].keyformsXY!['-30,25'],part.keyformsXY['-30,25']);
  assert.deepEqual(xy.parts[0].keyformsXY!['-15,12.5'],part.keyformsXY['-15,12.5']);
  assert.deepEqual(xy.parts[0].keyformsXY!['-30,-25'],part.keyforms['-30']);
  assert.deepEqual(xy.parts[0].keyformsXY!['30,25'],part.keyformsY!['25']);
  assert.deepEqual(upstream,before,'initializing a stage never rewrites the upstream document');
});
test('corners mirror composed hierarchies with artist-defined node pairs',()=>{
  const upstream=fixture(); upstream.parts=upstream.parts.filter((p:any)=>p.id!=='neck');
  const up=startContinuation(upstream,'up'), y=startContinuation(up,'down'), xy=startContinuation(y,'xy');
  const doc=editNineAxis(xy,[{action:'create_warp',id:'custom-far',targets:['a']},{action:'create_warp',id:'custom-near',targets:['b']},{action:'mirror_pair',targets:['custom-far','custom-near']},{action:'mirror_pair',targets:['a','b']},{action:'transform',id:'custom-far',x:-30,y:25,translate:[3,1]},{action:'transform',id:'a',x:-30,y:25,translate:[1,0]},{action:'transform',id:'custom-near',x:-30,y:25,translate:[2,0]}]);
  checkContinuation(doc,y,'xy');
  assert.deepEqual(Object.keys(doc.deformers[0].keyformsXY!).sort(),['-30,-25','-30,25','30,-25','30,25']);
  const mirrored=mirrorDocument(doc,5,'keyformsXY');
  assert.deepEqual([...evaluatePoints(mirrored,mirrored.parts[1],30,25)].slice(0,2),[-4,1]);
  assert.deepEqual([...evaluatePoints(mirrored,mirrored.parts[0],30,25)].slice(0,2),[-2,0]);
  const removed=editNineAxis(doc,[{action:'remove_warp',id:'custom-near'}]);
  assert.equal(removed.deformers[0].mirror,undefined);
});
test('continuation trusts referenced upstream metadata and legacy fingerprints while protecting the current author scope',()=>{
  const upstream=fixture(), doc=startContinuation(upstream,'up');
  assert.deepEqual(doc.authoring,{stage:'up'});
  // Old authors retain their diagnostic field without binding continuation to it.
  doc.authoring.upstreamSha256='legacy-fingerprint';
  const referenced=JSON.parse(JSON.stringify({...upstream,notes:'updated explanation'},null,2));
  assert.equal(checkContinuation(doc,referenced,'up'),doc);
  for(const field of ['axis','canvas','source'] as const){
    const changed=structuredClone(doc);
    changed[field]=field==='axis'?6:field==='canvas'?[30,20]:{document:'other.kra'};
    assert.throws(()=>checkContinuation(changed,referenced,'up'),Error);
  }
  const missing=structuredClone(doc);missing.parts.pop();
  assert.throws(()=>checkContinuation(missing,referenced,'up'),Error);
});

 test('down is independent of up key edits and protects the completed up pose and fixed neck',()=>{
  const x=fixture(),up=startContinuation(x,'up');
  const madeUp=editNineAxis(up,[{action:'create_warp',id:'face-group',targets:['a','b']},{action:'transform',id:'face-group',y:25,translate:[2,-1]}]) as typeof up;
  checkContinuation(madeUp,x,'up');
  const down=startContinuation(madeUp,'down');
  const madeDown=editNineAxis(down,[{action:'transform',id:'face-group',y:-25,translate:[-1,3]}]) as typeof down;
  checkContinuation(madeDown,madeUp,'down');
  for(const p of madeDown.parts)assert.deepEqual([...evaluatePoints(madeDown,p,0,25)],[...evaluatePoints(madeUp,madeUp.parts.find(q=>q.id===p.id)!,0,25)]);
  assert.throws(()=>checkContinuation(editNineAxis(madeDown,[{action:'transform',id:'a',y:25,translate:[1,0]}]),madeUp,'down'),Error);
  assert.throws(()=>checkContinuation(editNineAxis(madeDown,[{action:'transform',id:'neck',y:-25,translate:[0,1]}]),madeUp,'down'),Error);
});
