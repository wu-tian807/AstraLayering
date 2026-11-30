import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { startWorkbench } from './workbench-server.ts';
import { KraMaterials } from '../../.agents/skills/live2d-maker/nine-axis/kra-materials.ts';
import { kraContents } from '../../.agents/skills/live2d-maker/shadow/delivery.ts';
import { nineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { saveNineAxis } from '../nine-axis-save.ts';

test('workbench follows KRA without a composite PNG, serves KRA exports, and refreshes on KRA-only saves', async t => {
  const root=await mkdtemp(join(tmpdir(),'web-nine-kra-')), project=join(root,'case');
  const path=nineAxisArtifacts.neutralDeformers, stage=join(project,dirname(path));
  const source='shadow/step01_mask/character-shadowed.kra', kra=join(project,source), uuid='11111111-1111-1111-1111-111111111111';
  const body = '22222222-2222-2222-2222-222222222222';
  const shadow = '33333333-3333-3333-3333-333333333333';
  await mkdir(stage,{recursive:true}); await mkdir(dirname(kra),{recursive:true});
  await writeFile(join(project,'run.json'),JSON.stringify({
    version:1, name:'case', sections:{}, jobs:1, status:'ready', krita:join(root,'task-krita'),
  }));
  const doc={version:2,kind:'head-nine-axis',canvas:[12,12],source:{document:source},levels:[{id:'face',includes:['face']}],deformers:[],parts:[{id:'face/face_base',uuid,level:'face',texture:'layers/face.png',textureBounds:[0,0,12,12],bbox:[0,0,12,12],cols:1,rows:1,keyforms:{'0':[[0,0],[12,0],[0,12],[12,12]]}}]} as any;
  await writeFile(join(project,path),JSON.stringify(doc));
  await writeFile(join(dirname(kra), 'shadows.json'), JSON.stringify({ shadows: [{
    id: 'face-cast', casterPartId: 'character:face/face_base', casterLayerUuids: [uuid],
    receiverPartIds: ['character:body'], receiverLayerUuids: [body], shadowLayerUuid: shadow, follow: 'caster',
  }] }));
  const materializer=new KraMaterials(async (document,directory,rows)=>Promise.all(rows.map(async row=>{
    await writeFile(join(directory,row.texture),kraContents(await readFile(document)).merged);
    return {...row,bounds:row.bounds ?? [0,0,12,12]};
  })));
  const saveKra=async(colour:string, order = [uuid, body, shadow])=>{
    const png=await sharp({create:{width:12,height:12,channels:4,background:colour}}).png().toBuffer();
    const layers: Record<string, string> = {
      [uuid]: `<layer uuid="{${uuid}}" name="face/face_base" nodetype="paintlayer" visible="1"/>`,
      [body]: `<layer uuid="{${body}}" name="body" nodetype="paintlayer" visible="1"/>`,
      [shadow]: `<layer uuid="{${shadow}}" name="cast" nodetype="paintlayer" visible="1" compositeop="multiply"/>`,
    };
    await writeFile(kra,zipSync({'maindoc.xml':strToU8(`<DOC><IMAGE><layers>${order.map(id => layers[id]).join('')}</layers></IMAGE></DOC>`),'mergedimage.png':png}));
  };
  await saveKra('#f00');
  const { url: base } = await startWorkbench(t, {defaultDir:root,settingsPath:join(root,'settings.json')});
  t.after(() => rm(root, { recursive: true, force: true }));
  const get=async(route:string,extra:Record<string,string>={})=>fetch(base+route+'?'+new URLSearchParams({folder:project,...extra}));
  const first=await(await get('/api/studio/project')).json() as any;
  assert.equal(first.files.document.path,source); assert.equal(first.files.document.available,true);
  assert.equal(first.nineAxisDocument,true); assert.equal(first.files.color.available,false);
  const uncached=await get('/api/studio/nine-axis/materials',{path});
  assert.equal(uncached.status,400);
  await materializer.resolve(project,stage,{doc,textures:new Map()});
  const initial=await(await get('/api/studio/nine-axis/materials',{path})).json() as any;
  assert.equal(initial.document,source); assert.equal(initial.version,first.nineAxis.version);
  const readTexture=async(url:string)=>[...(await sharp(Buffer.from(await(await fetch(new URL(url,base+'/'))).arrayBuffer())).raw().toBuffer()).subarray(0,4)];
  assert.deepEqual(await readTexture(initial.textures[0]),[255,0,0,255]);
  await materializer.resolve(project,stage,{doc,textures:new Map()},undefined,'studio');
  const studioResponse = await get('/api/studio/nine-axis/materials',{path,scene:'studio'});
  assert.equal(studioResponse.status, 200);
  const studio = await studioResponse.json() as any;
  assert.deepEqual(studio.doc.parts.map((part: any) => part.uuid), [uuid]);
  assert.deepEqual(studio.studioLayers.map((layer: any) => [layer.uuid, layer.projection]), [
    [body, undefined], [shadow, { casters: [uuid], receivers: [body] }],
  ]);
  assert.deepEqual(studio.paintStack.map((layer: any) => layer.id), [shadow, body, uuid]);
  assert.deepEqual(await readTexture(studio.textures[1]),[255,0,0,255]);
  await saveKra('#f00', [body, uuid, shadow]);
  await materializer.resolve(project,stage,{doc,textures:new Map()},undefined,'studio');
  const reordered = await (await get('/api/studio/nine-axis/materials',{path,scene:'studio'})).json() as any;
  assert.deepEqual(reordered.paintStack.map((layer: any) => layer.id), [shadow, uuid, body]);
  assert.deepEqual(reordered.doc.parts, studio.doc.parts);
  await saveKra('#0f0');
  await materializer.resolve(project,stage,{doc,textures:new Map()});
  const next=await(await get('/api/studio/project')).json() as any;
  assert.notEqual(next.nineAxis.version,first.nineAxis.version);
  await assert.rejects(saveNineAxis(project,{path,version:first.nineAxis.version,document:doc}),Error);
  const latest=await(await get('/api/studio/nine-axis/materials',{path})).json() as any;
  assert.deepEqual(await readTexture(latest.textures[0]),[0,255,0,255]);
  assert.deepEqual(await readTexture(initial.textures[0]),[255,0,0,255],'a batch keeps its original immutable KRA snapshot');
  assert.equal((await get('/api/studio/nine-axis/materials',{path:'../../outside.json'})).status,400);
  assert.equal((await get('/api/studio/nine-axis/texture',{key:initial.revision,index:'0'})).status,400);
});

test('studio adds native correction RGB only over the visible lower paint in its own group', async t => {
  const root = await mkdtemp(join(tmpdir(), 'web-nine-add-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = nineAxisArtifacts.neutralDeformers, stage = join(root, dirname(path));
  const source = 'shadow/step01_mask/character-shadowed.kra';
  const doc = { version: 2, kind: 'head-nine-axis', canvas: [20, 12], source: { document: source },
    levels: [{ id: 'face', includes: ['face'] }], deformers: [], parts: [
      { id: 'right', uuid: 'right', level: 'face', bbox: [8, 0, 12, 12], textureBounds: [8, 0, 4, 12],
        cols: 1, rows: 1, keyforms: { '0': [[8, 0], [12, 0], [8, 12], [12, 12]] } },
    ] } as any;
  const paint = (id: string, extra = '') => `<layer uuid="${id}" name="${id}" nodetype="paintlayer" ${extra}/>`;
  const group = (id: string, children: string) => `<layer uuid="${id}" nodetype="grouplayer" passthrough="0"><layers>${children}</layers></layer>`;
  const xml = '<DOC><IMAGE><layers>' + group('clipping',
    paint('upper') + paint('correction', 'compositeop="add" colorspacename="RGBA" channelflags="1110" opacity="128"') +
    paint('other-correction', 'alphainherit="1" visible="0"') + group('base', paint('left') + paint('right'))) +
    paint('unrelated') + '</layers></IMAGE></DOC>';
  await mkdir(stage, { recursive: true });
  await mkdir(join(root, dirname(source)), { recursive: true });
  await writeFile(join(root, 'run.json'), JSON.stringify({ version: 1, name: 'fixture', sections: {}, jobs: 1, status: 'ready' }));
  await writeFile(join(root, path), JSON.stringify(doc));
  const pixelPng = (rgba: number[], width: number, height: number) => sharp(
    Buffer.from(Array.from({ length: width * height }, () => rgba).flat()), { raw: { width, height, channels: 4 } }).png().toBuffer();
  await writeFile(join(root, source), zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': await pixelPng([0, 0, 0, 0], 20, 12) }));
  const pixels: Record<string, { bounds: [number, number, number, number]; rgba: number[] }> = {
    upper: { bounds: [16, 0, 4, 12], rgba: [40, 100, 50, 128] },
    correction: { bounds: [0, 0, 20, 12], rgba: [40, 72, 24, 128] },
    'other-correction': { bounds: [0, 0, 20, 12], rgba: [0, 0, 0, 0] },
    left: { bounds: [0, 0, 4, 12], rgba: [80, 100, 120, 255] },
    right: { bounds: [8, 0, 4, 12], rgba: [80, 100, 120, 128] },
    unrelated: { bounds: [4, 0, 4, 12], rgba: [80, 100, 120, 255] },
  };
  const materials = new KraMaterials(async (_document, directory, rows) => Promise.all(rows.map(async row => {
    const { bounds, rgba } = pixels[row.uuid!];
    await writeFile(join(directory, row.texture), await pixelPng(rgba, bounds[2], bounds[3]));
    return { ...row, bounds };
  })));
  await materials.resolve(root, stage, { doc, textures: new Map() }, undefined, 'studio');
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const query = '/api/studio/nine-axis/materials?' + new URLSearchParams({ folder: root, path, scene: 'studio' });
  const response = await fetch(url + query);
  assert.equal(response.status, 200);
  const { paintStack } = await response.json() as { paintStack: any[] };
  const findLayer = (stack: any[], id: string): any => {
    for (const layer of stack) {
      if (layer.id === id) return layer;
      if (layer.children) { const hit = findLayer(layer.children, id); if (hit) return hit; }
    }
  };
  assert.equal(findLayer(paintStack, 'correction')?.inheritAlpha, true);
  assert.equal(findLayer(paintStack, 'other-correction')?.inheritAlpha, true);

  const page = await browser.newPage();
  await page.route(url + '/fixture-render', route => route.fulfill({ contentType: 'text/html', body:
    '<script type="importmap">{"imports":{"three":"/vendor/three.module.js"}}</script>' }));
  await page.goto(url + '/fixture-render');
  const images = await page.evaluate(async query => {
    const shared = '/studio/nine-axis-render.js';
    const { HeadNineAxisRenderer, createNineAxisBitmap } = await import(shared);
    const { doc, studioLayers, paintStack, textures } = await (await fetch(query)).json();
    const view = new HeadNineAxisRenderer(document.createElement('canvas'));
    view.renderer.setSize(20, 12, false);
    const blobs = await Promise.all(textures.map(async (url: string) => (await fetch(url)).blob()));
    const toggle = (stack: any[], hide: Set<string>): any[] => stack.map(layer => ({
      ...layer, visible: layer.visible && !hide.has(layer.id),
      ...(layer.children ? { children: toggle(layer.children, hide) } : {}),
    }));
    const frame = { x0: 0, y0: 0, width: 20, height: 12 };
    const out = [];
    for (const hide of [new Set(['correction']), new Set<string>(), new Set(['left'])]) {
      const images = await Promise.all(blobs.map(blob => createNineAxisBitmap(blob)));
      view.clear();
      view.install(doc, images.slice(0, 1), toggle(paintStack, hide));
      view.setStaticLayers(studioLayers.map((layer: any, i: number) => ({ ...layer, image: images[i + 1] })));
      const samples = [];
      for (let i = 0; i < 3; i++) {
        view.draw(frame, 0, 0, new Set(['right']), undefined, 0, { reuseXY: true });
        samples.push(view.renderer.domElement.toDataURL().split(',')[1]);
      }
      out.push(samples);
    }
    return out;
  }, query);
  for (const [first, ...repeated] of images) {
    for (const image of repeated) assert.equal(image, first);
  }
  const [base, corrected, hiddenBase] = await Promise.all(images.map(([image]) => sharp(Buffer.from(image, 'base64')).ensureAlpha().raw().toBuffer()));
  const at = (data: Buffer, x: number) => [...data.subarray((20 * 5 + x) * 4, (20 * 5 + x) * 4 + 4)];
  at(corrected, 2).forEach((value, k) => assert.ok(Math.abs(value - [90, 118, 126, 255][k]) <= 1));
  at(corrected, 10).forEach((value, k) => assert.ok(Math.abs(value - [90, 118, 126, 128][k]) <= 3));
  for (const x of [6, 14, 18]) assert.deepEqual(at(corrected, x), at(base, x));
  assert.deepEqual(at(hiddenBase, 2), [0, 0, 0, 0]);
  assert.deepEqual(at(hiddenBase, 10), at(corrected, 10));
});
