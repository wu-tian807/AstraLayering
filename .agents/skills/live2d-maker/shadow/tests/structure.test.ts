import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import { kraLayers } from '../../shared/kra-catalog.ts';
import { validateClipBase, validateMaskStructure, validateProjectionLayers } from '../../shared/projection-validation.ts';
import { createEditShadowsTool } from '../../shared/tools/edit_shadows/index.ts';
import { createShadowVisibility } from '../../shared/deformer/shadow-visibility.js';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
const xml = (extra='',reverse=false) => `<layers><layer uuid="group" name="Clipping" nodetype="grouplayer" passthrough="0"><layers>${reverse?'<layer uuid="base" name="Base" nodetype="grouplayer"/>':''}<layer uuid="shadow" name="Shadow" nodetype="paintlayer" colorspacename="RGBA" channelflags="1110" compositeop="normal"/>${!reverse?'<layer uuid="base" name="Base" nodetype="grouplayer"><layers><layer uuid="left" name="人物 | 001 legs/left" nodetype="paintlayer"/><layer uuid="right" name="人物 | 002 legs/right" nodetype="paintlayer"/></layers></layer>':''}${extra}</layers></layer></layers>`;
const relation = {id:'skirt',casterPartId:'clothing:skirt',receiverPartIds:['character:legs/left','character:legs/right'],casterLayerUuids:['right'],receiverLayerUuids:['left','right'],shadowLayerUuid:'shadow',clipBaseLayerUuid:'base',follow:'caster',blendMode:'normal',testOffsets:[[0,0],[10,0]],notes:'test'};
test('合法阴影名的 > 与 XML 实体不会漏掉 UUID；真实缺失和重复仍报错',()=>{
 const source = `<layers><!-- <layer uuid="fake"/> --><layer name="shadow | eyelid -> eyeball" uuid="{ABC}" nodetype="grouplayer"><layers><layer name='a &gt; b &amp; &quot;eye&quot; &#x4EBA;&#10;line' uuid='DEF' nodetype='paintlayer'><masks><mask name="wear > base" uuid="ghi" nodetype="transparencymask"/></masks></layer></layers></layer></layers>`;
 const layers = kraLayers(source);
 assert.equal(layers.size,3);
 assert.equal(layers.get('abc')?.name,'shadow | eyelid -> eyeball');
 assert.equal(layers.get('def')?.name,'a > b & "eye" 人\nline');
 assert.equal(layers.get('def')?.parent,'abc');
 assert.equal(layers.get('ghi')?.parent,'def');
 assert.throws(()=>kraLayers('<layers><layer name="shadow > base"/></layers>'),Error);
 assert.throws(()=>kraLayers('<layers><layer uuid="{ABC}"/><mask uuid="abc"/></layers>'),Error);
});
test('裁切 base 必须在影层下方，接收层在 base 中，下方没有其他 alpha 来源',()=>{
 assert.doesNotThrow(()=>validateClipBase(kraLayers(xml()),relation));
 assert.throws(()=>validateClipBase(kraLayers(xml('',true)),relation),Error);
 assert.throws(()=>validateClipBase(kraLayers(xml('<layer uuid="unrelated" nodetype="paintlayer"/>')),relation),Error);
 assert.throws(()=>validateClipBase(kraLayers(xml()),{...relation,receiverLayerUuids:['shadow']}),Error);
 assert.doesNotThrow(()=>validateClipBase(kraLayers(xml('<layer uuid="extra" nodetype="paintlayer" colorspacename="RGBA" channelflags="1110"/>')),relation));
});
test('原生透明度继承不可只声明 JSON，空 shadows 允许提交',()=>{
 const bindings={version:2,shadows:[relation],excluded:[]},parts=new Set(['clothing:skirt',...relation.receiverPartIds]);
 assert.doesNotThrow(()=>validateProjectionLayers(kraLayers(xml()),bindings,parts));
 assert.throws(()=>validateProjectionLayers(kraLayers(xml().replace('1110','1111')),bindings,parts),Error);
 assert.doesNotThrow(()=>validateProjectionLayers(kraLayers(xml()),{version:2,shadows:[]},parts));
});
test('接收层重组保留原穿戴蒙版；删除、错误归属和关闭蒙版均拒绝',()=>{
 const source = '<layers><layer uuid="torso" name="Torso" nodetype="paintlayer"><masks><mask uuid="wear" name="Wear mask" nodetype="transparencymask" visible="1" x="0" y="0"/></masks></layer><layer uuid="leg" name="Leg" nodetype="paintlayer"/></layers>';
 const original = kraLayers(source), bindings={version:2,shadows:[],excluded:['fixture']};
 assert.equal(original.get('wear')?.parent,'torso');
 const valid = '<layers><layer uuid="clip" name="Clip" nodetype="grouplayer"><layers>'+source+'</layers></layer></layers>';
 assert.doesNotThrow(()=>validateMaskStructure(kraLayers(valid),original,new Set(),bindings));
 assert.throws(()=>validateMaskStructure(kraLayers(valid.replace(/<mask[^>]+\/>/,'')),original,new Set(),bindings),Error);
 assert.throws(()=>validateMaskStructure(kraLayers(valid.replace('visible="1"','visible="0"')),original,new Set(),bindings),Error);
 const wrongParent=valid.replace(/<masks>.*?<\/masks>/,'').replace('<layer uuid="leg" name="Leg" nodetype="paintlayer"/>','<layer uuid="leg" name="Leg" nodetype="paintlayer"><mask uuid="wear" name="Wear mask" nodetype="transparencymask" visible="1" x="0" y="0"/></layer>');
 assert.throws(()=>validateMaskStructure(kraLayers(wrongParent),original,new Set(),bindings),Error);
 assert.equal(kraLayers(source.replace('<mask ','<layer ')).get('wear')?.parent,'torso');
});

test('edit_shadows creates, patches and removes links without changing the saved drawing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shadow-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'shadows.json'), document = join(root, 'character.kra');
  const layers = xml().replace('<layers>', '<layers><layer uuid="skirt" name="Skirt" nodetype="paintlayer"/>');
  const bytes = zipSync({ 'maindoc.xml': strToU8('<DOC><IMAGE width="10" height="10">' + layers + '</IMAGE></DOC>') });
  await writeFile(document, bytes);
  const tool = createEditShadowsTool(root);
  const edit = (...operations: object[]) => tool.execute({ operations }, new AbortController().signal);
  const read = async () => JSON.parse(await readFile(path, 'utf8'));
  await edit();
  assert.deepEqual(await read(), { version: 3, shadows: [] });
  await edit({ op: 'create_shadow', shadow: 'Shadow', casters: ['Skirt'], receivers: ['left'] },
    { op: 'set_shadow', shadow: '{SHADOW}', receivers: ['left', 'right'] });
  const saved = await read();
  assert.deepEqual(saved, { version: 3, shadows: [
    { shadowLayerUuid: 'shadow', casterLayerUuids: ['skirt'], receiverLayerUuids: ['left', 'right'] },
  ] });
  validateProjectionLayers(kraLayers(layers), saved);
  // Both UUIDs are valid, but only the first is under the clipping base.
  const invalid = structuredClone(saved);
  invalid.shadows[0].receiverLayerUuids = ['left', 'skirt'];
  const reason = /受影图层不属于实际裁切底层/;
  await assert.rejects(edit({ op: 'set_shadow', shadow: 'shadow', receivers: ['left', 'skirt'] }), reason);
  assert.deepEqual(await read(), saved);
  assert.throws(() => validateProjectionLayers(kraLayers(layers), invalid), reason);
  const visibility = createShadowVisibility(parseKraCatalog(bytes).layers, saved);
  assert.deepEqual(visibility.casters.get('shadow'), ['skirt']);
  assert.ok(visibility.hidden(id => id !== 'skirt').has('shadow'));
  await assert.rejects(edit({ op: 'remove_shadow', shadow: 'shadow' },
    { op: 'create_shadow', shadow: 'shadow', casters: ['missing'], receivers: ['right'] }));
  assert.deepEqual(await read(), saved);
  await edit({ op: 'remove_shadow', shadow: 'shadow' });
  assert.deepEqual((await read()).shadows, []);
  await writeFile(path, JSON.stringify({ version: 2, shadows: [relation] }));
  await edit({ op: 'set_shadow', shadow: 'shadow', casters: ['skirt'] });
  assert.deepEqual(await read(), saved);
  assert.deepEqual(await readFile(document), Buffer.from(bytes));
});

test('a projection follows the UUIDs of its caster and receivers regardless of layer names', () => {
  const source = xml().replace('人物 | 002 legs/right', 'renamed');
  const { layers } = parseKraCatalog(zipSync({ 'maindoc.xml': strToU8(
    '<DOC><IMAGE width="10" height="10">' + source + '</IMAGE></DOC>') }));
  const shadow = createShadowVisibility(layers, { version: 3, shadows: [
    { shadowLayerUuid: 'shadow', casterLayerUuids: ['right'], receiverLayerUuids: ['left'] },
  ] });
  assert.deepEqual(shadow.casters.get('shadow'), ['right']);
  assert.equal(shadow.hidden().has('shadow'), false);
  for (const absent of ['left', 'right']) assert.ok(shadow.hidden(id => id !== absent).has('shadow'));
});
