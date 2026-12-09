import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { test } from 'node:test';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

for (const backend of ['head', 'body']) {
  test(`${backend} WebGL composites native masks, slices, blend fallbacks and multi-caster shadows`, async t => {
    const page = await openPage(t);
    if (!page) return;
    const { url } = await startWorkbench(t, {});
    await page.route(url + '/paint-test', route => route.fulfill({ contentType: 'text/html', body:
      '<script type="importmap">{"imports":{"three":"/vendor/three.module.js"}}</script>' }));
    await page.goto(url + '/paint-test');
    const result = await page.evaluate(async backend => {
      const headModule = '/studio/nine-axis-render.js', bodyModule = '/studio/body-nine-axis-render.js';
      const { HeadNineAxisRenderer } = await import(headModule);
      const { BodyNineAxisRenderer } = await import(bodyModule);
      const view = new (backend === 'body' ? BodyNineAxisRenderer : HeadNineAxisRenderer)(document.createElement('canvas'));
      const w = 32, h = 16;
      view.renderer.setSize(w, h, false);
      const part = (id: string, uuid = id) => ({ id, uuid, bbox: [0, 0, w, h], textureBounds: [0, 0, w, h],
        cols: 1, rows: 1, keyforms: { 0: [[0, 0], [w, 0], [0, h], [w, h]] } });
      const paint = (id: string, parts = [id]) => ({ id, name: id, parts, visible: true, opacity: 1, blend: 'normal' });
      const tex = async (color: string, x = 0, width = w) => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = color; ctx.fillRect(x, 0, width, h);
        return createImageBitmap(c, { premultiplyAlpha: 'premultiply' });
      };
      const parts = [part('a', 'native'), part('b', 'native'), part('caster1'), part('caster2')];
      const doc = { parts, deformers: [], canvas: [w, h], parameters: [], levels: [] };
      const group = { id: 'group', name: 'Group', visible: true, opacity: 1, blend: 'normal',
        children: [{ ...paint('native', ['a', 'b']), blend: 'overlay', name: 'Ribbons' }],
        masks: ['__studio__/left', '__studio__/right'] };
      const stack = [group, paint('caster1'), paint('caster2'), paint('projection', ['__studio__/projection'])];
      const images = await Promise.all([tex('rgba(255,0,0,.5)'), tex('rgba(0,255,0,.5)'), tex('transparent'), tex('transparent')]);
      view.install(doc, images, stack);
      view.setStaticLayers([
        { uuid: 'left', groupMask: true, bounds: [0, 0, w, h], image: await tex('white', 0, 16) },
        { uuid: 'right', groupMask: true, bounds: [0, 0, w, h], image: await tex('white', 16, 16) },
        { uuid: 'projection', bounds: [0, 0, w, h], image: await tex('blue'),
          projection: { casters: ['caster1', 'caster2'], receivers: ['native'] } },
      ]);
      const frame = { x0: 0, y0: 0, width: w, height: h };
      const draw = (ids = ['a', 'b']) => {
        view.draw(frame, 0, 0, ...(backend === 'body' ? [0, new Set(ids)] : [new Set(ids)]));
        const gl = view.renderer.getContext(), left = new Uint8Array(4), right = new Uint8Array(4);
        gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, left);
        gl.readPixels(24, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, right);
        return [[...left], [...right]];
      };
      const initialWarnings = [...view.blendWarnings], bothMasks = draw();
      view.setLayerStyles(new Map([['right', { visible: false }]]));
      const oneMask = draw();
      view.setLayerStyles(new Map([['group', { visible: false }]]));
      const hiddenGroup = draw();
      view.setLayerStyles(new Map<string, object>([['group', { passThrough: true }], ['native', { blend: 'screen' }]]));
      const passThrough = draw(), updatedWarnings = [...view.blendWarnings];
      const oneCaster = draw(['a', 'b', 'caster2']), noCasters = draw();
      // A single slice takes the direct fast path when the group is removed or flattened.
      view.clear();
      view.install({ ...doc, parts: [parts[0]] }, [images[0]], [{ ...group, children: [paint('native', ['a'])] }]);
      view.setStaticLayers([{ uuid: 'left', groupMask: true, bounds: [0, 0, w, h], image: await tex('white') }]);
      view.setLayerStyles(new Map([['group', { visible: false }]]));
      const directHidden = draw(['a']);
      view.setLayerStyles(new Map([['group', { passThrough: true }]]));
      const directPass = draw(['a']);
      return { initialWarnings, updatedWarnings, bothMasks, oneMask, hiddenGroup, passThrough,
        oneCaster, noCasters, directHidden, directPass };
    }, backend);
    const clear = [0, 0, 0, 0], green = [0, 128, 0, 128], red = [128, 0, 0, 128];
    assert.deepEqual(result.initialWarnings, ['Ribbons（overlay）']);
    assert.deepEqual(result.updatedWarnings, ['Ribbons（screen）']);
    assert.deepEqual(result.bothMasks, [clear, clear]);
    assert.deepEqual(result.oneMask, [green, clear]);
    assert.deepEqual(result.hiddenGroup, [clear, clear]);
    assert.deepEqual(result.passThrough, [green, green]);
    assert.deepEqual(result.noCasters, [green, green]);
    assert.ok(result.oneCaster[0][2] > 0 && result.oneCaster[0][3] === 128);
    assert.deepEqual(result.directHidden, [clear, clear]);
    assert.deepEqual(result.directPass, [red, red]);
  });
}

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
      const hiddenIsland = await raw(await asset(island.masked, packet.variant));
      const restored = await (await post('surfaces')).json();
      const visibleIsland = restored.layers.find((l: { id: string }) => l.id === island.id);
      assert.notDeepEqual(await raw(await asset(visibleIsland.masked, restored.variant)), hiddenIsland);
      assert.deepEqual(await raw(await asset(island.masked, packet.variant)), hiddenIsland);
      assert.deepEqual(await raw(await post('preview', { hidden: [] })), before);
    } finally {
      await post('close');
    }
  });
