import '../../shared/tests/ignore-local-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import sharp from 'sharp';
import { nativeMaterialExport } from '../../shared/krita/material-export.ts';
import { createKritaRigExporter, loadRigMaterials, RIG_CACHE_VERSION } from '../../shared/deformer/materials.ts';
import { SectionKrita } from '../../shared/krita/section-krita.ts';
import { BridgeError } from '../../shared/krita/bridge/client.mjs';

const faceUuid = '11111111-1111-1111-1111-111111111111';

test('material cache follows saved KRA content and native UUIDs across names, stale PNGs and a cache rebuild', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rig-materials-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layerDir = join(root, 'layers'), file = join(root, 'character.kra');
  const sidecar = join(layerDir, faceUuid + '.png');
  await mkdir(layerDir);
  await sharp({ create: { width: 10, height: 10, channels: 4, background: '#ffddff' } }).png().toFile(sidecar);
  await utimes(sidecar, 1, 1);
  const save = (name: string) => writeFile(file, zipSync({ 'maindoc.xml': strToU8(
    `<DOC><IMAGE width="16" height="16"><layers><layer uuid="{${faceUuid}}" name="${name}" nodetype="paintlayer"/></layers></IMAGE></DOC>`) }));
  let exports = 0;
  const load = () => loadRigMaterials(root, '.', { exporter: async (_, directory, layers) => {
    exports++;
    assert.equal(layers[0].uuid, faceUuid);
    const png = join(directory, 'pixels.png');
    await sharp({ create: { width: 6, height: 7, channels: 4, background: '#8899ff' } }).png().toFile(png);
    return [{ uuid: faceUuid, file: png, bbox: [4, 3, 10, 10] }];
  } });
  await save('unrelated');
  const first = await load(), again = await load();
  assert.deepEqual(first.layers[0].bbox, [4, 3, 10, 10]);
  assert.deepEqual(again.layers, first.layers);
  assert.equal(exports, 1);
  await save('任意名称');
  const changed = await load();
  assert.notEqual(changed.kraHash, first.kraHash);
  assert.equal(changed.layers[0].name, '任意名称');
  assert.equal(exports, 2);
  const cache = join(root, '.cache', 'rig-preview', `v${RIG_CACHE_VERSION}-${changed.kraHash}`);
  await rm(cache, { recursive: true });
  const rebuilt = await load();
  assert.equal(exports, 3);
  assert.deepEqual(rebuilt.layers, changed.layers);
});

// A fresh resource database on the Windows hosted runner can outlast the
// normal bridge deadline. Leave time for the actual export after startup.
const hostedWindows = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
test('native Krita exports texture data for KRA leaves and masks', { timeout: hostedWindows ? 300_000 : 240_000 }, async t => {
  const executable = process.env.ASTRA_TEST_KRITA;
  if (!executable) { t.skip('set ASTRA_TEST_KRITA to run the native exporter'); return; }
  const root = await mkdtemp(join(tmpdir(), 'nine-native-composition-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const file = join(root, 'character.kra'), bytes = await readFile(new URL('./fixtures/paint-stack.kra', import.meta.url));
  await writeFile(file, bytes);
  // Real Krita tests run in separate workers; serialize them on a dedicated test slot
  // so two cold Krita startups do not starve each other on 4-vCPU Windows CI runners.
  const krita = new SectionKrita({
    section: join(root, 'native'),
    krita: executable,
    readyTimeoutMs: hostedWindows ? 240_000 : undefined,
    env: { ...process.env, krita_max_instances: '1' },
    slotsDirectory: join(tmpdir(), 'astra-test-krita-slots'),
  });
  await krita.reserve();
  try {
    const exporter = createKritaRigExporter(root, () => executable, () => {}, krita);
    const preview = await loadRigMaterials(root, '.', { exporter });
    assert.deepEqual(preview.canvas, [32, 16]);
    const rows = preview.layers.filter(l => l.nodeType === 'paintlayer' || l.nodeType === 'transparencymask')
      .map(({ uuid, nodeType }) => ({ id: uuid, uuid, texture: uuid + '.png', groupMask: nodeType === 'transparencymask' }));
    const delivery = await nativeMaterialExport(async () => krita)(file, root, rows);
    assert.equal(delivery.length, preview.textures.size);
    assert.ok(delivery.some(row => row.groupMask));
    assert.ok(delivery.some(row => !row.groupMask));
    for (const { uuid, texture, bounds: [x, y, w, h], groupMask } of delivery) {
      if (groupMask) assert.deepEqual([x, y, w, h], [0, 0, 32, 16]);
      assert.deepEqual(preview.layers.find(l => l.uuid === uuid)?.bbox, [x, y, x + w, y + h]);
      const pixels = (path: string) => sharp(path).ensureAlpha().raw().toBuffer();
      const actual = await pixels(join(root, texture));
      assert.equal(actual.length, w * h * 4);
      assert.deepEqual(actual, await pixels(preview.textures.get(uuid)!));
    }
    assert.deepEqual(await readFile(file), bytes);
  } finally { await krita.release(); }
});

test('nativeMaterialExport restarts Krita once on BridgeError and respects aborts and non-bridge errors', async t => {
  const root = await mkdtemp(join(tmpdir(), 'nine-native-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const row = { id: 'face/face_base', uuid: faceUuid, bounds: [0, 0, 12, 12], texture: '0.png' };

  // 1. Recover once from a BridgeError (e.g., hung/exited Krita) by restarting Krita.
  let restarts = 0, prepares = 0, submits = 0;
  const fakeKrita = {
    bridge: '/fake/bridge-1',
    async restart(this: { bridge: string }) { restarts++; this.bridge = `/fake/bridge-${restarts + 1}`; },
  } as unknown as SectionKrita;
  const recovered = await nativeMaterialExport(async () => fakeKrita, {
    prepare: async () => { prepares++; return { id: 'p', ok: true }; },
    submit: async bridge => {
      submits++;
      if (submits === 1) throw new BridgeError('任务超时，Krita 卡死');
      assert.equal(bridge, '/fake/bridge-2');
      return { id: 'e2', ok: true, result: [row] };
    },
  })('/fake/doc.kra', root, [row]);
  assert.deepEqual(recovered, [row]);
  assert.deepEqual({ restarts, prepares, submits }, { restarts: 1, prepares: 2, submits: 2 });

  // 2. Fail cleanly after the single retry if the restarted Krita still throws BridgeError.
  let secondRestarts = 0, secondSubmits = 0;
  const stubborn = {
    bridge: '/fake/bridge',
    async restart() { secondRestarts++; },
  } as unknown as SectionKrita;
  await assert.rejects(nativeMaterialExport(async () => stubborn, {
    prepare: async () => ({ id: 'p', ok: true }),
    submit: async () => { secondSubmits++; throw new BridgeError('仍无响应'); },
  })('/fake/doc.kra', root, [row]), BridgeError);
  assert.deepEqual({ secondRestarts, secondSubmits }, { secondRestarts: 1, secondSubmits: 2 });

  // 3. Do not restart Krita on aborted signal or script-level errors.
  let abortRestarts = 0;
  const controller = new AbortController();
  const abortedKrita = {
    bridge: '/fake/bridge',
    async restart() { abortRestarts++; },
  } as unknown as SectionKrita;
  await assert.rejects(nativeMaterialExport(async () => abortedKrita, {
    prepare: async () => ({ id: 'p', ok: true }),
    submit: async () => { controller.abort(new Error('user stop')); throw new BridgeError('aborted'); },
  })('/fake/doc.kra', root, [row], controller.signal), BridgeError);
  assert.equal(abortRestarts, 0);

  let scriptRestarts = 0;
  const scriptKrita = {
    bridge: '/fake/bridge',
    async restart() { scriptRestarts++; },
  } as unknown as SectionKrita;
  await assert.rejects(nativeMaterialExport(async () => scriptKrita, {
    prepare: async () => ({ id: 'p', ok: true }),
    submit: async () => ({ id: 'e', ok: false, error: 'Missing KRA layer' }),
  })('/fake/doc.kra', root, [row]), /Missing KRA layer/);
  assert.equal(scriptRestarts, 0);

  // 4. Recovery restart passes `{ ifBridge }` so concurrent callers share a single replacement bridge.
  const restartIfBridges: Array<string | null | undefined> = [];
  let sharedRestarts = 0;
  const sharedKrita = {
    bridge: '/fake/shared-1',
    async restart(this: { bridge: string }, _signal?: AbortSignal, options?: { ifBridge?: string | null }) {
      restartIfBridges.push(options?.ifBridge);
      if (options && 'ifBridge' in options && this.bridge && this.bridge !== options.ifBridge) return;
      sharedRestarts++;
      this.bridge = `/fake/shared-${sharedRestarts + 1}`;
    },
  } as unknown as SectionKrita;
  const dirA = join(root, 'a'), dirB = join(root, 'b');
  await Promise.all([mkdir(dirA, { recursive: true }), mkdir(dirB, { recursive: true })]);
  let failOnce = 0, releaseSubmit!: () => void;
  const bothSubmitted = new Promise<void>(resolve => { releaseSubmit = resolve; });
  const sharedExporter = nativeMaterialExport(async () => sharedKrita, {
    prepare: async () => ({ id: 'p', ok: true }),
    submit: async bridge => {
      if (bridge === '/fake/shared-1') {
        failOnce++;
        if (failOnce === 2) releaseSubmit();
        await bothSubmitted;
        throw new BridgeError('shared Krita hung');
      }
      assert.equal(bridge, '/fake/shared-2');
      return { id: 'ok', ok: true, result: [row] };
    },
  });
  const [resA, resB] = await Promise.all([
    sharedExporter('/fake/doc.kra', dirA, [row]),
    sharedExporter('/fake/doc.kra', dirB, [row]),
  ]);
  assert.deepEqual(resA, [row]);
  assert.deepEqual(resB, [row]);
  assert.equal(failOnce, 2);
  assert.equal(sharedRestarts, 1);
  assert.deepEqual(restartIfBridges, ['/fake/shared-1', '/fake/shared-1']);

  // 5. Cold-start prepare that starts a hung bridge passes that newly started bridge as ifBridge.
  const coldIfBridges: Array<string | null | undefined> = [];
  let coldRestarts = 0;
  const coldKrita = {
    bridge: undefined as string | undefined,
    async restart(this: { bridge: string }, _signal?: AbortSignal, options?: { ifBridge?: string | null }) {
      coldIfBridges.push(options?.ifBridge);
      if (options && 'ifBridge' in options && this.bridge && this.bridge !== options.ifBridge) return;
      coldRestarts++;
      this.bridge = '/fake/cold-2';
    },
  } as unknown as SectionKrita;
  const coldResult = await nativeMaterialExport(async () => coldKrita, {
    prepare: async inst => {
      if (!inst.bridge) {
        (inst as unknown as { bridge: string }).bridge = '/fake/cold-1';
        throw new BridgeError('startup probe hung');
      }
      return { id: 'p', ok: true };
    },
    submit: async bridge => {
      assert.equal(bridge, '/fake/cold-2');
      return { id: 'ok', ok: true, result: [row] };
    },
  })('/fake/doc.kra', root, [row]);
  assert.deepEqual(coldResult, [row]);
  assert.equal(coldRestarts, 1);
  assert.deepEqual(coldIfBridges, ['/fake/cold-1']);
});
