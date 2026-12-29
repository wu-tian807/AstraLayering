import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { loadRigMaterials } from '../../.agents/skills/live2d-maker/shared/deformer/materials.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const paintStackKra = resolve(repoRoot, '.agents/skills/live2d-maker/nine-axis/tests/fixtures/paint-stack.kra');
const require = createRequire(new URL('../../.agents/skills/live2d-maker/package.json', import.meta.url));
const { strFromU8, strToU8, zipSync, unzipSync } = require('fflate');
const sharp = require('sharp');

// Real UUIDs from nine-axis/tests/fixtures/paint-stack.kra.
const BASE_UUID = '4cf49abc-58af-43ac-ac8e-1ccb29b7d5b5';        // body/base (painted)
const CALIBRATION_UUID = 'c0319cec-1873-44c9-aa46-830c73f79c5d'; // body/calibration (painted)
const BANGS_UUID = '1212eeea-3ae1-45a5-99b3-39a585a52c11';       // hair/bangs (painted)
const CHEEK_UUID = 'b709a90a-283d-4a4a-97ad-60eab7973dec';       // face/cheek (painted)
const FACE_UUID = '73b20d13-e982-4276-84e8-26501de3056c';        // face/face_base (painted)
const DOC_PREFIX = 'Nine axis KRA composition fixture';

// Minimal valid LZF encoder supporting literal runs and zero-run back-references.
function encodeLzf(bytes) {
  const out = [];
  let i = 0;
  while (i < bytes.length) {
    if (i > 0 && bytes[i] === bytes[i - 1]) {
      let run = 1;
      while (run < 264 && i + run < bytes.length && bytes[i + run] === bytes[i - 1]) run++;
      if (run >= 3) {
        if (run < 9) out.push(((run - 2) << 5) | 0, 0);
        else out.push((7 << 5) | 0, run - 9, 0);
        i += run;
        continue;
      }
    }
    const start = i;
    i++;
    while (i - start < 32 && i < bytes.length) {
      if (i + 2 < bytes.length && bytes[i] === bytes[i - 1] && bytes[i + 1] === bytes[i - 1] && bytes[i + 2] === bytes[i - 1]) break;
      i++;
    }
    out.push(i - start - 1);
    for (let j = start; j < i; j++) out.push(bytes[j]);
  }
  return Uint8Array.from(out);
}

function makeKraTileFile({ count, tiles = [], tileWidth = 64, tileHeight = 64 }) {
  const header = Buffer.from(`VERSION 2\nTILEWIDTH ${tileWidth}\nTILEHEIGHT ${tileHeight}\nPIXELSIZE 4\nDATA ${count}\n`);
  const parts = [header];
  for (const tile of tiles) {
    parts.push(Buffer.from(`0,0,LZF,${tile.length}\n`), Buffer.from(tile));
  }
  return Buffer.concat(parts);
}

function makeLzfTilePayload(planarBytes) {
  return Buffer.concat([Buffer.from([1]), Buffer.from(encodeLzf(planarBytes))]);
}

function makeRawTilePayload(interleavedBytes) {
  return Buffer.concat([Buffer.from([0]), Buffer.from(interleavedBytes)]);
}

function toggleRigConfig(targetUuid) {
  return {
    parameters: [{ id: 'ParamToggle', min: 0, max: 1, default: 0 }],
    bindings: [{
      id: 'toggle', mode: 'primary', source: 'motion',
      axes: [{ parameterId: 'ParamToggle', keys: [0, 1] }],
      keyforms: { '0': 'rest', '1': 'show' },
    }],
    forms: { motion: { show: { [targetUuid]: { visible: true } } } },
  };
}

// Corrupt a stored (level 0) ZIP entry's payload byte or local header CRC without touching the Central Directory.
function locateLocalHeader(zipBuf, entryName) {
  const target = Buffer.from(entryName, 'utf8');
  let pos = 0;
  while (pos + 30 <= zipBuf.length && zipBuf.readUInt32LE(pos) === 0x04034b50) {
    const nameLen = zipBuf.readUInt16LE(pos + 26);
    const extraLen = zipBuf.readUInt16LE(pos + 28);
    const compSize = zipBuf.readUInt32LE(pos + 18);
    const name = zipBuf.subarray(pos + 30, pos + 30 + nameLen);
    const dataStart = pos + 30 + nameLen + extraLen;
    if (name.equals(target)) return { headerOff: pos, dataStart };
    pos = dataStart + compSize;
  }
  throw Error(`Stored ZIP entry not found: ${entryName}`);
}

function corruptStoredZipByte(zipBuf, entryName, byteOffset, newValue) {
  const out = Buffer.from(zipBuf);
  const { dataStart } = locateLocalHeader(out, entryName);
  out[dataStart + byteOffset] = newValue;
  return out;
}

function corruptLocalHeaderCrc(zipBuf, entryName) {
  const out = Buffer.from(zipBuf);
  const { headerOff } = locateLocalHeader(out, entryName);
  out.writeUInt32LE((out.readUInt32LE(headerOff + 14) ^ 0xffffffff) >>> 0, headerOff + 14);
  return out;
}

async function runAuditFixture(t, {
  docName = DOC_PREFIX,
  keepExistingUuids = [BASE_UUID],
  extraLayers = [],
  manifestOverrides = {},
  manifestOmitUuids = [],
  sidecarOverrides = {},
  mutateKraBytes,
  rigConfig = { parameters: [], bindings: [], forms: {} },
}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-audit-empty-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const taskDir = join(root, 'task');
  const sourceEntries = unzipSync(await readFile(paintStackKra));
  let xml = strFromU8(sourceEntries['maindoc.xml']);
  const kraEntries = {};
  for (const [key, value] of Object.entries(sourceEntries)) {
    const renamed = docName !== DOC_PREFIX && key.startsWith(`${DOC_PREFIX}/`)
      ? `${docName}/${key.slice(DOC_PREFIX.length + 1)}`
      : key;
    kraEntries[renamed] = [value, { level: 0 }];
  }
  if (docName !== DOC_PREFIX) {
    xml = xml.replace(`name="${DOC_PREFIX}"`, `name="${docName}"`);
  }

  const injectedXml = extraLayers.map(layer => {
    const attrs = `filename="${layer.filename}" x="0" y="0" visible="${layer.visible === false ? 0 : 1}" opacity="255" compositeop="normal" colorspacename="${layer.colorspace ?? 'RGBA'}" uuid="{${layer.id}}" name="${layer.name}" nodetype="paintlayer"`;
    if (layer.childMaskXml) return `<layer ${attrs}><layers>${layer.childMaskXml}</layers></layer>`;
    return `<layer ${attrs}/>`;
  }).join('\n   ');
  if (injectedXml) {
    xml = xml.replace('</layers>\n  <ProjectionBackgroundColor', `   ${injectedXml}\n  </layers>\n  <ProjectionBackgroundColor`);
  }
  for (const uuid of [CALIBRATION_UUID, BANGS_UUID, CHEEK_UUID, FACE_UUID]) {
    if (!keepExistingUuids.includes(uuid)) {
      xml = xml.replace(
        new RegExp(`(<layer[^>]*uuid="\\{${uuid}\\}"[^>]*?)visible="1"`),
        '$1visible="0"',
      );
    }
  }
  kraEntries['maindoc.xml'] = [strToU8(xml), { level: 0 }];
  for (const layer of extraLayers) {
    const prefix = layer.entryPrefix !== undefined ? layer.entryPrefix : docName;
    const base = prefix ? `${prefix}/layers/` : 'layers/';
    if (layer.tileData) kraEntries[`${base}${layer.filename}`] = [layer.tileData, { level: 0 }];
    if (layer.defaultPixel) kraEntries[`${base}${layer.filename}.defaultpixel`] = [layer.defaultPixel, { level: 0 }];
  }
  let kraBytes = Buffer.from(zipSync(kraEntries));
  if (mutateKraBytes) kraBytes = mutateKraBytes(kraBytes);
  const kraHash = createHash('sha256').update(kraBytes).digest('hex');

  const png = await sharp({
    create: { width: 32, height: 16, channels: 4, background: { r: 100, g: 120, b: 180, alpha: 1 } },
  }).png().toBuffer();

  await mkdir(taskDir, { recursive: true });
  await writeFile(join(taskDir, 'character.kra'), kraBytes);
  await writeFile(join(taskDir, 'deformers.json'), JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  await writeFile(join(taskDir, 'parameters.json'), JSON.stringify({
    version: 1, kind: 'parameters', parameters: rigConfig.parameters, bindings: rigConfig.bindings,
  }));
  for (const [groupId, poses] of Object.entries(rigConfig.forms)) {
    await mkdir(join(taskDir, 'forms'), { recursive: true });
    await writeFile(join(taskDir, 'forms', `${groupId}.json`), JSON.stringify({
      version: 1, kind: 'form-group', id: groupId, poses,
    }));
  }
  for (const [uuid, bytes] of Object.entries(sidecarOverrides)) {
    await mkdir(join(taskDir, 'layers'), { recursive: true });
    await writeFile(join(taskDir, 'layers', `${uuid}.png`), bytes);
  }

  // Populate v2 preview cache manifest so readRig runs offline without launching Krita.
  const cacheDir = join(taskDir, '.cache', 'rig-preview', `v2-${kraHash}`);
  await mkdir(cacheDir, { recursive: true });
  const allUuids = [BASE_UUID, CALIBRATION_UUID, BANGS_UUID, CHEEK_UUID, FACE_UUID, ...extraLayers.map(l => l.id)];
  const manifestLayers = [];
  for (const uuid of allUuids) {
    if (manifestOmitUuids.includes(uuid)) continue;
    const file = `${uuid}.png`;
    await writeFile(join(cacheDir, file), manifestOverrides[uuid] ?? png);
    manifestLayers.push({ uuid, file, bbox: [0, 0, 32, 16] });
  }
  await writeFile(join(cacheDir, 'manifest.json'), JSON.stringify({
    version: 2, kraHash, layers: manifestLayers,
  }, null, 2));

  const zipBytes = zipSync({
    'demo.model3.json': strToU8(JSON.stringify({ FileReferences: { Moc: 'demo.moc3', Textures: ['tex.png'] } })),
    'demo.vtube.json': strToU8(JSON.stringify({ ParameterSettings: [], Hotkeys: [] })),
    'demo.moc3': new Uint8Array(64),
    'tex.png': png,
  });
  const zipPath = join(root, 'model.zip');
  await writeFile(zipPath, zipBytes);

  const sha256 = createHash('sha256').update(zipBytes).digest('hex');
  const acceptancePath = join(root, 'acceptance.json');
  await writeFile(acceptancePath, JSON.stringify({
    sha256,
    blinkAndMouth: true,
    expressionsAndRelease: true,
    motionAndRecovery: true,
    tracking: true,
    physics: true,
    turnAndMasks: true,
  }));

  // Stub only the native Cubism Core bridge to return a single drawable for BASE_UUID.
  const metadata = {
    canvas: [32, 16],
    origin: [16, 8],
    ppu: 1,
    params: rigConfig.parameters.map(p => p.id),
    parts: [],
    drawables: [{
      id: 'ArtMesh_' + BASE_UUID.replaceAll('-', ''),
      textureId: 0,
      flags: 0,
      masks: [],
      uvs: [0, 1, 1, 1, 0, 0, 1, 0],
      indices: [0, 1, 2, 1, 3, 2],
    }],
  };
  const preloadPath = join(root, 'stub-core.mjs');
  await writeFile(preloadPath, `
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const metadataBytes = Buffer.from(${JSON.stringify(JSON.stringify(metadata))});
function framePacket(buf) {
  const head = Buffer.alloc(4);
  head.writeUInt32LE(buf.length);
  return Buffer.concat([head, buf]);
}
function singleBaseFrame() {
  const buf = Buffer.alloc(44 + 32);
  buf.writeFloatLE(1, 0);
  buf.writeInt32LE(100, 4);
  buf.writeFloatLE(1, 8);
  buf.writeFloatLE(1, 12);
  buf.writeFloatLE(1, 16);
  buf.writeFloatLE(1, 20);
  buf.writeUInt32LE(1, 40);
  const verts = [-16, 8, 16, 8, -16, -8, 16, -8];
  verts.forEach((v, i) => buf.writeFloatLE(v, 44 + i * 4));
  return buf;
}

childProcess.spawnSync = function stubCore(_cmd, _args, options) {
  const input = options.input;
  const mocLen = input.readUInt32LE(0);
  const lines = input.subarray(4 + mocLen).toString('utf8').split('\\n').filter(Boolean);
  const chunks = [framePacket(metadataBytes), ...lines.map(() => framePacket(singleBaseFrame()))];
  return { status: 0, stdout: Buffer.concat(chunks), stderr: Buffer.alloc(0) };
};
syncBuiltinESMExports();
`);

  const reportPath = join(root, 'report.json');
  const run = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, resolve(repoRoot, 'scripts/audit-moc3.mjs'), taskDir, zipPath, 'fake.core', reportPath, '', acceptancePath],
    { cwd: repoRoot, encoding: 'utf8', windowsHide: true },
  );
  assert.ok(existsSync(reportPath), `audit-moc3 exited ${run.status} without writing report:\n${run.stderr}`);
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  return { status: run.status, stderr: run.stderr, report, taskDir };
}

test('audit-moc3 ignores empty KRA paintlayers (zero-tile, all-zero LZF, all-zero raw, UTF-8 doc name) while listing them in omitted', async t => {
  const zeroTileId = randomUUID();
  const lzfEmptyId = randomUUID();
  const rawEmptyLaterVisibleId = randomUUID();

  // Planar 64x64 RGBA with non-zero RGB channels and all-zero alpha channel.
  const emptyPlanar = new Uint8Array(64 * 64 * 4);
  emptyPlanar.fill(200, 0, 64 * 64 * 3);
  // Interleaved 64x64 BGRA with non-zero BGR and all-zero alpha.
  const emptyInterleaved = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) emptyInterleaved[i * 4] = 150;

  const { status, stderr, report } = await runAuditFixture(t, {
    docName: '未命名',
    extraLayers: [
      {
        id: zeroTileId, name: 'EmptyZeroTiles', filename: 'layer20', visible: true,
        tileData: makeKraTileFile({ count: 0 }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: lzfEmptyId, name: 'EmptyLzfTile', filename: 'layer21', visible: true,
        tileData: makeKraTileFile({ count: 1, tiles: [makeLzfTilePayload(emptyPlanar)] }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: rawEmptyLaterVisibleId, name: 'EmptyRawLaterVisible', filename: 'layer22', visible: false,
        tileData: makeKraTileFile({ count: 1, tiles: [makeRawTilePayload(emptyInterleaved)] }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
    ],
    rigConfig: toggleRigConfig(rawEmptyLaterVisibleId),
  });

  assert.equal(status, 0, stderr);
  assert.equal(report.ready, true);
  assert.deepEqual(report.issues, []);
  const byId = new Map(report.omitted.map(entry => [entry.id, entry]));
  assert.equal(byId.get(zeroTileId)?.empty, true);
  assert.equal(byId.get(lzfEmptyId)?.empty, true);
  assert.equal(byId.get(rawEmptyLaterVisibleId)?.empty, true);
});

test('audit-moc3 trusts verified saved KRA over caches/sidecars and fails closed on corrupt, masked, malformed, or wrong-prefix layers', async t => {
  const lzfOnePixelId = randomUUID();
  const rawOnePixelLaterId = randomUUID();
  const opaqueDefaultId = randomUUID();
  const missingDefaultId = randomUUID();
  const corruptTileId = randomUUID();
  const corruptCrcDefaultId = randomUUID();
  const corruptLocalHdrId = randomUUID();
  const invalidDimsId = randomUUID();
  const colorizeMaskedId = randomUUID();
  const wrongPrefixId = randomUUID();

  const onePixelPlanar = new Uint8Array(64 * 64 * 4);
  onePixelPlanar[3 * 64 * 64 + 7] = 1;
  const onePixelRaw = new Uint8Array(64 * 64 * 4);
  onePixelRaw[11 * 4 + 3] = 1;
  const transparentPng = await sharp({
    create: { width: 32, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).png().toBuffer();

  const { status, report, taskDir } = await runAuditFixture(t, {
    // Keep all four real painted layers from paint-stack.kra visible while omitting them from MOC3:
    // - CALIBRATION_UUID: dropped from preview cache manifest
    // - BANGS_UUID: all-transparent PNG in preview cache
    // - CHEEK_UUID: corrupt PNG bytes in preview cache
    // - FACE_UUID: excluded from manifest so step-local all-transparent layers/<uuid>.png is the effective texture
    keepExistingUuids: [BASE_UUID, CALIBRATION_UUID, BANGS_UUID, CHEEK_UUID, FACE_UUID],
    manifestOmitUuids: [CALIBRATION_UUID, FACE_UUID],
    manifestOverrides: {
      [BANGS_UUID]: transparentPng,
      [CHEEK_UUID]: Buffer.from('not-a-valid-png'),
    },
    sidecarOverrides: {
      [FACE_UUID]: transparentPng,
    },
    extraLayers: [
      {
        id: lzfOnePixelId, name: 'LzfOnePixel', filename: 'layer30', visible: true,
        tileData: makeKraTileFile({ count: 1, tiles: [makeLzfTilePayload(onePixelPlanar)] }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: rawOnePixelLaterId, name: 'RawOnePixelLater', filename: 'layer31', visible: false,
        tileData: makeKraTileFile({ count: 1, tiles: [makeRawTilePayload(onePixelRaw)] }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: opaqueDefaultId, name: 'OpaqueDefaultPixel', filename: 'layer32', visible: true,
        tileData: makeKraTileFile({ count: 0 }),
        defaultPixel: Buffer.from([0, 0, 0, 255]),
      },
      {
        id: missingDefaultId, name: 'MissingDefaultPixel', filename: 'layer33', visible: true,
        tileData: makeKraTileFile({ count: 0 }),
      },
      {
        id: corruptTileId, name: 'CorruptTile', filename: 'layer34', visible: true,
        tileData: makeKraTileFile({ count: 1, tiles: [Buffer.from([1, 0xff, 0xff])] }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: corruptCrcDefaultId, name: 'CorruptCrcDefaultPixel', filename: 'layer35', visible: true,
        tileData: makeKraTileFile({ count: 0 }),
        defaultPixel: Buffer.from([0, 0, 0, 255]),
      },
      {
        id: corruptLocalHdrId, name: 'CorruptLocalHeaderCrc', filename: 'layer39', visible: true,
        tileData: makeKraTileFile({ count: 0 }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: invalidDimsId, name: 'InvalidTileDimensions', filename: 'layer36', visible: true,
        tileData: makeKraTileFile({ count: 0, tileWidth: 1, tileHeight: 1 }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
      {
        id: colorizeMaskedId, name: 'EmptyWithColorizeMask', filename: 'layer37', visible: true,
        tileData: makeKraTileFile({ count: 0 }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
        childMaskXml: `<mask filename="mask37" visible="1" uuid="{${randomUUID()}}" name="Colorize" nodetype="colorizemask"/>`,
      },
      {
        id: wrongPrefixId, name: 'WrongZipPrefix', filename: 'layer38', visible: true,
        entryPrefix: 'UnrelatedPrefix',
        tileData: makeKraTileFile({ count: 0 }),
        defaultPixel: Buffer.from([0, 0, 0, 0]),
      },
    ],
    // Flip layer35.defaultpixel's alpha without updating CRC, and corrupt layer39.defaultpixel's local header CRC.
    mutateKraBytes: buf => corruptLocalHeaderCrc(
      corruptStoredZipByte(buf, `${DOC_PREFIX}/layers/layer35.defaultpixel`, 3, 0),
      `${DOC_PREFIX}/layers/layer39.defaultpixel`,
    ),
    rigConfig: toggleRigConfig(rawOnePixelLaterId),
  });

  // Confirm loadRigMaterials actually resolved FACE_UUID to the step-local transparent sidecar.
  const loaded = await loadRigMaterials(taskDir, taskDir);
  assert.equal(loaded.textures.get(FACE_UUID), join(taskDir, 'layers', `${FACE_UUID}.png`));

  assert.equal(status, 1);
  assert.equal(report.ready, false);
  const missing = new Set(report.issues.filter(item => item.reason === 'missing visible mesh').map(item => item.detail.id));
  const expectedMissing = [
    CALIBRATION_UUID, BANGS_UUID, CHEEK_UUID, FACE_UUID,
    lzfOnePixelId, rawOnePixelLaterId, opaqueDefaultId, missingDefaultId,
    corruptTileId, corruptCrcDefaultId, corruptLocalHdrId, invalidDimsId, colorizeMaskedId, wrongPrefixId,
  ];
  assert.deepEqual(missing, new Set(expectedMissing));
  const byId = new Map(report.omitted.map(entry => [entry.id, entry]));
  for (const id of expectedMissing) assert.equal(byId.get(id)?.empty, undefined, id);

  // Empty IMAGE@name must NOT fall back to bare `layers/<filename>` and exempt an omitted mesh.
  const barePrefixId = randomUUID();
  const bareRun = await runAuditFixture(t, {
    docName: '',
    extraLayers: [{
      id: barePrefixId, name: 'BareLayersPrefix', filename: 'layer40', visible: true,
      entryPrefix: '',
      tileData: makeKraTileFile({ count: 0 }),
      defaultPixel: Buffer.from([0, 0, 0, 0]),
    }],
  });
  assert.equal(bareRun.status, 1);
  assert.ok(bareRun.report.issues.some(item => item.reason === 'missing visible mesh' && item.detail.id === barePrefixId));
});
