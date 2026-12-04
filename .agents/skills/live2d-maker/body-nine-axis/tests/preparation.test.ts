import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { SectionKrita } from '../../shared/krita/section-krita.ts';
import { evaluateHeadMountPose, validateBodyNineAxis } from '../../shared/body-nine-axis-model.js';
import { nineAxisArtifacts } from '../../shared/nine-axis.ts';
import { bodyMaterialSelection, resolveBodyInput, selectBodyMaterials, type BodyInput } from '../materials.ts';
import { BodyKraMaterials } from '../kra-materials.ts';
import { prepareBodyNeutral } from '../preparation.ts';
import { runWorkflow } from '../run.ts';

const repoRoot = resolve(fileURLToPath(new URL('../../../../..', import.meta.url)));
const pythonExecutable = process.env.ASTRA_TEST_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');

test('resolveBodyInput skips an interrupted head-corners draft and uses completed head pitch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-head-input-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writeStage = async (path: string, marker: string, document: string) => {
    const folder = join(root, dirname(path));
    await mkdir(folder, { recursive: true });
    await writeFile(join(root, document), 'saved KRA');
    await writeFile(join(root, path), JSON.stringify({ source: { document } }));
    await writeFile(join(folder, marker), '');
  };
  await writeStage(nineAxisArtifacts.headPitchDeformers, '.completed', 'pitch.kra');
  await writeStage(nineAxisArtifacts.headCornersDeformers, '.running', 'draft.kra');

  const input = await resolveBodyInput(root);
  assert.equal(input.upstreamHeadModel, join(root, nineAxisArtifacts.headPitchDeformers));
  assert.equal(input.document, join(root, 'pitch.kra'));
});

test('body material selection excludes head ancestry and bound UUIDs while keeping the neck and arbitrary body layers', () => {
  const layers = new Map<string, Record<string, string>>([
    ['face', { name: '人物 | face', nodetype: 'grouplayer' }],
    ['makeup', { name: 'Makeup', nodetype: 'grouplayer', parent: 'face' }],
    ['face-aux', { name: 'auxiliary glow', nodetype: 'paintlayer', parent: 'makeup' }],
    ['neck-paint', { name: 'neck', nodetype: 'paintlayer', parent: 'face' }],
    ['head-bound', { name: 'unlabeled detail', nodetype: 'paintlayer' }],
    ['accessories', { name: 'head_accessories::front', nodetype: 'grouplayer' }],
    ['hat-detail', { name: 'edge shine', nodetype: 'paintlayer', parent: 'accessories' }],
    ['tail', { name: 'tail', nodetype: 'paintlayer' }],
    ['wing', { name: 'wing', nodetype: 'paintlayer' }],
    ['clothes', { name: '衣服 | cape', nodetype: 'grouplayer' }],
    ['cape-detail', { name: 'trim', nodetype: 'paintlayer', parent: 'clothes' }],
    ['hidden', { name: 'hidden', nodetype: 'grouplayer', visible: '0' }],
    ['hidden-paint', { name: 'hidden effect', nodetype: 'paintlayer', parent: 'hidden' }],
    ['tail-shadow', { name: 'tail shadow', nodetype: 'paintlayer' }],
  ]);
  const shadows = [{
    shadowLayerUuid: 'tail-shadow', casterLayerUuids: ['tail'], casterPartId: 'character:tail',
    receiverLayerUuids: ['neck-paint'], receiverPartIds: ['character:neck'],
  }];
  const result = selectBodyMaterials(layers, ['character:face', 'character:body'], shadows, new Set(['head-bound', 'neck-paint']));
  assert.deepEqual(result.map(row => [row.uuid, row.scope, row.role]), [
    ['neck-paint', 'body', undefined],
    ['tail', 'body', undefined],
    ['wing', 'body', undefined],
    ['cape-detail', 'clothing', undefined],
    ['tail-shadow', 'body', 'shadow'],
  ]);
  assert.deepEqual(result.find(row => row.role === 'shadow')?.receiverLayerUuids, ['neck-paint']);
});

type FakeLayer = { name: string; uuid?: string; bounds?: number[]; visible?: boolean; children?: FakeLayer[] };

async function setupBodyFixture(t: TestContext, nodes: FakeLayer[], shadows: any[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'body-prep-'));
  let stop = async () => {};
  t.after(async () => { await stop(); await rm(root, { recursive: true, force: true }); });

  const shadowDir = join(root, 'shadow/step01_mask');
  const partDir = join(root, 'part-layering');
  const clothDir = join(root, 'clothing-part-layering');
  await Promise.all([shadowDir, partDir, clothDir].map(d => mkdir(d, { recursive: true })));

  await writeFile(join(partDir, 'groups.json'), JSON.stringify({
    groups: [
      { id: 'face', kind: 'group', name: 'face', groups: [{ id: 'face/face_base', kind: 'part', name: 'face_base', groups: [] }] },
      { id: 'hair', kind: 'group', name: 'hair', groups: [{ id: 'hair/bangs', kind: 'part', name: 'bangs', groups: [] }] },
      { id: 'neck', kind: 'part', name: 'neck', groups: [] },
      { id: 'body', kind: 'group', name: 'body', groups: [{ id: 'body/torso', kind: 'part', name: 'torso', groups: [] }] },
      { id: 'arms', kind: 'group', name: 'arms', groups: [{ id: 'arms/arm_left', kind: 'part', name: 'arm_left', groups: [] }, { id: 'arms/arm_right', kind: 'part', name: 'arm_right', groups: [] }] },
      { id: 'pelvis', kind: 'part', name: 'pelvis', groups: [] },
      { id: 'legs', kind: 'group', name: 'legs', groups: [{ id: 'legs/leg_left', kind: 'part', name: 'leg_left', groups: [] }, { id: 'legs/leg_right', kind: 'part', name: 'leg_right', groups: [] }] },
    ],
  }));
  await writeFile(join(clothDir, 'groups.json'), JSON.stringify({
    groups: [
      { id: 'dress_bodice', kind: 'part', name: 'dress_bodice', groups: [] },
      { id: 'waistband', kind: 'part', name: 'waistband', groups: [] },
      { id: 'skirt', kind: 'part', name: 'skirt', groups: [] },
    ],
  }));
  await writeFile(join(shadowDir, 'shadows.json'), JSON.stringify({ version: 2, shadows }));

  let serial = 0;
  const assign = (n: FakeLayer): any => ({
    ...n,
    uuid: n.uuid ?? `00000000-0000-4000-8000-${String(serial++).padStart(12, '0')}`,
    children: (n.children ?? []).map(assign),
  });
  const baked = nodes.map(assign);
  const xmlEscape = (v: string) => v.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const toXml = (n: any): string =>
    `<layer uuid="${n.uuid}" name="${xmlEscape(n.name)}" visible="${n.visible === false ? '0' : '1'}" nodetype="${n.children.length ? 'grouplayer' : 'paintlayer'}">${n.children.map(toXml).join('')}</layer>`;
  const merged = await sharp({ create: { width: 200, height: 400, channels: 4, background: '#ffffffff' } }).png().toBuffer();
  const document = join(shadowDir, 'character-shadowed.kra');
  await writeFile(document, zipSync({
    'maindoc.xml': strToU8(`<DOC><IMAGE width="200" height="400"><layers>${baked.map(toXml).join('')}</layers></IMAGE></DOC>`),
    'mergedimage.png': merged,
  }));

  const config = { nodes: baked, document };
  const bootstrap = `import sys, types, json, traceback
cfg = json.loads(${JSON.stringify(JSON.stringify(config))})
class Rect:
    def __init__(self, b): self.b = b
    def x(self): return self.b[0]
    def y(self): return self.b[1]
    def width(self): return self.b[2]
    def height(self): return self.b[3]
class UUID:
    def __init__(self, v): self.v = v
    def toString(self): return self.v
class Node:
    def __init__(self, n):
        self.n = n
        self.children = [Node(c) for c in n.get('children', [])]
    def childNodes(self): return self.children
    def name(self): return self.n['name']
    def uniqueId(self): return UUID(self.n.get('uuid', 'root'))
    def bounds(self): return Rect(self.n.get('bounds', [0,0,0,0]))
    def type(self): return 'grouplayer' if self.children else 'paintlayer'
    def visible(self): return self.n.get('visible', True)
    def opacity(self): return 255
    def blendingMode(self): return 'normal'
class Document:
    def __init__(self): self.root = Node(dict(name='root', children=cfg['nodes']))
    def setBatchmode(self, v): pass
    def waitForDone(self): pass
    def rootNode(self): return self.root
    def colorModel(self): return 'RGBA'
    def colorDepth(self): return 'U8'
    def width(self): return 200
    def height(self): return 400
    def close(self): pass
class Krita:
    @staticmethod
    def instance(): return Krita()
    def openDocument(self, p): return Document() if p == cfg['document'] else None
sys.modules['krita'] = types.SimpleNamespace(Krita=Krita)
namespace = {}
try:
    exec(sys.stdin.read(), namespace)
    reply = dict(ok=True, result=namespace.get('result'))
except Exception:
    reply = dict(ok=False, error=traceback.format_exc())
print(json.dumps(reply))
`;
  const bridge = join(root, 'bridge'), jobs = join(bridge, 'jobs');
  await mkdir(jobs, { recursive: true });
  await writeFile(join(bridge, 'ready.json'), JSON.stringify({ pid: process.pid, jobs }));
  const handled = new Set<string>();
  let running = false, pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    pending = (async () => {
      for (const name of await readdir(jobs)) {
        if (!name.endsWith('.py') || handled.has(name)) continue;
        handled.add(name);
        const python = spawnSync(pythonExecutable, ['-c', bootstrap], {
          input: await readFile(join(jobs, name), 'utf8'),
          encoding: 'utf8',
          timeout: 15_000,
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
        });
        const reply = python.status === 0
          ? JSON.parse(python.stdout)
          : { ok: false, error: 'Python fixture failed: ' + (python.error?.message || python.stderr) };
        const result = join(jobs, name.replace(/\.py$/, '.json'));
        await writeFile(result + '.tmp', JSON.stringify(reply));
        await rename(result + '.tmp', result);
      }
    })().finally(() => { running = false; });
  }, 15);
  stop = async () => { clearInterval(timer); await pending; };
  const krita = { bridge, async reserve() {}, async start() {}, async release() {} } as unknown as SectionKrita;
  const input: BodyInput = { document, headAxis: 100, headPivot: [100, 90] };
  return { root, document, krita, input, baked };
}

test('prepareBodyNeutral queries KRA metadata read-only, excludes head parts, keeps neck + shadows + head_mount + guides', async t => {
  const skirtUuid = '00000000-0000-4000-8000-000000000101';
  const legLeftUuid = '00000000-0000-4000-8000-000000000102';
  const shadowUuid = '00000000-0000-4000-8000-000000000103';
  const { root, krita, input } = await setupBodyFixture(t, [
    { name: 'legs/leg_left', uuid: legLeftUuid, bounds: [105, 220, 30, 160] },
    { name: 'legs/leg_right', bounds: [65, 220, 30, 160] },
    { name: 'Cast skirt-to-leg', uuid: shadowUuid, bounds: [105, 220, 30, 30] },
    { name: 'pelvis', bounds: [70, 180, 60, 50] },
    { name: 'body/torso', bounds: [70, 95, 60, 100] },
    { name: 'arms/arm_left', bounds: [130, 100, 28, 95] },
    { name: 'arms/arm_right', bounds: [42, 100, 28, 95] },
    { name: 'neck', bounds: [88, 76, 24, 30] },
    { name: 'skirt', uuid: skirtUuid, bounds: [60, 180, 80, 75] },
    { name: 'waistband', bounds: [68, 170, 64, 16] },
    { name: 'dress_bodice', bounds: [68, 100, 64, 75] },
    { name: 'face/face_base', bounds: [70, 20, 60, 65] },
    { name: 'hair/bangs', bounds: [65, 10, 70, 45] },
  ], [
    {
      id: 'skirt-to-leg',
      casterPartId: 'clothing:skirt',
      receiverPartIds: ['character:legs/leg_left'],
      casterLayerUuids: [skirtUuid],
      receiverLayerUuids: [legLeftUuid],
      shadowLayerUuid: shadowUuid,
      follow: 'caster',
    },
  ]);

  const outDir = join(root, 'body-nine-axis/step01_preparation');
  const built = await prepareBodyNeutral(outDir, input, krita, undefined, undefined, root);
  validateBodyNineAxis(built.doc);

  const ids = built.doc.parts.map(p => p.id);
  assert.ok(ids.includes('neck'), 'neck must be included in body nine-axis');
  assert.ok(ids.includes('body/torso'));
  assert.ok(ids.includes('dress_bodice'));
  assert.ok(ids.includes('head_mount'), 'virtual head_mount anchor must be created');
  assert.ok(ids.includes('skirt-to-leg'), 'body cast shadow must be auto-attached');
  assert.ok(!ids.includes('face/face_base'), 'head face part must be excluded');
  assert.ok(!ids.includes('hair/bangs'), 'head hair part must be excluded');

  const shadowPart = built.doc.parts.find(p => p.id === 'skirt-to-leg')!;
  assert.deepEqual(shadowPart.shadow, { casters: ['skirt'], receivers: ['legs/leg_left'] });
  assert.deepEqual(shadowPart.clip, { by: ['legs/leg_left'] });

  assert.equal(built.doc.guides?.framing, 'full-body');
  assert.equal(built.doc.guides?.axis, 100);
  assert.equal(built.doc.guides?.waistY, 178);
  assert.equal(built.doc.guides?.bottomAnchorY, 380);

  const mountPose = evaluateHeadMountPose(built.doc, 0, 0, 0)!;
  assert.deepEqual(mountPose.offset, [0, 0]);
  assert.equal(mountPose.rotationDeg, 0);

  // Verify delivered files exist on disk.
  for (const file of [built.path, built.manifestPath, built.exportRecordPath, built.sourcePath]) {
    const content = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(content);
  }
});

test('runWorkflow step01_preparation supports dry-run and idempotent completion', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-run-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runsRoot = root;
  const taskName = 'demo-body';
  const taskDir = join(runsRoot, taskName);
  await mkdir(join(taskDir, 'shadow/step01_mask'), { recursive: true });
  const kraPath = join(taskDir, 'shadow/step01_mask/character-shadowed.kra');
  await writeFile(kraPath, 'placeholder');

  const dry = await runWorkflow({ name: taskName, dir: runsRoot, step: 'step01_preparation', dryRun: true }, {
    resolveInput: async () => ({ document: kraPath }),
  });
  assert.match(dry, /dry-run/);

  let calls = 0;
  await runWorkflow({ name: taskName, dir: runsRoot, step: 'step01_preparation' }, {
    resolveInput: async () => ({ document: kraPath }),
    prepareBodyNeutral: async dir => {
      calls++;
      await mkdir(dir, { recursive: true });
      for (const file of ['deformers.json', 'body_parts_manifest.json', 'export-record.json', 'source.json']) {
        await writeFile(join(dir, file), '{}\n');
      }
    },
  });
  assert.equal(calls, 1);

  // Second run sees completed step and skips re-running.
  await runWorkflow({ name: taskName, dir: runsRoot, step: 'step01_preparation' }, {
    resolveInput: async () => ({ document: kraPath }),
    prepareBodyNeutral: async () => { calls++; },
  });
  assert.equal(calls, 1);
});

test('KRA material export attaches unmodeled head paint by UUID and ancestry, while keeping neck paint on the body', async t => {
  const eyebrow = '00000000-0000-4000-8000-000000000201';
  const headDetail = '00000000-0000-4000-8000-000000000202';
  const neck = '00000000-0000-4000-8000-000000000203';
  const { root, krita, input } = await setupBodyFixture(t, [
    { name: 'face', children: [
      { name: 'Extra highlights', uuid: headDetail, bounds: [79, 22, 24, 33] },
      { name: 'neck', uuid: neck, bounds: [88, 76, 24, 30] },
    ] },
    { name: 'Loose detail', uuid: eyebrow, bounds: [88, 20, 20, 40] },
    { name: 'body/torso', bounds: [70, 95, 60, 100] },
  ]);
  const meta = join(root, 'nine-axis', 'step01_preparation');
  await mkdir(meta, { recursive: true });
  await writeFile(join(meta, 'head_parts_manifest.json'), JSON.stringify({ parts: [{ uuid: eyebrow, scope: 'face' }] }));
  const neutral = await prepareBodyNeutral(join(root, 'body-nine-axis/step01_preparation'), input, krita, undefined, t.signal, root);
  const materials = new BodyKraMaterials(root, async (_document, _directory, rows) =>
    rows.map(row => ({ ...row, bounds: row.bounds ?? [79, 22, 24, 33] })));
  const built = await materials.materialize({ doc: neutral.doc, textures: new Map() }, t.signal);
  assert.equal(built.headDoc, undefined);
  assert.ok(built.doc.parts.some(part => part.uuid === neck));
  assert.deepEqual(built.studioLayers?.filter(layer => layer.headMounted).map(layer => layer.uuid).sort(), [eyebrow, headDetail]);
});

test('bodyMaterialSelection parses real demo KRA files (tanuki-girl & pink-doll) cleanly', async () => {
  for (const demo of ['tanuki-girl', 'pink-doll']) {
    const root = join(repoRoot, 'demos', demo);
    const expectedHeadModel = join(root, 'nine-axis', 'step12_head-roll', 'deformers.json');
    if (!existsSync(expectedHeadModel)) continue;
    const input = await resolveBodyInput(root);
    assert.equal(input.upstreamHeadModel, expectedHeadModel);
    const selection = await bodyMaterialSelection(input.document, root, { upstreamHeadModel: input.upstreamHeadModel });
    const ids = selection.selections.map(s => s.id);
    assert.ok(ids.some(id => id === 'neck' || id.startsWith('neck::')), `${demo}: neck must be selected`);
    assert.ok(selection.selections.some(s => s.scope === 'body' && !s.role), `${demo}: body parts expected`);
    assert.ok(selection.selections.some(s => s.scope === 'clothing' && !s.role), `${demo}: clothing parts expected`);
    assert.ok(selection.selections.some(s => s.role === 'shadow'), `${demo}: body cast shadows expected`);
    assert.ok(!ids.some(id => id.startsWith('face/') || id.startsWith('hair/')), `${demo}: face/hair must not leak into body selection`);
  }
});
