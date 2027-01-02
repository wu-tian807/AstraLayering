import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { test } from 'node:test';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

test('RigRenderer WebGL2 renders Cubism drawables with clip, inverted clip, opacity, tint, blendMode and drawOrder', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { url } = await startWorkbench(t, {});
  await page.route(url + '/rig-render-test', route => route.fulfill({
    contentType: 'text/html',
    body: '<script type="importmap">{"imports":{"three":"/vendor/three.module.js"}}</script>',
  }));
  await page.goto(url + '/rig-render-test');

  const result = await page.evaluate(async () => {
    const rendererMod = '/studio/rig-renderer.js', deformerMod = '/studio/deformer/index.js';
    const { RigRenderer } = await import(rendererMod);
    const { evaluateRig } = await import(deformerMod);
    const w = 32, h = 16;
    const canvas = document.createElement('canvas');
    const view = new RigRenderer(canvas);
    view.renderer.setSize(w, h, false);

    const makeBitmap = async (color: string, x = 0, width = w) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(x, 0, width, h);
      return createImageBitmap(c, { premultiplyAlpha: 'premultiply' });
    };

    view.setTextures([w, h], new Map([
      ['mask', await makeBitmap('rgba(255,255,255,1)', 0, 16)],
      ['clipped', await makeBitmap('rgba(255,0,0,1)', 0, w)],
      ['inverted', await makeBitmap('rgba(0,0,255,1)', 0, w)],
    ]));

    const layers = [
      { uuid: 'mask', name: 'mask', nodeType: 'paintlayer', parentUuid: null, order: 0, visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, w, h] },
      { uuid: 'clipped', name: 'clipped', nodeType: 'paintlayer', parentUuid: null, order: 1, visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, w, h] },
      { uuid: 'inverted', name: 'inverted', nodeType: 'paintlayer', parentUuid: null, order: 2, visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, w, h] },
    ];
    const snapshot = {
      canvas: [w, h],
      layers,
      deformers: {
        version: 3,
        kind: 'deformer-tree',
        deformers: [],
        layerOverrides: {
          clipped: { clip: { by: ['mask'], invert: false } },
          inverted: { clip: { by: ['mask'], invert: true } },
        },
      },
      parameters: {
        version: 1,
        kind: 'parameters',
        parameters: [{ id: 'ParamHide', min: 0, max: 1, default: 0 }],
        bindings: [{
          id: 'hideClipped',
          source: 'vis',
          mode: 'primary',
          axes: [{ parameterId: 'ParamHide', keys: [0, 1], interpolation: 'step', outOfRange: 'clamp' }],
          keyforms: { '0': 'rest', '1': 'off' },
        }],
      },
      forms: new Map([['vis', {
        version: 1,
        kind: 'form-group',
        id: 'vis',
        poses: { off: { clipped: { visible: false } } },
      }]]),
    };

    const read = (paramHide: number) => {
      const frame = evaluateRig(snapshot as any, { ParamHide: paramHide });
      view.renderFrame(frame, { x0: 0, y0: 0, width: w, height: h });
      const gl = view.renderer.getContext();
      const left = new Uint8Array(4), right = new Uint8Array(4);
      gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, left);
      gl.readPixels(24, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, right);
      return { left: [...left], right: [...right] };
    };

    // At 0.5, step interpolation holds key 0 ('rest'): left is red (clipped to mask), right is blue (inverted clip).
    const stepHold = read(0.5);
    // At 1.0, step interpolation snaps to 'off': clipped red hides, revealing white mask on left, blue stays on right.
    const stepOff = read(1.0);

    // Semi-transparent 50% red layer must not double-premultiply (RGB should be ~128, not ~64).
    view.setTextures([w, h], new Map([['semi', await makeBitmap('rgba(255,0,0,0.5)', 0, w)]]));
    const semiSnap = {
      canvas: [w, h],
      layers: [{ uuid: 'semi', name: 'semi', nodeType: 'paintlayer', parentUuid: null, order: 0, visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, w, h] }],
      deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
      parameters: { version: 1, kind: 'parameters', parameters: [], bindings: [] },
      forms: new Map(),
    };
    view.renderFrame(evaluateRig(semiSnap as any, {}), { x0: 0, y0: 0, width: w, height: h });
    const semiPixel = new Uint8Array(4);
    view.renderer.getContext().readPixels(8, 8, 1, 1, view.renderer.getContext().RGBA, view.renderer.getContext().UNSIGNED_BYTE, semiPixel);

    // Both children overlap. Apply 1/2 opacity to the finished group once,
    // then apply its transparency mask. An inherited foreground on empty
    // destination cannot introduce alpha.
    const layersGroup = [
      {...layers[0], uuid:'base', parentUuid:'g', order:0},
      {...layers[0], uuid:'coat', parentUuid:'g', order:1},
      {...layers[0], uuid:'mask', nodeType:'transparencymask', parentUuid:'g', order:2},
      {...layers[0], uuid:'g', nodeType:'grouplayer', opacity:.5, order:3},
      {...layers[0], uuid:'ink', alphaInherit:true, order:4},
    ];
    view.setTextures([w,h],new Map([
      ['base',await makeBitmap('blue')],['coat',await makeBitmap('red')],
      ['mask',await makeBitmap('white',0,16)],['ink',await makeBitmap('rgba(0,255,0,.5)')],
    ]));
    const groupFrame=evaluateRig({...semiSnap,layers:layersGroup}, {});
    view.renderFrame(groupFrame,{x0:0,y0:0,width:w,height:h},layersGroup,{});
    const readPixel=(x:number)=>{
      const gl=view.renderer.getContext(),rgba=new Uint8Array(4);
      gl.readPixels(x,8,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      return [...rgba];
    };
    const groupPixels=[readPixel(8),readPixel(24)];

    // The atlas and an independent tile start in the same 16px sampling
    // block. A slanted edge reveals half-texel errors after minification.
    const sample = async (packed: boolean) => {
      const draw = new OffscreenCanvas(packed ? 128 : w, packed ? 128 : h);
      const ctx = draw.getContext('2d')!;
      if (packed) ctx.translate(43, 41);
      ctx.fillStyle = '#f48';
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(w, 3); ctx.lineTo(9, h); ctx.fill();
      const layout = packed ? {} : { semi: { x: 11, y: 9, width: 64, height: 48 } };
      view.setTextures([w, h], new Map([['semi', draw.transferToImageBitmap()]]), [], layout);
      const frame = evaluateRig(semiSnap, {});
      const mesh = frame.drawables[0];
      if (packed) mesh.uvs = Float32Array.from(mesh.uvs, (v: number, i: number) =>
        (i % 2 ? 41 + v * h : 43 + v * w) / 128);
      view.renderer.setSize(w / 2, h / 2, false);
      view.renderFrame(frame, { x0: 0, y0: 0, width: w, height: h });
      const gl = view.renderer.getContext(), pixels = new Uint8Array(w * h);
      gl.readPixels(0, 0, w / 2, h / 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    const atlas = await sample(true), tile = await sample(false);
    const alpha = atlas.filter((_, i) => i % 4 === 3);
    const maxError = Math.max(...atlas.map((v, i) => Math.abs(v - tile[i])));
    view.dispose();
    return { stepHold, stepOff, groupPixels, semiPixel: [...semiPixel], maxError, coverage: Math.max(...alpha) };
  });

  assert.ok(result.coverage > 200);
  assert.ok(result.maxError <= 2, 'preview and atlas differ by ' + result.maxError);
  assert.deepEqual(result.groupPixels[1], [0,0,0,0]);
  for (const [i, expected] of [64,64,0,128].entries()) assert.ok(Math.abs(result.groupPixels[0][i]-expected)<=2);
  assert.deepEqual(result.stepHold.left, [255, 0, 0, 255]);
  assert.deepEqual(result.stepHold.right, [0, 0, 255, 255]);
  assert.deepEqual(result.stepOff.left, [255, 255, 255, 255]);
  assert.deepEqual(result.stepOff.right, [0, 0, 255, 255]);
  assert.ok(Math.abs(result.semiPixel[0] - 128) <= 2 && Math.abs(result.semiPixel[3] - 128) <= 2,
    `expected ~[128,0,0,128] without double premultiplication, got ${JSON.stringify(result.semiPixel)}`);
});

test('Krita surface extraction uses the requested shadow visibility inside an isolated group and restores the session',
  { skip: !process.env.ASTRA_STUDIO_TEST_KRITA }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'studio-native-surfaces-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const settingsPath = join(directory, 'settings.json');
    await writeFile(settingsPath, JSON.stringify({ directory, krita: process.env.ASTRA_STUDIO_TEST_KRITA }));
    const { url } = await startWorkbench(t, { defaultDir: directory, settingsPath });
    const file = new URL('../../.agents/skills/live2d-maker/nine-axis/tests/fixtures/paint-stack.kra', import.meta.url);
    const open = await fetch(url + '/api/studio/layers/open?format=kra', { method: 'POST', body: await readFile(file) });
    const document = await open.json();
    assert.equal(open.status, 201, document.error);
    const { session, revision } = document;
    const post = (method: string, extra: object = {}) => fetch(url + '/api/studio/layers/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session, revision, ...extra }),
    });
    const raw = async (response: Response) => {
      assert.ok(response.ok, response.statusText);
      return sharp(Buffer.from(await response.arrayBuffer())).ensureAlpha().raw().toBuffer();
    };
    try {
      const hidden = [document.layers.find((l: { name: string }) => l.name === 'hair/bangs').id];
      const before = await raw(await post('preview', { hidden: [] }));
      const reference = await raw(await post('preview', { hidden }));
      assert.notDeepEqual(before, reference);
      const packet = await (await post('surfaces', { hidden })).json();
      assert.ok(packet.variant, packet.error);
      const asset = (file: string, variant: string) => fetch(url + '/studio-surface-asset?' +
        new URLSearchParams({ session, revision, file, variant }));
      assert.deepEqual(await raw(await asset(packet.color, packet.variant)), reference);
      const island = packet.layers.find((l: { sourceLayerUuids: string[] }) => l.sourceLayerUuids.includes(hidden[0]));
      assert.ok(island?.composited);
      // The same isolated group also contains the visible base and calibration layers.
      // Ask Krita for this group alone with and without bangs, at the surface's own bounds.
      const otherGroup = document.layers.find((l: { name: string }) => l.name === 'Soft group').id;
      const { x: left, y: top, width, height } = island.bounds;
      const groupPixels = async (hidden: string[]) => {
        const response = await post('preview', { hidden: [...hidden, otherGroup] });
        assert.ok(response.ok, response.statusText);
        return sharp(Buffer.from(await response.arrayBuffer())).extract({ left, top, width, height })
          .ensureAlpha().raw().toBuffer();
      };
      const hiddenIsland = await raw(await asset(island.masked, packet.variant));
      assert.deepEqual(hiddenIsland, await groupPixels(hidden));
      assert.notDeepEqual(hiddenIsland, await groupPixels([]));
      assert.deepEqual(await raw(await post('preview', { hidden: [] })), before);
    } finally {
      await post('close');
    }
  });
