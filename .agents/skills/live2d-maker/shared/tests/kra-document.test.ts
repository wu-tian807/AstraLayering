import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test, type TestContext } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { ensureStepKra, kraLayerCatalogFromXml, openKra, resolveLatestKra, resolveStepKra, STEP_KRA_NAME, stepFilePath } from '../kra/index.ts';

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'kra-document-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const paint = (uuid: string, attributes = '') =>
  '<layer nodetype="paintlayer" uuid="{' + uuid + '}" ' + attributes + '/>';
const group = (uuid: string, contents: string, attributes = '') =>
  '<layer nodetype="grouplayer" uuid="{' + uuid + '}" ' + attributes + '><layers>' + contents + '</layers></layer>';
const documentXml = (layers: string) =>
  '<DOC xmlns="http://www.calligra.org/DTD/krita"><IMAGE name="Character" width="32" height="16" colorspacename="RGBA"><layers>'
  + layers + '</layers></IMAGE></DOC>';
const archive = (xml: string) => zipSync({
  mimetype: strToU8('application/x-krita'), 'maindoc.xml': strToU8(xml),
});
const sample = new URL('../../nine-axis/tests/fixtures/paint-stack.kra', import.meta.url);

test('discovery uses the exact canonical name or the unique actual filename', async t => {
  const root = await workspace(t);
  const folder = join(root, 'step');
  assert.equal(STEP_KRA_NAME, 'character.kra');
  assert.equal(await resolveStepKra(folder), null);
  await mkdir(folder);
  await mkdir(join(folder, 'ignored.kra'));
  await writeFile(join(folder, 'drawing.kra~'), '');
  await writeFile(join(folder, '.character.kra-autosave.kra'), '');
  await writeFile(join(folder, 'character-autosave.kra'), '');
  assert.equal(await resolveStepKra(folder), null);
  const custom = join(folder, '任意工程.KrA');
  await writeFile(custom, archive(documentXml('')));
  assert.equal(await resolveStepKra(folder), custom);
  await writeFile(join(folder, 'second.KRA'), '');
  await assert.rejects(resolveStepKra(folder), error => String(error).includes('任意工程.KrA') && String(error).includes('second.KRA'));
  await writeFile(join(folder, STEP_KRA_NAME), '');
  assert.equal(await resolveStepKra(folder), join(folder, STEP_KRA_NAME));
  await assert.rejects(resolveStepKra(custom), { code: 'ENOTDIR' });
});

test('latest follows the supplied chain backwards, skips gaps and propagates ambiguity', async t => {
  const root = await workspace(t);
  const steps = ['z', 'a', 'pending'];
  assert.equal(await resolveLatestKra(root, []), null);
  assert.equal(await resolveLatestKra(root, steps), null);
  for (const step of steps) await mkdir(join(root, step));
  const old = join(root, 'z', STEP_KRA_NAME);
  const latest = join(root, 'a', 'Art.KRA');
  await writeFile(old, '');
  assert.deepEqual(await resolveLatestKra(root, steps), { stepDir: join(root, 'z'), path: old });
  await writeFile(latest, '');
  assert.deepEqual(await resolveLatestKra(relative(process.cwd(), root), steps), { stepDir: join(root, 'a'), path: latest });
  await writeFile(join(root, 'a', 'ambiguous.kra'), '');
  await assert.rejects(resolveLatestKra(root, steps), /多个 KRA/);
});

test('a read-only step validates its upstream without touching its directory', async t => {
  const root = await workspace(t);
  const stepDir = join(root, 'absent');
  const upstreamKra = relative(process.cwd(), join(root, 'input.kra'));
  const options = { upstreamKra, stepDir, hasKritaTool: false };
  await assert.rejects(ensureStepKra(options), { code: 'ENOENT' });
  await assert.rejects(ensureStepKra({ ...options, upstreamKra: root }), /不是文件/);
  await writeFile(upstreamKra, archive(documentXml('')));
  assert.deepEqual(await ensureStepKra(options), { path: upstreamKra, copied: false, writable: false });
  await assert.rejects(stat(stepDir), { code: 'ENOENT' });
  await mkdir(stepDir);
  await writeFile(join(stepDir, 'a.kra'), 'a');
  await writeFile(join(stepDir, 'b.kra'), 'b');
  assert.equal((await ensureStepKra(options)).path, upstreamKra);
  assert.deepEqual((await readdir(stepDir)).sort(), ['a.kra', 'b.kra']);
});

test('writable setup copies once and resumes the edited file even after losing the upstream', async t => {
  const root = await workspace(t);
  const upstreamKra = join(root, 'input.kra');
  const original = archive(documentXml(paint('A')));
  await writeFile(upstreamKra, original);
  const stepDir = join(root, 'new', 'step');
  const options = { upstreamKra, stepDir, hasKritaTool: true };
  const path = join(stepDir, STEP_KRA_NAME);
  assert.deepEqual(await ensureStepKra(options), { path, copied: true, writable: true });
  assert.deepEqual(await readFile(path), Buffer.from(original));
  const edited = archive(documentXml(paint('B')));
  await writeFile(path, edited);
  assert.deepEqual(await ensureStepKra(options), { path, copied: false, writable: true });
  assert.deepEqual(await readFile(upstreamKra), Buffer.from(original));
  await rm(upstreamKra);
  const custom = join(stepDir, '保存的工程.KRA');
  await rename(path, custom);
  assert.deepEqual(await ensureStepKra(options), { path: custom, copied: false, writable: true });
  assert.deepEqual(await readFile(custom), Buffer.from(edited));
  assert.deepEqual(await readdir(stepDir), ['保存的工程.KRA']);
  await writeFile(join(stepDir, 'other.kra'), '');
  await assert.rejects(ensureStepKra(options), /多个 KRA/);
});

test('concurrent initializations publish only the winning complete upstream', async t => {
  const root = await workspace(t);
  const stepDir = join(root, 'step');
  const sources = await Promise.all(['a', 'b', 'c'].map(async id => {
    const path = join(root, id + '.kra');
    await writeFile(path, archive(documentXml(paint(id))));
    return path;
  }));
  const results = await Promise.all(sources.map(upstreamKra => ensureStepKra({ stepDir, upstreamKra, hasKritaTool: true })));
  assert.deepEqual(results.map(row => row.copied).sort(), [false, false, true]);
  const path = join(stepDir, STEP_KRA_NAME);
  assert.ok(results.every(row => row.path === path && row.writable));
  assert.deepEqual(await readFile(path), await readFile(sources[results.findIndex(row => row.copied)]));
  assert.deepEqual(await readdir(stepDir), [STEP_KRA_NAME]);
});

test('failed copy or rename cleans up and can be retried', async t => {
  const root = await workspace(t);
  const options = { upstreamKra: join(root, 'input.kra'), stepDir: join(root, 'step'), hasKritaTool: true };
  await assert.rejects(ensureStepKra(options), { code: 'ENOENT' });
  assert.deepEqual(await readdir(options.stepDir), []);
  await writeFile(options.upstreamKra, archive(documentXml('')));
  const destination = join(options.stepDir, STEP_KRA_NAME);
  await mkdir(destination);
  await assert.rejects(ensureStepKra(options));
  assert.deepEqual(await readdir(options.stepDir), [STEP_KRA_NAME]);
  assert.ok((await stat(destination)).isDirectory());
  await rm(destination, { recursive: true });
  assert.equal((await ensureStepKra(options)).copied, true);
});

test('XML catalog preserves native fields, masks, top-down order and all enclosing group state', () => {
  const mask = '<mask nodetype="transparencymask" uuid="{M}"/>';
  const attrs = 'name="Ink &amp; Paper" visible="1" opacity="32" compositeop="mul" x="-2" y="7" channelflags="1110"';
  const xml = documentXml(group('OUT', group('IN', paint('AA', attrs) + mask + paint('Base'), 'opacity="64"'), 'visible="0" opacity="128"')
    + paint('Z', 'compositeop="overlay"'));
  const { canvas, layers } = kraLayerCatalogFromXml(xml);
  assert.deepEqual(canvas, [32, 16]);
  assert.deepEqual(layers.map(layer => [layer.uuid, layer.parentUuid, layer.order, layer.stackPath]), [
    ['out', null, 0, [0]], ['in', 'out', 1, [0, 0]], ['aa', 'in', 2, [0, 0, 0]],
    ['m', 'in', 3, [0, 0, 1]], ['base', 'in', 4, [0, 0, 2]], ['z', null, 5, [1]],
  ]);
  assert.deepEqual(layers[2], {
    uuid: 'aa', parentUuid: 'in', nodeType: 'paintlayer', name: 'Ink & Paper', order: 2, stackPath: [0, 0, 0],
    visible: true, effectiveVisible: false, passthrough: false, opacity: 32 / 255, effectiveOpacity: (128 / 255) * (64 / 255) * (32 / 255),
    compositeOp: 'mul', blendMode: 'multiply', channelFlags: '1110', alphaInherit: true, alphaInheritedFrom: [], x: -2, y: 7,
  });
  assert.equal(layers[3].nodeType, 'transparencymask');
  assert.equal(layers[3].blendMode, 'normal');
  assert.equal(layers[5].effectiveVisible, true);
  assert.equal(layers[5].effectiveOpacity, 1);
  assert.equal(layers[5].blendMode, 'other');
});

test('alpha inheritance resolves all lower visible paint sources within the compositing group', () => {
  const clip = 'alphainherit="1"';
  const mask = '<mask nodetype="transparencymask" uuid="Mask"/>';
  const inner = paint('Over') + paint('Shadow', 'channelflags="1110" compositeop="add"')
    + paint('Clipped', clip) + paint('Hidden', 'visible="0"') + paint('Zero', 'opacity="0"')
    + group('HiddenGroup', paint('Invisible'), 'visible="0"') + group('ZeroGroup', paint('Clear'), 'opacity="0"')
    + group('LockedGroup', paint('LockedBase'), clip)
    + group('Subgroup', paint('NestedClip', clip) + paint('Near', 'channelflags="0111"') + paint('Far'))
    + mask + paint('Bottom', 'channellockflags="1110"');
  const { layers } = kraLayerCatalogFromXml(documentXml(paint('RootClip', clip) + group('Group', inner) + paint('Background')));
  const layer = (uuid: string) => layers.find(row => row.uuid === uuid)!;
  assert.deepEqual(layer('shadow').alphaInheritedFrom, ['bottom', 'far', 'near']);
  assert.deepEqual(layer('clipped').alphaInheritedFrom, ['bottom', 'far', 'near']);
  assert.deepEqual(layer('nestedclip').alphaInheritedFrom, ['far', 'near']);
  assert.deepEqual(layer('rootclip').alphaInheritedFrom, ['background', 'bottom', 'far', 'near', 'over']);
  assert.equal(layer('shadow').blendMode, 'add');
  assert.equal(layer('bottom').alphaInherit, false);
  assert.equal(layer('near').alphaInherit, false);
  assert.deepEqual(layer('over').alphaInheritedFrom, []);
});

test('pass-through children see the parent backdrop while isolated children start transparent', () => {
  const clip = 'alphainherit="1"';
  const inner = paint('A', clip) + group('Nested', paint('N', clip)) + paint('B');
  const stack = paint('Top', clip) + group('Pass', inner, 'passthrough="1"') + paint('Bottom');
  const { layers } = kraLayerCatalogFromXml(documentXml(stack));
  assert.deepEqual(layers.filter(row => row.alphaInherit).map(row => [row.uuid, row.alphaInheritedFrom]), [
    ['top', ['bottom', 'b']], ['a', ['bottom', 'b']], ['n', []],
  ]);
});

test('catalog rejects malformed XML, invalid geometry and missing or duplicate identities', () => {
  assert.deepEqual(kraLayerCatalogFromXml(documentXml('')).layers, []);
  for (const xml of ['<DOC/>', documentXml('').replace('width="32"', 'width="0"'), documentXml('').replace('height="16"', ''),
    documentXml('').replace('height="16"', 'height="NaN"'), '<DOC><IMAGE></DOC>']) {
    assert.throws(() => kraLayerCatalogFromXml(xml));
  }
  for (const node of [paint(''), paint('ABC') + group('abc', ''), '<mask nodetype="filtermask"/>']) {
    assert.throws(() => kraLayerCatalogFromXml(documentXml(node)), /UUID/);
  }
  for (const attributes of ['opacity="256"', 'opacity="-1"', 'x="nan"']) {
    assert.throws(() => kraLayerCatalogFromXml(documentXml(paint('A', attributes))));
  }
  assert.throws(() => kraLayerCatalogFromXml(documentXml('<layer uuid="a"/>')), /nodetype/);
});

test('a repacked native Krita fixture hashes XML bytes, merged image and hidden layer payloads independently', async t => {
  const root = await workspace(t);
  const path = join(root, 'native.kra');
  const files = unzipSync(await readFile(sample));
  const xml = strFromU8(files['maindoc.xml']).replace('visible="1"', 'visible="0"');
  files['maindoc.xml'] = strToU8(xml);
  const pack = async () => writeFile(path, zipSync(files, { level: 0 }));
  await pack();
  const handle = openKra(relative(process.cwd(), path));
  assert.equal(handle.path, path);
  const stamp = new Date('2025-08-10T12:00:00Z');
  await utimes(path, stamp, stamp);
  const previous = await handle.catalog();
  const fp = previous.fingerprint;
  assert.deepEqual(await handle.fingerprint(), fp);
  assert.equal(fp.path, path);
  assert.equal(fp.mtimeMs, (await stat(path)).mtimeMs);
  assert.equal(fp.size, (await stat(path)).size);
  assert.equal(fp.xmlHash, createHash('sha256').update(files['maindoc.xml']).digest('hex'));
  assert.match(fp.contentHash, /^[a-f0-9]{64}$/);
  assert.match(fp.revision, /^[a-f0-9]{64}$/);
  const paintLayer = previous.layers.find(layer => layer.name === 'body/calibration')!;
  assert.equal(paintLayer.uuid, 'c0319cec-1873-44c9-aa46-830c73f79c5d');
  assert.equal(paintLayer.effectiveVisible, false);
  const hiddenPixels = files['Nine axis KRA composition fixture/layers/layer3.defaultpixel'];
  hiddenPixels[3] ^= 255;
  await pack();
  await utimes(path, stamp, stamp);
  const next = await handle.fingerprint();
  assert.deepEqual([next.size, next.mtimeMs, next.xmlHash], [fp.size, fp.mtimeMs, fp.xmlHash]);
  assert.notEqual(next.contentHash, fp.contentHash);
  assert.notEqual(next.revision, fp.revision);
  async function checkRepaint() {
    const diff = await handle.diff(previous);
    assert.equal(diff.changed, true);
    assert.equal(diff.pixelOnlyChange, true);
    assert.deepEqual([diff.addedUuids, diff.removedUuids, diff.modifiedUuids, diff.reorderedUuids], [[], [], [], []]);
  }
  await checkRepaint();
  hiddenPixels[3] ^= 255;
  const merged = files['mergedimage.png'];
  files['mergedimage.png'] = files['preview.png'];
  await pack();
  await checkRepaint();
  files['mergedimage.png'] = merged;
  files['documentinfo.xml'] = strToU8('<document-info/>');
  // ZIP packaging and document metadata do not change the revision of the artwork.
  await writeFile(path, zipSync(Object.fromEntries(Object.entries(files).reverse()), { level: 6 }));
  assert.equal((await handle.fingerprint()).revision, fp.revision);
  assert.equal((await handle.diff(previous)).changed, false);
});

test('content digest covers complete multi-chunk layer entries across compression levels', async t => {
  const path = join(await workspace(t), 'chunks.kra');
  const pixels = randomBytes(192 * 1024);
  const entries = { 'maindoc.xml': strToU8(documentXml(paint('A'))), 'Character/layers/a': pixels };
  const handle = openKra(path);
  await writeFile(path, zipSync(entries, { level: 0 }));
  const initial = await handle.catalog();
  await writeFile(path, zipSync(entries, { level: 6 }));
  assert.equal((await handle.fingerprint()).revision, initial.fingerprint.revision);
  pixels[pixels.length - 1] ^= 255;
  await writeFile(path, zipSync(entries, { level: 6 }));
  assert.equal((await handle.diff(initial)).pixelOnlyChange, true);
});

test('diff distinguishes added, removed, modified and reordered layers in one save', async t => {
  const root = await workspace(t);
  const path = join(root, 'work.kra');
  const save = (contents: string) => writeFile(path, archive(documentXml(contents)));
  const handle = openKra(path);
  await save(group('G', paint('Clip', 'compositeop="mul" channelflags="1110"') + paint('A') + paint('B') + paint('Old')));
  const before = await handle.catalog();
  await save(group('G', paint('New') + paint('Clip', 'name="Edit" visible="0" opacity="125" compositeop="plus" x="-7" y="8"')
    + paint('B') + paint('A')));
  const diff = await handle.diff(before);
  assert.equal(diff.changed, true);
  assert.equal(diff.pixelOnlyChange, false);
  assert.deepEqual(diff.addedUuids, ['new']);
  assert.deepEqual(diff.removedUuids, ['old']);
  assert.deepEqual(diff.modifiedUuids, ['clip']);
  assert.deepEqual(diff.reorderedUuids, ['b', 'a']);
  assert.deepEqual(diff.details.modifiedFields.clip, [
    'name', 'visible', 'effectiveVisible', 'opacity', 'effectiveOpacity', 'compositeOp',
    'blendMode', 'channelFlags', 'alphaInherit', 'alphaInheritedFrom', 'x', 'y',
  ]);
  assert.deepEqual(before.layers[1].alphaInheritedFrom, ['old', 'b', 'a']);
});

test('diff reports inherited changes on descendants and changes of visible alpha bases', async t => {
  const root = await workspace(t);
  const path = join(root, 'work.kra');
  const clip = paint('Clip', 'alphainherit="1"');
  const inner = group('Inner', paint('Base'), 'opacity="128"');
  const save = (attrs: string) => writeFile(path, archive(documentXml(clip + group('Outer', inner, attrs))));
  const handle = openKra(path);
  await save('');
  const previous = await handle.catalog();
  await save('visible="0" opacity="127"');
  const diff = await handle.diff(previous);
  assert.deepEqual(diff.details.modifiedFields.clip, ['alphaInheritedFrom']);
  assert.deepEqual(diff.details.modifiedFields.outer, ['visible', 'effectiveVisible', 'opacity', 'effectiveOpacity']);
  assert.deepEqual(diff.details.modifiedFields.inner, ['effectiveVisible', 'effectiveOpacity']);
  assert.deepEqual(diff.details.modifiedFields.base, ['effectiveVisible', 'effectiveOpacity']);
  assert.deepEqual(diff.modifiedUuids, ['clip', 'outer', 'inner', 'base']);
  assert.deepEqual(diff.reorderedUuids, []);
});

test('reorder compares relative siblings and identifies reparenting without moving untouched descendants', async t => {
  const root = await workspace(t);
  const path = join(root, 'work.kra');
  const save = (contents: string) => writeFile(path, archive(documentXml(contents)));
  const handle = openKra(path);
  await save(group('G', paint('Leaf')) + paint('Middle') + paint('Bottom'));
  const previous = await handle.catalog();
  await save(paint('New') + group('G', paint('Leaf')) + paint('Middle') + paint('Bottom'));
  assert.deepEqual((await handle.diff(previous)).reorderedUuids, []);
  await save(paint('Bottom') + paint('Middle') + group('G', paint('Leaf')));
  assert.deepEqual((await handle.diff(previous)).reorderedUuids, ['bottom', 'middle', 'g']);
  await save(group('G', paint('Leaf') + paint('Middle')) + paint('Bottom'));
  assert.deepEqual((await handle.diff(previous)).reorderedUuids, ['middle']);
});

test('canvas changes and untracked XML edits invalidate the document without inventing layer changes', async t => {
  const root = await workspace(t);
  const path = join(root, 'work.kra');
  const xml = documentXml(paint('A'));
  const handle = openKra(path);
  await writeFile(path, archive(xml));
  const previous = await handle.catalog();
  for (const [newXml, canvasChanged] of [[xml.replace('width="32"', 'width="64"'), true], [xml + '\n', false]] as const) {
    await writeFile(path, archive(newXml));
    const diff = await handle.diff(previous);
    assert.ok(diff.changed && !diff.pixelOnlyChange && diff.details.xmlChanged && !diff.details.contentChanged);
    assert.equal(diff.details.canvasChanged, canvasChanged);
    assert.deepEqual([diff.addedUuids, diff.removedUuids, diff.modifiedUuids, diff.reorderedUuids], [[], [], [], []]);
  }
});

test('opening missing, invalid or incomplete archives surfaces errors', async t => {
  const root = await workspace(t);
  const path = join(root, 'broken.kra');
  const handle = openKra(path);
  await assert.rejects(handle.fingerprint(), { code: 'ENOENT' });
  await assert.rejects(openKra(root).catalog(), /不是文件/);
  await writeFile(path, 'not a zip container');
  await assert.rejects(handle.catalog());
  await writeFile(path, zipSync({ 'mergedimage.png': new Uint8Array() }));
  await assert.rejects(handle.fingerprint(), /maindoc\.xml/);
  await writeFile(path, archive('<bad>'));
  await assert.rejects(handle.catalog());
});

test('symlinks are rejected, child masks inherit hidden paint visibility, and passthrough toggles surface in diff', async t => {
  const root = await workspace(t);
  const target = join(root, 'outside.kra');
  await writeFile(target, archive(documentXml(paint('A'))));
  const stepDir = join(root, 'step');
  await mkdir(stepDir);
  await symlink(target, join(stepDir, STEP_KRA_NAME));
  await assert.rejects(resolveStepKra(stepDir), /符号链接/);
  await assert.rejects(stepFilePath(stepDir, STEP_KRA_NAME), /符号链接/);
  const linkedDir = join(root, 'linked-step');
  await symlink(stepDir, linkedDir);
  await assert.rejects(resolveStepKra(linkedDir), /符号链接/);

  const xml = documentXml('<layer nodetype="paintlayer" uuid="{P}" visible="0"><masks><mask nodetype="transparencymask" uuid="{M}" visible="1"/></masks></layer>');
  const { layers } = kraLayerCatalogFromXml(xml);
  assert.equal(layers.find(l => l.uuid === 'm')!.effectiveVisible, false);

  const docPath = join(root, 'pass.kra');
  const handle = openKra(docPath);
  await writeFile(docPath, archive(documentXml(group('G', paint('A'), 'passthrough="0"'))));
  const before = await handle.catalog();
  await writeFile(docPath, archive(documentXml(group('G', paint('A'), 'passthrough="1"'))));
  const diff = await handle.diff(before);
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.details.modifiedFields.g, ['passthrough']);
});
