import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';
import { RigMaterials, parseKraCatalog, discoverRigSteps } from '../rig-materials.ts';
import { applyBaseLayersToSnapshot } from '../studio/layer-model.js';
import { evaluateRig } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';
import { saveStepSnapshot } from '../../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import type { FormGroupDocument, StepSnapshot } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

async function createCubismFixture(t: any, options: { withPhysics?: boolean; withVTube?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-rig-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs');
  const project = join(dir, 'demo');
  const stepDir = 'nine-axis/step01_rig';
  await mkdir(join(project, stepDir, 'layers'), { recursive: true });
  await writeFile(join(project, 'run.json'), JSON.stringify({ version: 1, status: 'ready', sections: {} }));

  const merged = await pngBytes('#f0c8a0', 64, 64);
  const facePng = await pngBytes('#e8a088', 64, 64);
  const blushPng = await pngBytes('#ff5080', 64, 64);
  const badgePng = await pngBytes('#4080ff', 24, 20);

  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer name="Group" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" uuid="{grp-1}">
      <layers>
        <layer name="Badge" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="12" y="16" uuid="{badge-1}"/>
        <layer name="Blush" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" alphainherit="1" uuid="{blush-1}"/>
        <layer name="Face" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" uuid="{face-1}"/>
      </layers>
    </layer>
  </layers></IMAGE></DOC>`;
  const kraBytes = zipSync({
    'maindoc.xml': strToU8(xml),
    'mergedimage.png': merged,
  });
  await writeFile(join(project, stepDir, 'character.kra'), kraBytes);
  await writeFile(join(project, stepDir, 'layers', 'face-1.png'), facePng);
  await writeFile(join(project, stepDir, 'layers', 'blush-1.png'), blushPng);
  await writeFile(join(project, stepDir, 'layers', 'badge-1.png'), badgePng);

  const { canvas, layers } = parseKraCatalog(kraBytes);
  const snapshot: StepSnapshot = {
    canvas,
    layers,
    deformers: {
      version: 3,
      kind: 'deformer-tree',
      deformers: [
        { id: 'headWarp', kind: 'warp', name: '头部变形', parent: null, bbox: [0, 0, 64, 64] },
      ],
      parents: { 'face-1': 'headWarp', 'blush-1': 'headWarp' },
    },
    parameters: {
      version: 1,
      kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0 },
        { id: 'ParamAngleY', name: '角度 Y', min: -30, max: 30, default: 0 },
        { id: 'ParamBlush', name: '脸红渐变', min: 0, max: 1, default: 0 },
        { id: 'ParamBadge', name: '徽章突变', min: 0, max: 1, default: 0 },
        ...(options.withPhysics ? [{ id: 'ParamHairSway', name: '发丝物理', min: -1, max: 1, default: 0 }] : []),
      ],
      bindings: [
        {
          id: 'headTurn',
          source: 'head',
          mode: 'primary',
          axes: [{ parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' }],
          keyforms: { '0': 'left', '1': 'rest', '2': 'right' },
        },
        {
          id: 'blushFade',
          source: 'expr',
          mode: 'primary',
          axes: [{ parameterId: 'ParamBlush', keys: [0, 1], interpolation: 'linear', outOfRange: 'clamp' }],
          keyforms: { '0': 'blushOff', '1': 'blushOn' },
        },
        {
          id: 'badgeToggle',
          source: 'expr',
          mode: 'primary',
          axes: [{ parameterId: 'ParamBadge', keys: [0, 1], interpolation: 'step', outOfRange: 'disable' }],
          keyforms: { '0': 'rest', '1': 'badgeHide' },
        },
      ],
    },
    forms: new Map<string, FormGroupDocument>([
      ['head', {
        version: 1,
        kind: 'form-group',
        id: 'head',
        poses: {
          left: { headWarp: { cols: 1, rows: 1, points: [[-6, 0], [58, 0], [-6, 64], [58, 64]] } },
          right: { headWarp: { cols: 1, rows: 1, points: [[6, 0], [70, 0], [6, 64], [70, 64]] } },
        },
      }],
      ['expr', {
        version: 1,
        kind: 'form-group',
        id: 'expr',
        poses: {
          blushOff: { 'blush-1': { opacity: 0 } },
          blushOn: { 'blush-1': { opacity: 1 } },
          badgeHide: { 'badge-1': { visible: false } },
        },
      }],
    ]),
    ...(options.withPhysics ? {
      physics: {
        version: 2 as const,
        kind: 'physics3' as const,
        fps: 60,
        groups: [{
          id: 'hair',
          name: '头发摆动',
          normalization: {
            position: { minimum: -10, maximum: 10, default: 0 },
            angle: { minimum: -30, maximum: 30, default: 0 },
          },
          inputs: [{ param: 'ParamAngleX', type: 'angle' as const, weight: 100 }],
          vertices: [
            { position: [0, 0] as [number, number], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
            { position: [0, 10] as [number, number], mobility: 0.9, delay: 0.8, acceleration: 1.5, radius: 10 },
          ],
          outputs: [{ param: 'ParamHairSway', vertexIndex: 1, type: 'angle' as const, scale: 1, weight: 100 }],
        }],
      },
    } : {}),
    ...(options.withVTube ? {
      vtube: {
        Version: '1.0',
        Name: 'DemoMapping',
        ParameterSettings: [
          {
            Name: 'Head X',
            Input: 'FaceAngleX',
            OutputLive2D: 'ParamAngleX',
            InputRangeLower: -30,
            InputRangeUpper: 30,
            OutputRangeLower: -30,
            OutputRangeUpper: 30,
            ClampInput: true,
            ClampOutput: true,
            Smoothing: 0,
          },
        ],
      },
    } : {}),
  };

  await saveStepSnapshot(project, stepDir, snapshot, { writableForms: ['head', 'expr'] });
  return { root, dir, project, stepDir, snapshot };
}

test('RigMaterials discovers Cubism v3 5-file snapshots, parses native alphaInherit, and serves layer textures', async t => {
  const f = await createCubismFixture(t, { withPhysics: true, withVTube: true });
  const steps = await discoverRigSteps(f.project);
  assert.deepEqual(steps, [f.stepDir]);

  const materials = new RigMaterials(() => undefined);
  t.after(() => materials.dispose());
  const built = await materials.get(f.project, f.stepDir);
  assert.equal(built.stepDir, f.stepDir);
  assert.equal(built.document, `${f.stepDir}/character.kra`);
  assert.deepEqual(built.canvas, [64, 64]);
  const blush = built.snapshot.layers.find(l => l.uuid === 'blush-1')!;
  assert.equal(blush.alphaInherit, true);
  assert.deepEqual(blush.alphaInheritedFrom, ['face-1']);
  assert.ok(built.textures.has('face-1'));
  assert.ok(built.textures.has('blush-1'));
  assert.ok(built.textures.has('badge-1'));
  const badge = built.snapshot.layers.find(l => l.uuid === 'badge-1')!;
  assert.deepEqual(badge.bbox, [12, 16, 36, 36], 'offset layer bbox must be [x, y, x+w, y+h]');
  assert.equal(built.snapshot.physics?.kind, 'physics3');
  assert.equal(built.snapshot.vtube?.Name, 'DemoMapping');
});

test('applyBaseLayersToSnapshot projects base KRA eye/opacity edits into evaluateRig while preserving parameter step/linear control', async t => {
  const f = await createCubismFixture(t);
  const panelLayers = [
    { id: 'grp-1', uuid: 'grp-1', parentId: null, depth: 0, name: 'Group', visible: true, opacity: 255, blend: 'normal', inheritAlpha: false, passThrough: false },
    { id: 'face-1', uuid: 'face-1', parentId: 'grp-1', depth: 1, name: 'Face', visible: false, opacity: 128, blend: 'multiply', inheritAlpha: false, passThrough: null },
    { id: 'blush-1', uuid: 'blush-1', parentId: 'grp-1', depth: 1, name: 'Blush', visible: true, opacity: 255, blend: 'normal', inheritAlpha: true, passThrough: null },
    { id: 'badge-1', uuid: 'badge-1', parentId: 'grp-1', depth: 1, name: 'Badge', visible: true, opacity: 255, blend: 'normal', inheritAlpha: false, passThrough: null },
  ];

  const mergedLayers = applyBaseLayersToSnapshot(f.snapshot.layers, panelLayers);
  const nextSnap = { ...f.snapshot, layers: mergedLayers };

  // Base eye off on Face hides Face in evaluateRig; step axis at 0.5 holds Badge visible; linear Blush at 0.5 fades to 0.5
  const mid = evaluateRig(nextSnap, { ParamBlush: 0.5, ParamBadge: 0.5 });
  const faceDraw = mid.drawables.find(d => d.id === 'face-1')!;
  const blushDraw = mid.drawables.find(d => d.id === 'blush-1')!;
  const badgeDraw = mid.drawables.find(d => d.id === 'badge-1')!;
  assert.equal(faceDraw.visible, false);
  assert.equal(faceDraw.blendMode, 'multiply');
  assert.ok(Math.abs(blushDraw.opacity - 0.5) < 1e-6);
  assert.equal(badgeDraw.visible, true);

  // Step axis snaps to key 1 -> Badge hidden by parameter even though base eye is visible
  const snapped = evaluateRig(nextSnap, { ParamBlush: 1, ParamBadge: 1 });
  assert.equal(snapped.drawables.find(d => d.id === 'badge-1')!.visible, false);
  assert.ok(Math.abs(snapped.drawables.find(d => d.id === 'blush-1')!.opacity - 1) < 1e-6);
});

test('Web Studio loads unified Cubism v3 rig, shows step/linear chips, physics3, vtube follow, and parameter-driven layer badges', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await createCubismFixture(t, { withPhysics: true, withVTube: true });
  const { url } = await startWorkbench(t, {
    defaultDir: f.dir,
    settingsPath: join(f.root, 'settings.json'),
  });

  // Legacy Studio endpoints & static mounts must return 404
  for (const legacy of ['/studio/nine-axis-model.js', '/studio/body-nine-axis-model.js', '/studio/physics.js', '/studio/body-pose/index.js']) {
    assert.equal((await fetch(url + legacy)).status, 404, legacy);
  }
  assert.equal((await fetch(url + '/studio/deformer/index.js')).status, 200);

  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=rig`);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.rig?.loaded && d?.physics?.loaded && d?.vtube?.loaded;
  });

  // Verify dynamic parameter controls and step / out-of-range chips
  const badgeRowText = await page.locator('[data-param-id="ParamBadge"]').textContent();
  assert.match(badgeRowText ?? '', /突变/);
  assert.match(badgeRowText ?? '', /范围外隐藏/);

  // Toggle ParamBadge to key 1 -> step hides Badge while keeping base eye pressed=true
  await page.locator('[data-param-id="ParamBadge"] button[data-key="1"]').click();
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.rig.drawables.find((x: any) => x.id === 'badge-1')?.visible === false;
  });

  const badgeLayerRow = page.locator('[data-layer="{badge-1}"], [data-layer="badge-1"]').first();
  assert.match((await badgeLayerRow.getAttribute('class')) ?? '', /param-hidden/);
  assert.match((await badgeLayerRow.textContent()) ?? '', /参数隐/);
  assert.equal(await badgeLayerRow.locator('[data-eye]').getAttribute('aria-pressed'), 'true', 'base KRA eye state stays intact when hidden by parameter');

  // Toggle base eye on Face -> updates base state and hides Face in evaluateRig
  const faceRow = page.locator('[data-layer="{face-1}"], [data-layer="face-1"]').first();
  await faceRow.locator('[data-eye]').click();
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.rig.drawables.find((x: any) => x.id === 'face-1')?.visible === false;
  });
  assert.equal(await faceRow.locator('[data-eye]').getAttribute('aria-pressed'), 'false');

  const clock = await page.evaluate(async () => {
    const physicsPath = '/studio/physics-panel.js', rigPath = '/studio/rig-panel.js';
    const { PhysicsPanel } = await import(physicsPath);
    const { RigPanel } = await import(rigPath);
    let steps = 0;
    const panel = Object.assign(Object.create(PhysicsPanel.prototype), {
      active: true, requested: true, config: {groups:[{outputs:[{param:'hair'}]}]},
      rig: {effectiveParams:()=>({x:2})},
      runtime: {step:(params: any)=>{ steps++; return {...params,hair:.4}; }},
    });
    panel.tick(984);
    panel.tick(1000);
    const received: any[] = [];
    const rig = Object.assign(Object.create(RigPanel.prototype), {
      physics:panel, effectiveParams:()=>({x:3}), ensureEvaluator:()=>({baseLayers:[],evaluator:{
        evaluate:(params:any, opts:any)=>{received.push([params,opts.applyPhysics]);return {drawables:[]};},
      }}), renderer:{renderFrame(){}}, stage:{canvasFrame(){}}, snapshot:{deformers:{}},
      syncLayerPanelState(){}, renderOverlay(){},
    });
    rig.present();
    rig.present();
    const duplicateTime = panel.tick(1000);
    return {steps,received,duplicateTime};
  });
  assert.deepEqual(clock,{steps:1,received:[[{x:3,hair:.4},false],[{x:3,hair:.4},false]],duplicateTime:false});

  // Switch to physics tab and confirm Cubism physics3 group is active
  await page.locator('[data-workspace="physics"]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().workspace === 'physics');
  assert.match((await page.locator('#physics-status').textContent()) ?? '', /physics3/);
  assert.equal(await page.locator('#physics-group option').count(), 1);
});

test('KRA masks, pass-through and isolated opacity reach the paint stack in sibling order', async t => {
  const { paintStack } = await import('../studio/rig-paint.js');
  const { rigPaintLayers } = await import('../studio/layer-model.js');
  const xml = `<DOC><IMAGE width="8" height="8"><layers>
    <layer uuid="{pass}" nodetype="grouplayer" passthrough="1" opacity="128"><layers>
      <layer uuid="{ink}" nodetype="paintlayer" alphainherit="1"/>
    </layers></layer>
    <layer uuid="{group}" nodetype="grouplayer" opacity="120" compositeop="multiply"><masks>
      <mask uuid="{mask}" nodetype="transparencymask" visible="1"/>
    </masks><layers><layer uuid="{top}" nodetype="paintlayer"/>
      <layer uuid="{bottom}" nodetype="paintlayer"/></layers></layer>
  </layers></IMAGE></DOC>`;
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': await pngBytes('#000',8,8) });
  const layers = parseKraCatalog(kra).layers;
  const base = applyBaseLayersToSnapshot(layers, [{id:'top',depth:1,opacity:255} as any]);
  const frame = evaluateRig({layers:rigPaintLayers(base),canvas:[8,8],
    deformers:{version:3,kind:'deformer-tree',deformers:[]},
    parameters:{version:1,kind:'parameters',parameters:[],bindings:[]},forms:new Map()}, {});
  const plan = paintStack(base, new Map(frame.drawables.map(d => [d.id,d])), {});
  assert.equal(plan.length, 2);
  assert.deepEqual(plan[0].children!.map((n: any) => n.id), ['bottom','top']);
  assert.deepEqual(plan[0].masks!.map((m: any) => m.uuid), ['mask']);
  assert.equal(plan[0].anchor!.uuid,'bottom');
  assert.equal(plan[0].opacity,120/255);
  assert.equal(plan[0].children![0].opacity,1);
  assert.equal(plan[1].id,'ink');
  assert.equal(plan[1].inherit,true);
  assert.equal(plan[1].opacity,128/255);
  // A child crossing another group's native order is still composited inside its own framebuffer.
  const animated = new Map(frame.drawables.map(d => [d.id, { ...d, drawOrder: d.id === 'bottom' ? 9000 : d.drawOrder }]));
  const reordered = paintStack(base, animated, {});
  assert.deepEqual(reordered[0].children!.map(n => n.id), ['top', 'bottom']);
  assert.equal(reordered[1].id, 'ink');
  const nested = base.filter(l => l.uuid !== 'mask').map(l => l.uuid === 'group'
    ? { ...l, parentUuid: 'pass', nativeBlend: 'normal', blendMode: 'normal' as const, opacity: 1 }
    : l.uuid === 'pass' ? { ...l, opacity: 1 } : l);
  assert.deepEqual(paintStack(nested, animated, {}).map(n => n.id), ['top', 'bottom', 'ink']);
  const f = await createCubismFixture(t);
  await writeFile(join(f.project,f.stepDir,'character.kra'),kra);
  await writeFile(join(f.project,f.stepDir,'deformers.json'), JSON.stringify({version:3,kind:'deformer-tree',deformers:[]}));
  await writeFile(join(f.project,f.stepDir,'parameters.json'), JSON.stringify({version:1,kind:'parameters',parameters:[],bindings:[]}));
  const ids = ['mask','ink','top','bottom'];
  for(const id of ids) await writeFile(join(f.project,f.stepDir,'layers',id+'.png'), await pngBytes('#fff',8,8));
  const materials = new RigMaterials(()=>undefined);
  t.after(()=>materials.dispose());
  const built = await materials.get(f.project,f.stepDir);
  assert.deepEqual([...built.textures.keys()].sort(),ids.sort());
});
