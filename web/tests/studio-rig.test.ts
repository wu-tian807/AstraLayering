import { workflowGraph } from '../../.agents/skills/live2d-maker/shared/workflow-graph.ts';
import { seedModel } from '../../.agents/skills/live2d-maker/shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { parameterName, t as translate } from '../i18n.js';
import { openPage, selectLanguage } from './browser-page.ts';
import { postTask, startWorkbench } from './workbench-server.ts';
import { createCoreLocator, readMoc } from '../moc3.ts';
import { isStudioPath, studioProject } from '../studio-project.ts';
import { initialAngleSnapshot } from '../../.agents/skills/live2d-maker/nine-axis/tests/head-fixture.ts';
import { createViewRigTool } from '../../.agents/skills/live2d-maker/shared/tools/view_rig/index.ts';
import { closePreviewBrowser } from '../../.agents/skills/live2d-maker/shared/tools/rig-preview.ts';
import { buildParameterCatalog } from '../../.agents/skills/live2d-maker/shared/deformer/parameter-catalog.js';
import { fixtureTracking } from '../../.agents/skills/live2d-maker/shared/tests/tracking-fixture.ts';
import { readCubismSources } from '../../.agents/skills/live2d-maker/cubism-export/sources.ts';
import { contourKra, exportContourLayer } from '../../.agents/skills/live2d-maker/shared/tests/contour-fixture.ts';
import { createShadowVisibility } from '../../.agents/skills/live2d-maker/shared/deformer/shadow-visibility.js';
import { loadRigMaterials, readShadowBindings } from '../../.agents/skills/live2d-maker/shared/deformer/materials.ts';
import { RigMaterials, parseKraCatalog, discoverRigSteps } from '../rig-materials.ts';
import { applyBaseLayersToSnapshot } from '../studio/layer-model.js';
import { createPaintEvaluator, evaluateRig } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';
import { saveStepSnapshot } from '../../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import { installLegacyFixture } from '../../.agents/skills/live2d-maker/shared/tests/legacy-model.ts';
import type { FormGroupDocument, LegacySnapshot, ObjectSnapshot } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

async function studioFixtureData(t: any, options: { withPhysics?: boolean; withVTube?: boolean; groupOpacity?: number } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-rig-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs');
  const project = join(dir, 'demo');
  const stepDir = '.';
  await mkdir(join(project, stepDir, 'layers'), { recursive: true });

  const merged = await pngBytes('#f0c8a0', 64, 64);
  const facePng = await pngBytes('#e8a088', 64, 64);
  const blushPng = await pngBytes('#ff5080', 64, 64);
  const badgePng = await pngBytes('#4080ff', 24, 20);

  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer name="Group" nodetype="grouplayer" visible="1" opacity="${options.groupOpacity ?? 255}" compositeop="normal" uuid="{grp-1}">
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
  const snapshot: LegacySnapshot = {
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
        { id: 'ParamBadge', name: '徽章突变', min: -1, max: 1, default: 0 },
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

  return { root, dir, project, stepDir, snapshot };
}

async function createCubismFixture(...args: Parameters<typeof studioFixtureData>) {
  const f = await studioFixtureData(...args);
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  return f;
}

async function objectFixture(...args: Parameters<typeof studioFixtureData>) {
  const f = await studioFixtureData(...args);
  const { snapshot: base } = f;
  const head = base.forms.get('head')!;
  const snapshot: ObjectSnapshot = { ...base,
    deformers: { ...base.deformers, deformers: [
      { id: 'headWarp', kind: 'warp', name: '头部变形', parent: null, bbox: [0, 0, 64, 64], divisions: [1, 1] },
    ] },
    forms: new Map(base.forms).set('head', { ...head, poses: {
      left: { headWarp: { points: head.poses.left.headWarp.points } },
      right: { headWarp: { points: head.poses.right.headWarp.points } },
    } }),
    parameters: {
      version: 2, kind: 'parameters',
      parameters: base.parameters.parameters.map(p => ({ ...p, kind: 'ordinary' })),
      objects: {
        headWarp: { grid: { source: 'head', axes: [{ parameterId: 'ParamAngleX', keys: [-30, 0, 30] }],
          keyforms: { 0: 'left', 1: 'rest', 2: 'right' } } },
        'badge-1': { grid: { source: 'expr', axes: [{ parameterId: 'ParamBadge', keys: [0, 1], interpolation: 'step', outOfRange: 'disable' }],
          keyforms: { 0: 'rest', 1: 'badgeHide' } } },
        'blush-1': { grid: { source: 'expr', axes: [{ parameterId: 'ParamBlush', keys: [0, 1] }],
          keyforms: { 0: 'blushOff', 1: 'blushOn' } } },
      },
    },
  };
  return { ...f, snapshot };
}

test('RigMaterials discovers Cubism v3 5-file snapshots, parses native alphaInherit, and serves layer textures', async t => {
  const f = await createCubismFixture(t, { withPhysics: true, withVTube: true });
  const steps = await discoverRigSteps(f.project);
  assert.deepEqual(steps, [f.stepDir]);

  const materials = new RigMaterials(() => undefined);
  t.after(() => materials.dispose());
  const built = await materials.get(f.project, f.stepDir);
  assert.equal(built.stepDir, f.stepDir);
  assert.equal(built.document, 'character.kra');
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

test('Studio and preview load v2 tables and apply a limited BlendShape through the served browser evaluator', async t => {
  const page = await openPage(t);
  if (!page) return;
  const old = await createCubismFixture(t);
  await seedModel(t, old.project);
  const f = await objectFixture(t);
  const { parameters } = f.snapshot;
  parameters.parameters.find(p => p.id === 'ParamBlush')!.kind = 'blend_shape';
  parameters.objects['blush-1'] = { blendShapes: { ParamBlush: {
    source: 'expr', deltas: [{ value: 1, pose: 'blushOff' }],
    constraints: [{ parameterId: 'ParamAngleX', keys: [-30, 30], weights: [1, 0] }],
  } } };
  await saveStepSnapshot(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  const [first, response, last] = await page.evaluate(async folders => {
    const path = '/studio/deformer/index.js';
    const { readDisplayModel, createPaintEvaluator } = await import(path);
    const models = [];
    for (const folder of folders) {
      const res = await fetch('/api/studio/rig/snapshot?' + new URLSearchParams({ folder, step: '.' }));
      if (!res.ok) throw Error(await res.text());
      const data = await res.json();
      models.push({ raw: data.parameters, evaluator: createPaintEvaluator({ ...data, ...readDisplayModel(data) }) });
    }
    return models.map(({ raw, evaluator }) => {
      const opacities = [-30, 0, 30].map(ParamAngleX => {
        const result = evaluator.evaluate({ ParamAngleX, ParamBlush: 0.5 });
        return result.drawables.find((item: { id: string }) => item.id === 'blush-1').opacity;
      });
      return { raw, opacities };
    });
  }, [old.project, f.project, old.project]);
  assert.deepEqual(first.raw, JSON.parse(await readFile(join(old.project, 'parameters.json'), 'utf8')));
  assert.equal(first.raw.objects, undefined);
  assert.deepEqual(first.opacities, [0.5, 0.5, 0.5]);
  assert.deepEqual(last, first);
  assert.deepEqual(response.raw, JSON.parse(await readFile(join(f.project, 'parameters.json'), 'utf8')));
  assert.equal(response.raw.bindings, undefined);
  assert.deepEqual(Object.keys(response.raw.objects).sort(), ['badge-1', 'blush-1', 'headWarp']);
  assert.deepEqual(response.raw.objects['blush-1'].blendShapes.ParamBlush.deltas, [{ value: 1, pose: 'blushOff' }]);
  assert.deepEqual(response.opacities, [0.5, 0.75, 1]);
  await page.locator('[data-param-id="ParamBlush"] button[data-key="1"]').click({ timeout: 6000 });
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().rig.params.ParamBlush), 1);
});

test('Studio only treats a registered model step as a revision selector', () => {
  for (const section of workflowGraph) {
    for (const step of ['step01', 'step36_example']) {
      assert.equal(isStudioPath(section.id + '/' + step + '/forms/demo.json'), !!section.model);
    }
  }
  for (const path of ['other/step01/character.kra', 'nine-axis/unknown/character.kra',
    'nine-axis/step01/../character.kra', 'nine-axis/step01/agents/doc.json', 'agents/step01/character.kra']) {
    assert.equal(isStudioPath(path), false);
  }
});

test('Studio and rig tools select the same local shadows and refresh when only the bindings change', async t => {
  const f = await createCubismFixture(t);
  for (const id of ['step04_head-accessories', 'step07_jaw-line']) {
    const step = '.', local = 'shadows.json';
    await saveStepSnapshot(f.project, step, initialAngleSnapshot([24, 20], parseKraCatalog(await readFile(contourKra)).layers));
    await copyFile(contourKra, join(f.project, 'character.kra'));
    const data = { version: 2, shadows: [], excluded: [id] };
    await writeFile(join(f.project, local), JSON.stringify(data));
    const project = () => studioProject(f.project, 'demo', f.dir, undefined, step);
    const before = await project();
    assert.equal(before.files.bindings.path, local);
    assert.equal(before.rigStepBindings[step].path, local);
    assert.equal(before.rigStepBindings[f.stepDir].path, 'shadows.json');
    assert.equal(isStudioPath(local), true);
    assert.deepEqual(await readShadowBindings(f.project), data);
    await writeFile(join(f.project, local), JSON.stringify({ ...data, excluded: [] }));
    const after = await project();
    assert.notEqual(after.files.bindings.version, before.files.bindings.version);
    assert.notEqual(after.rig.version, before.rig.version);
    assert.equal(after.baseFiles.bindings.path, 'shadows.json');
  }
  assert.equal(isStudioPath('facial-rig/step05_eye-detail/shadows.json'), true);
  assert.equal(isStudioPath('facial-rig/step01_artwork/shadows.json'), true);
});

test('Studio selects historical forms and KRA from the same execution without touching the current drawing', async t => {
  const f = await createCubismFixture(t);
  const step = 'nine-axis/step02_angles';
  await copyFile(contourKra, join(f.project, 'character.kra'));
  await saveStepSnapshot(f.project, '.', initialAngleSnapshot([24, 20], parseKraCatalog(await readFile(contourKra)).layers));
  const manager = await seedModel(t, f.project);
  const materials = new RigMaterials(() => undefined, exportContourLayer);
  t.after(() => materials.dispose());
  const built = await materials.get(f.project, step);
  assert.equal(built.document, 'character.kra');
  assert.equal(built.snapshot.parameters.version, 2);
  assert.equal(Object.values(built.snapshot.parameters.objects)[0].grid?.source, 'head-xy');
  assert.equal(evaluateRig(built.snapshot, { ParamAngleX: 15, ParamAngleY: -5 }).drawables.length, 1);
  await writeFile(join(f.project, 'character.kra'), 'draft');
  await manager.seed('nine-axis', ['deformers.json', 'parameters.json', 'character.kra'], 'step03_hair');
  assert.deepEqual(await discoverRigSteps(f.project), ['nine-axis/step03_hair', step]);
  const original = await studioProject(f.project, 'demo', f.dir, undefined, step);
  assert.equal(original.rig.stepDir, step);
  assert.equal(original.files.document.path, step + '/character.kra');
  assert.equal(original.vtube.available, false);
  const older = await materials.get(f.project, step);
  assert.deepEqual(older.snapshot.parameters, built.snapshot.parameters);
  assert.equal(await readFile(join(f.project, 'character.kra'), 'utf8'), 'draft');
});

test('a historical v1 project keeps Studio and export but has no production actions', async t => {
  const f = await createCubismFixture(t, { withPhysics: true });
  const manager = await seedModel(t, f.project);
  const done = { status: 'completed' as const, updatedAt: manager.state.updatedAt };
  manager.state.from = 'character-assembly';
  manager.state.to = 'nine-axis';
  manager.state.sections = { 'character-assembly': done, shadow: done, 'nine-axis': done };
  manager.state.status = 'completed';
  await manager.persist();
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  const task = { name: 'demo', dir: f.dir };
  const response = await fetch(url + '/api/task?' + new URLSearchParams(task));
  assert.equal(response.status, 200);
  const info = await response.json() as { modelReadOnly?: string; canExport: boolean };
  assert.match(info.modelReadOnly ?? '', /v1/);
  assert.equal(info.canExport, true);
  const before = await manager.history.head();
  const files = () => Promise.all(['run.json', 'parameters.json'].map(file => readFile(join(f.project, file), 'utf8')));
  const saved = await files(), post = postTask(url, f.dir);
  for (const path of ['start', 'task-options', 'task-action', 'step-action']) {
    const result = await post(path, { name: 'demo', action: 'retry', ...(path === 'step-action' && {
      section: 'nine-axis', step: 'step02_angles',
    }) });
    assert.equal(result.status, 409, path + ' ' + JSON.stringify(result.value));
    assert.match(result.value.error, /v1/);
  }
  const page = await openPage(t);
  if (page) {
    await page.goto(url + '/?name=demo');
    await page.waitForSelector('.step-toolbar[title*="v1"]', { state: 'attached', timeout: 8000 });
    assert.equal(await page.locator('[data-action="run-options"], .step-action').count(), 0);
    assert.ok(await page.locator('a[href*="studio?"]').count());
    assert.equal(await page.locator('.step-toolbar [data-cubism-export]').first().isVisible(), true);
  }
  const report = await fetch(url + '/api/export/cmo3/inspect?' + new URLSearchParams(task));
  assert.equal(report.status, 200);
  assert.ok((await report.json()).summary.meshes > 0);
  assert.equal((await readCubismSources(f.project, manager.state)).rig?.parameters.version, 1);
  assert.equal(await manager.history.head(), before);
  assert.deepEqual(await files(), saved);
});

test('Studio and Cubism export agree on a completed model and preserve the live route gate', async t => {
  const f = await createCubismFixture(t);
  const manager = await seedModel(t, f.project);
  const project = await studioProject(f.project, 'demo', f.dir);
  assert.equal(project.rig.stepDir, 'nine-axis/step02_angles');
  assert.equal(project.files.document.path, 'character.kra');
  await assert.rejects(readCubismSources(f.project, { ...manager.state, to: 'nine-axis' }), /物理模型/);
  const selected = await readCubismSources(f.project, manager.state);
  assert.equal(selected.document, join(f.project, project.files.document.path));
  assert.deepEqual(selected.rig?.parameters, f.snapshot.parameters);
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

test('parameter panel restores fractional author keys and linked intersections from the snapshot', async t => {
  const page = await openPage(t, { viewport: { width: 1280, height: 800 } });
  if (!page) return;
  const f = await createCubismFixture(t);
  const { snapshot } = f;
  Object.assign(snapshot.parameters.parameters[1], { min: -14, max: 21, default: 2 });
  snapshot.parameters.bindings.push({ id: 'jawTransition', source: 'head', mode: 'blend',
    axes: [{ parameterId: 'ParamAngleY', keys: [2, 7.25, 21] }, { parameterId: 'ParamAngleX', keys: [0, 30] }],
    keyforms: { '0,0': 'rest', '0,1': 'rest', '1,0': 'rest', '1,1': 'right', '2,0': 'rest', '2,1': 'rest' } });
  await installLegacyFixture(f.project, f.stepDir, snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  const values = () => page.evaluate(() => (window as any).studioDiagnostics().rig.params);
  const row = page.locator('[data-param-id="ParamAngleY"]');
  const follow = page.locator('#effect-nine-axis');
  const expectFollow = async () => {
    assert.ok(await follow.isChecked());
    await page.mouse.move(440, 610);
    await page.waitForFunction(() => {
      const p = (window as any).studioDiagnostics().rig.params;
      return p.ParamAngleX < 0 && p.ParamAngleY < 0;
    }, null, { timeout: 6000 });
  };
  const star = row.locator('.rig-default-star');
  assert.equal(await star.getAttribute('data-value'), '2');
  assert.ok(await row.locator('button.rest[data-key="2"]').isVisible());
  const slider = row.locator('input[type="range"]');
  await slider.fill('4.5');
  assert.equal(await star.getAttribute('data-value'), '4.5');
  assert.equal(await row.locator('button.rest').count(), 0);
  assert.equal(await row.locator('button[data-key="4.5"]').count(), 0);
  await follow.check();
  await row.locator('button[data-key="7.25"]').click();
  assert.equal((await values()).ParamAngleY, 7.25);
  await expectFollow();
  assert.equal(await star.getAttribute('data-value'), '7.25');
  assert.ok(await row.locator('button.rest[data-key="7.25"]').isVisible());
  await page.locator('.rig-link-btn[data-pair="ParamAngleX|ParamAngleY"]').click();
  const keys = page.locator('.rig-pad-key');
  assert.equal(await keys.count(), 6);
  const padStar = page.locator('.rig-pad .rig-default-star');
  assert.equal(await padStar.getAttribute('data-value'), '0,7.25');
  assert.equal(await page.locator('.rig-pad-key[data-key="-30,7.25"]').count(), 0);
  await page.reload();
  assert.equal(await padStar.getAttribute('data-value'), '0,2');
  await follow.check();
  await page.locator('.rig-pad-key[data-key="30,7.25"]').click();
  assert.equal((await values()).ParamAngleX, 30);
  assert.equal((await values()).ParamAngleY, 7.25);
  await expectFollow();
  assert.equal(await padStar.getAttribute('data-value'), '30,7.25');
  await page.click('#rig-pose-reset');
  assert.equal(await padStar.getAttribute('data-value'), '0,2');
  assert.equal((await values()).ParamAngleY, 2);
  assert.equal((await values()).ParamAngleX, 0);
});

test('Model Parameters combines signal simulation with per-target overrides, filters and linked pads', async t => {
  const page = await openPage(t, { viewport: { width: 1280, height: 800 } });
  if (!page) return;
  const f = await createCubismFixture(t, { withVTube: true });
  const { snapshot } = f;
  for (const id of ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBodyPosX']) {
    snapshot.parameters.parameters.push({ id, min: -10, max: 10, default: 0 });
    snapshot.parameters.bindings.push({ id, source: 'head', mode: 'blend',
      axes: [{ parameterId: id, keys: [-10, 0, 10] }], keyforms: { 0: 'left', 1: 'rest', 2: 'right' } });
  }
  snapshot.parameters.parameters.push({ id: 'ParamAngleZ', min: -30, max: 30, default: 0 });
  snapshot.parameters.parameters.push({ id: 'ParamHairSway', min: -10, max: 10, default: 0 });
  snapshot.physics = {
    version: 2, kind: 'physics3', fps: 60,
    groups: [{
      id: 'HairSway',
      normalization: { position: { minimum: -1, default: 0, maximum: 1 }, angle: { minimum: -30, default: 0, maximum: 30 } },
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 60 }, { param: 'ParamBodyAngleX', type: 'x', weight: 40 }],
      outputs: [{ param: 'ParamHairSway', type: 'angle', vertexIndex: 1, scale: 10, weight: 100 }],
      vertices: [
        { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
        { position: [0, 6], mobility: 0.8, delay: 1, acceleration: 1, radius: 6 },
      ],
    }],
  };
  const driven = snapshot;
  driven.vtube = fixtureTracking(driven.parameters, { reverseX: false, reverseZ: false, movement: 'model' });
  await installLegacyFixture(f.project, f.stepDir, driven);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  // Legacy body-nine-axis URL redirects into consolidated Model Parameters (rig)
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=body-nine-axis`);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.rig?.loaded && d?.vtube?.loaded && d?.physics?.loaded && d?.workspace === 'rig';
  });
  const values = () => page.evaluate(() => (window as any).studioDiagnostics().rig.params);
  assert.equal(await page.locator('[data-category="head"]').count(), 1);
  assert.equal(await page.locator('[data-category="body"]').count(), 1);
  const catalog = buildParameterCatalog(driven);
  const filter = (key: string) => page.locator(`[data-param-filter="${key}"]`);
  const visibleIds = () => page.locator('#rig-params-list [data-param-id]')
    .evaluateAll(nodes => nodes.map(el => el.getAttribute('data-param-id')));
  assert.equal(await page.locator('[data-workspace="vtube"]').count(), 1);
  assert.equal(await filter('vtube').count(), 0);
  assert.equal(await page.locator('#rig-workspace [data-field]').count(), 0);
  assert.equal(await page.locator('#vtube-workspace input[type=range], #vtube-workspace [data-mouse-axis]').count(), 0);
  assert.deepEqual(await page.locator('#rig-signals [data-signal-id]').evaluateAll(nodes =>
    nodes.map(el => el.getAttribute('data-signal-id'))), [...catalog.signals.keys()]);
  for (const [key, view] of Object.entries(catalog.views)) {
    assert.equal(await filter(key).textContent(), `${translate('catalog.' + key, { lng: 'zh-CN' })} ${view.count}`);
  }
  assert.equal(await filter('inputs').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await visibleIds(), catalog.inputs.map(e => e.spec.id));
  await filter('all').click();
  for (const { key, items } of catalog.groups) {
    const rows = page.locator('[data-category="' + key + '"] [data-param-id]');
    assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-param-id'))), items.map(e => e.spec.id));
  }
  for (const axis of ['x', 'y']) {
    const pills = page.locator(`#rig-params-list [data-mouse-axis="${axis}"]`);
    assert.deepEqual(await pills.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-mouse-param'))),
      catalog.inputs.map(e => e.spec.id));
  }
  assert.deepEqual(await page.locator('#physics-drivers [data-driver]').evaluateAll(nodes => nodes.map(el => el.getAttribute('data-driver'))),
    catalog.inputs.filter(e => e.physicsInput).map(e => e.spec.id));
  assert.equal(await page.locator('[data-category="position"] [data-param-id="ParamBodyPosX"] .chip-vtube').count(), 1);
  assert.equal(await page.locator('[data-category="body"] [data-param-id="ParamBodyPosX"]').count(), 0);
  assert.equal(await page.locator('[data-param-id="ParamHairSway"] .chip-vtube').count(), 0);
  await page.click('#vtube-tab');
  const summary = page.locator('#vtube-workspace [data-signal="FaceAngleX"] > summary');
  await summary.click();
  const disclosure = await summary.elementHandle();
  assert.ok(disclosure);
  await page.waitForResponse(response => new URL(response.url()).pathname === '/api/studio/project');
  await page.waitForLoadState('networkidle');
  assert.ok(await disclosure.evaluate(node => node.isConnected && node.parentElement?.hasAttribute('open')));
  const routes = page.locator('#vtube-workspace [data-signal="FaceAngleX"] [data-target]');
  assert.deepEqual(await routes.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-target'))),
    ['ParamAngleX', 'ParamBodyAngleX']);
  const headSmooth = routes.first().locator('[data-field="Smoothing"]');
  const bodySmooth = routes.last().locator('[data-field="Smoothing"]');
  const bodyInitial = await bodySmooth.inputValue();
  await headSmooth.fill('7');
  assert.equal(await bodySmooth.inputValue(), bodyInitial);
  await routes.last().locator('[data-field="OutputRangeUpper"]').fill('4');
  await page.click('#rig-tab');
  await page.click('#rig-signals > summary');
  await page.locator('#rig-signal-FaceAngleX').press('End');
  assert.equal((await values()).ParamAngleX, 30);
  assert.equal((await values()).ParamBodyAngleX, 4);
  await page.click('#vtube-tab');
  assert.equal(await headSmooth.inputValue(), '7');
  await page.click('#vtube-restore');
  await page.click('#rig-tab');
  assert.equal((await values()).ParamBodyAngleX, 10);
  await page.click('#rig-pose-reset');
  assert.equal(await page.locator('#rig-workspace .rig-pad').count(), 0);

  // Cubism-style inline linking merges ParamBodyAngleX / ParamBodyAngleY into an inline 2D matrix and persists in localStorage
  await page.locator('.rig-link-btn[data-pair="ParamBodyAngleX|ParamBodyAngleY"]').click();
  assert.equal(await page.locator('.rig-linked-pair[data-linked-pair="ParamBodyAngleX|ParamBodyAngleY"] .rig-pad').isVisible(), true);
  assert.ok(await page.locator('#rig-signal-FaceAngleX').isVisible());
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('astra-studio-linked-param-pairs') || '[]').includes('ParamBodyAngleX|ParamBodyAngleY')), true);
  await page.locator('.rig-link-btn[data-pair="ParamBodyAngleX|ParamBodyAngleY"]').click();
  assert.equal(await page.locator('#rig-workspace .rig-pad').count(), 0);
  await page.locator('#effect-physics').uncheck();
  await page.locator('#rig-param-ParamBodyAngleX').press('End');
  await page.locator('#rig-param-ParamBodyPosX').press('End');
  assert.equal((await values()).ParamBodyAngleX, 10);
  assert.equal((await values()).ParamBodyAngleY, 0);
  assert.equal((await values()).ParamBodyPosX, 10);
  await page.click('#rig-pose-reset');
  assert.equal((await values()).ParamBodyAngleX, 0);
  assert.equal((await values()).ParamBodyPosX, 0);
  assert.equal(await page.locator('[data-param-id="ParamBodyPosX"] .chip-oor').count(), 0);
  await page.locator('#effect-physics').check();

  // A VTube target uses the same controls, values and pairings as any input.
  await filter('inputs').click();
  assert.deepEqual(await visibleIds(), catalog.inputs.map(e => e.spec.id));
  await page.locator('#rig-param-ParamBodyAngleX').press('End');
  assert.equal((await values()).ParamBodyAngleX, 10);
  const pair = page.locator('.rig-link-btn[data-pair="ParamBodyAngleX|ParamBodyAngleY"]');
  await pair.click();
  const matrix = page.locator('[data-linked-pair="ParamBodyAngleX|ParamBodyAngleY"]');
  assert.ok(await matrix.locator('.rig-pad').isVisible());
  const posNumber = matrix.locator('[data-param-id="ParamBodyAngleX"] input[type="number"]');
  assert.equal(await posNumber.inputValue(), '10');
  await posNumber.fill('4');
  await posNumber.press('Tab');
  const posPill = matrix.locator('[data-mouse-param="ParamBodyAngleX"][data-mouse-axis="x"]');
  await posPill.click();
  await page.click('#vtube-tab');
  await page.click('#rig-tab');
  assert.equal(await posNumber.inputValue(), '4');
  assert.equal(await posPill.getAttribute('aria-pressed'), 'true');
  await pair.click();
  assert.equal(await page.locator('#rig-param-ParamBodyAngleX').inputValue(), '4');
  await page.click('#rig-pose-reset');
  assert.equal(await page.locator('[data-mouse-param="ParamBodyAngleX"][data-mouse-axis="x"]').getAttribute('aria-pressed'), 'true');
  await page.click('#rig-mouse-map-bar > summary');
  await page.click('#rig-mouse-clear');
  const signalX = page.locator('[data-mouse-signal="FaceAngleX"][data-mouse-axis="x"]');
  const headY = page.locator('[data-mouse-param="ParamAngleX"][data-mouse-axis="y"]');
  const follow = page.locator('#effect-nine-axis');
  const checkOverride = async () => {
    await page.mouse.move(860, 540);
    await page.waitForFunction(() => {
      const p = (window as any).studioDiagnostics().rig.params;
      return p.ParamAngleX < -1 && p.ParamBodyAngleX > 1;
    });
    assert.equal(await signalX.getAttribute('aria-pressed'), 'true');
    assert.equal(await headY.getAttribute('aria-pressed'), 'true');
    await headY.click(); // reverse
    await headY.click(); // cancel just this override
    assert.equal(await headY.getAttribute('aria-pressed'), 'false');
    await page.mouse.move(860, 540);
    await page.waitForFunction(() => {
      const p = (window as any).studioDiagnostics().rig.params;
      return p.ParamAngleX > 1 && p.ParamBodyAngleX > 1;
    });
  };
  for (const first of ['signal', 'target']) {
    if (first === 'signal') await signalX.click();
    await headY.click();
    if (first === 'target') await signalX.click();
    await follow.check();
    await checkOverride();
    await page.click('#rig-mouse-clear');
  }

  const checkPreset = async () => {
    assert.equal(await follow.isChecked(), true);
    assert.equal(await page.locator('[data-mouse-signal][aria-pressed="true"], .chip-vtube[data-following]').count(), 0);
    for (const axis of ['X', 'Y']) {
      const active = page.locator('[data-mouse-param][aria-pressed="true"][data-mouse-axis="' + axis.toLowerCase() + '"]');
      assert.deepEqual(await active.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-mouse-param')).sort()),
        ['ParamAngle' + axis, 'ParamBodyAngle' + axis, ...(axis === 'X' ? ['ParamBodyPosX'] : [])]);
    }
  };
  // Clearing stops follow. One click with no bindings restores the direct preset.
  assert.equal(await follow.isChecked(), false);
  assert.equal(await page.locator('.rig-mouse-pill[aria-pressed="true"]').count(), 0);
  await follow.click();
  await checkPreset();
  await page.mouse.move(860, 540);
  await page.waitForFunction(() => {
    const p = (window as any).studioDiagnostics().rig.params;
    return p.ParamAngleX > 1 && p.ParamBodyAngleX > 1 && p.ParamBodyPosX > 1
      && p.ParamAngleY < -1 && p.ParamBodyAngleY < -1;
  });
  // Reassign one member of the preset without changing the other bindings.
  await headY.click();
  await page.mouse.move(860, 540);
  await page.waitForFunction(() => {
    const p = (window as any).studioDiagnostics().rig.params;
    return p.ParamAngleX < -1 && p.ParamBodyAngleX > 1 && p.ParamBodyPosX > 1;
  });
  await page.click('#rig-mouse-clear');
  await signalX.click();
  await follow.check();
  const bodySource = page.locator('[data-param-id="ParamBodyAngleX"] .chip-vtube[data-following]');

  // The shortcut and route editor change the same mapping, independently of mouse direction.
  assert.equal(await page.locator('#rig-body-flips').isVisible(), false);
  await page.click('#vtube-tab');
  assert.ok(await page.locator('#vtube-controls #rig-body-flips').isVisible());
  assert.equal(await page.getAttribute('#rig-body-x-flip', 'aria-pressed'), 'false');
  await page.click('#rig-body-x-flip');
  assert.equal(await page.getAttribute('#rig-body-x-flip', 'aria-pressed'), 'true');
  assert.equal(await routes.last().locator('[data-field="OutputRangeLower"]').inputValue(), '10');
  assert.equal(await routes.first().locator('[data-field="OutputRangeLower"]').inputValue(), '-30');
  assert.equal(await page.getAttribute('#rig-body-z-flip', 'aria-pressed'), 'false');
  await page.click('#rig-tab');
  assert.equal(await signalX.getAttribute('data-sign'), '1');
  assert.ok(await bodySource.isVisible());
  await page.mouse.move(860, 350);
  await page.waitForFunction(() => {
    const p = (window as any).studioDiagnostics().rig.params;
    return p.ParamAngleX > 1 && p.ParamBodyAngleX < -1;
  });
  await page.click('#vtube-tab');
  if (!(await routes.last().isVisible())) await summary.click();
  await routes.last().getByText('反向').click();
  assert.equal(await page.getAttribute('#rig-body-x-flip', 'aria-pressed'), 'false');
  await page.click('#rig-body-z-flip');
  assert.equal(await page.getAttribute('#rig-body-z-flip', 'aria-pressed'), 'true');
  await page.click('#rig-tab');

  // Clear, pick custom X / -X / Y pills, and enable left-sidebar 鼠标 2DOF 随动 -> drives user's custom mapping.
  await page.click('#rig-mouse-clear');
  assert.equal(await page.isChecked('#effect-nine-axis'), false);
  await page.click('.rig-mouse-pill[data-mouse-param="ParamBodyPosX"][data-mouse-axis="x"]');
  await page.click('.rig-mouse-pill[data-mouse-param="ParamBodyAngleX"][data-mouse-axis="x"]');
  await page.click('.rig-mouse-pill[data-mouse-param="ParamBodyAngleX"][data-mouse-axis="x"]'); // invert -> -X
  await page.click('.rig-mouse-pill[data-mouse-param="ParamBodyAngleY"][data-mouse-axis="y"]');
  assert.equal(await page.getAttribute('#rig-body-x-flip', 'aria-pressed'), 'false');
  assert.equal(await page.getAttribute('#rig-body-z-flip', 'aria-pressed'), 'true');
  await page.locator('#effect-nine-axis').check();
  // Filtering to outputs must not silence hidden input bindings.
  await filter('outputs').click();
  assert.deepEqual(new Set(await visibleIds()), catalog.outputs);
  assert.equal(await page.locator('#rig-params-list .rig-mouse-pill').count(), 0);
  await page.mouse.move(720, 140);
  await page.waitForFunction(() => {
    const p = (window as any).studioDiagnostics().rig.params;
    return p.ParamBodyPosX > 0.5 && p.ParamBodyAngleX < -0.5 && p.ParamBodyAngleY > 0.5;
  }, null, { timeout: 6000 });

  await filter('inputs').click();
  assert.equal(await page.getAttribute('[data-mouse-param="ParamBodyAngleX"][data-mouse-axis="x"]', 'data-sign'), '-1');
  // Restore the same direct combination from an existing custom binding.
  await page.click('#rig-mouse-preset-nine-axis');
  await checkPreset();
  assert.equal(await page.getAttribute('[data-mouse-param="ParamBodyAngleX"][data-mouse-axis="x"]', 'data-sign'), '1');
  await page.click('#rig-mouse-clear');
  assert.equal(await page.isChecked('#effect-nine-axis'), false);

  // Entering 物理 disables and unchecks left-sidebar 鼠标 2DOF 随动 and exposes physics.json inputs + gravity/wind.
  await page.click('#physics-tab');
  assert.equal(await page.isDisabled('#effect-nine-axis'), true);
  assert.equal(await page.isChecked('#effect-nine-axis'), false);
  assert.equal(await page.locator('[data-drive]').count(), 0);
  assert.equal(await page.locator('#physics-wind-y').count(), 1);
  const labels = page.locator('#physics-drivers .driver-row span');
  assert.deepEqual(await labels.allTextContents(), catalog.inputs.filter(e => e.physicsInput).map(e => parameterName(e.spec, 'zh-CN')));
  assert.ok(await labels.evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth)));
});

test('VTuber edits affect signal bindings and leave direct model bindings independent', async t => {
  const page = await openPage(t, { viewport: { width: 1280, height: 800 } });
  if (!page) return;
  const f = await createCubismFixture(t, { withVTube: true });
  const settings = f.snapshot.vtube!.ParameterSettings;
  settings.push({
    ...settings[0], Name: 'Head Y', Input: 'FaceAngleY', OutputLive2D: 'ParamAngleY',
    OutputRangeLower: -12, OutputRangeUpper: 12,
  });
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const path = join(f.project, f.stepDir, 'vtube.json');
  const original = await readFile(path, 'utf8');
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=vtube`);
  const openEditor = async () => {
    await page.waitForFunction(() => (window as any).studioDiagnostics?.().vtube.loaded);
    assert.ok(await page.locator('#vtube-workspace').isVisible());
    await page.click('[data-signal="FaceAngleX"] > summary');
  };
  await openEditor();
  const field = (key: string) => page.locator(`[data-target="ParamAngleX"] [data-field="${key}"]`);
  await field('InputRangeLower').fill('-15');
  await field('InputRangeUpper').fill('-15');
  await selectLanguage(page, 'en');
  assert.equal(await field('InputRangeLower').inputValue(), '-15');
  assert.equal(await field('InputRangeUpper').inputValue(), '-15');
  assert.equal(await page.locator('[data-target="ParamAngleX"] .vtuber-error').textContent(),
    translate('vtuberPanel.invalid', { lng: 'en' }));
  await selectLanguage(page, 'zh-CN');
  assert.ok(await page.locator('[data-target="ParamAngleX"] .vtuber-error').isVisible());
  await field('InputRangeUpper').fill('15');
  await field('OutputRangeLower').fill('-9');
  await field('OutputRangeUpper').fill('9');
  await field('ClampInput').uncheck();
  await field('Smoothing').fill('10');
  await page.locator('[data-target="ParamAngleX"] button').click();
  assert.equal(await field('OutputRangeLower').inputValue(), '9');
  await page.click('#rig-tab');
  await page.click('#rig-signals > summary');
  await page.locator('#rig-signal-FaceAngleX').press('End');
  assert.equal(await page.locator('#rig-param-ParamAngleX').inputValue(), '-9');
  for (const lng of ['en', 'zh-CN']) {
    await selectLanguage(page, lng);
    assert.equal(await page.locator('#rig-signal-FaceAngleX').inputValue(), '15');
    assert.equal(await page.locator('#rig-param-ParamAngleX').inputValue(), '-9');
    assert.equal(await page.locator('#rig-pose-reset').textContent(), translate('rigControls.resetPose', { lng }));
    assert.ok((await page.locator('[data-param-id="ParamAngleX"]').textContent())?.includes(parameterName({ id: 'ParamAngleX' }, lng)));
    assert.ok((await page.locator('[data-param-id="ParamBadge"]').textContent())?.includes('徽章突变'));
  }
  await page.click('#rig-pose-reset');
  assert.equal(await page.locator('#rig-signal-FaceAngleX').inputValue(), '0');
  const follow = page.locator('#effect-nine-axis');
  const pill = page.locator('[data-mouse-param="ParamAngleX"][data-mouse-axis="x"]');
  const signal = page.locator('[data-mouse-signal="FaceAngleX"][data-mouse-axis="x"]');
  const expectAngles = async (x: number, y: number) => {
    await page.waitForFunction(([x, y]) => {
      const p = (window as any).studioDiagnostics().rig.params;
      return Math.abs(p.ParamAngleX - x) < .02 && Math.abs(p.ParamAngleY - y) < .02;
    }, [x, y]);
  };
  // Stay on the canvas. At this viewport x=982 gives 16.875°, beyond the 15° signal limit.
  const movePastLimit = () => page.mouse.move(982, 584);
  // The preset uses the full model range even with a reversed and clamped VTuber route.
  const checkDirectPreset = async () => {
    assert.equal(await follow.isChecked(), false);
    await follow.click();
    assert.ok(await follow.isChecked());
    assert.equal(await pill.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getAttribute('[data-mouse-param="ParamAngleY"][data-mouse-axis="y"]', 'aria-pressed'), 'true');
    assert.equal(await page.locator('[data-mouse-signal][aria-pressed="true"]').count(), 0);
    await page.mouse.move(792, 216);
    await expectAngles(7.5, 15);
    await movePastLimit();
    await expectAngles(16.875, -15);
  };
  await checkDirectPreset();

  // Reset restores defaults and pauses follow. Moving the pointer cannot reapply the pose.
  await page.click('#rig-pose-reset');
  assert.equal(await follow.isChecked(), false);
  assert.equal(await pill.getAttribute('aria-pressed'), 'true');
  await page.mouse.move(300, 620, { steps: 4 });
  await expectAngles(0, 0);
  await follow.check();
  await page.mouse.move(792, 216);
  await expectAngles(7.5, 15);

  // Clear both direct and signal bindings while retaining a hand-edited parameter.
  await signal.click();
  await page.locator('#rig-param-ParamBlush').press('End');
  await page.click('#rig-mouse-clear');
  assert.equal(await follow.isChecked(), false);
  assert.ok(await follow.isEnabled());
  assert.ok(await page.isDisabled('#rig-mouse-clear'));
  await page.mouse.move(300, 620, { steps: 4 });
  await expectAngles(0, 0);
  assert.equal(await page.locator('.rig-mouse-pill[aria-pressed="true"]').count(), 0);
  assert.equal(await page.locator('#rig-param-ParamBlush').inputValue(), '1');

  // The same pointer can instead send two signals with independent VTuber settings.
  await signal.click();
  await page.click('[data-mouse-signal="FaceAngleY"][data-mouse-axis="y"]');
  await follow.check();
  await page.mouse.move(792, 216);
  await expectAngles(-4.5, 6);
  await movePastLimit();
  await expectAngles(-9, -6);
  await follow.uncheck();

  // Overriding X keeps the signal mapping on Y. Removing it restores both routes.
  await pill.click();
  await follow.check();
  assert.equal(await pill.getAttribute('data-sign'), '1');
  await page.mouse.move(792, 216);
  await expectAngles(7.5, 6);
  await movePastLimit();
  await expectAngles(16.875, -6);
  await pill.click();
  await page.mouse.move(792, 216);
  await expectAngles(-7.5, 6);
  await pill.click();
  await page.mouse.move(792, 216);
  await expectAngles(-4.5, 6);
  await follow.uncheck();
  await page.click('#vtube-tab');
  await page.click('#vtube-restore');
  assert.equal(await field('OutputRangeLower').inputValue(), '-30');
  await field('Smoothing').fill('24');
  await page.reload();
  await openEditor();
  assert.equal(await field('Smoothing').inputValue(), '0');
  assert.equal(await readFile(path, 'utf8'), original);

  // Removing only the mapping file leaves the same preset and pointer response.
  await rm(path);
  await page.reload();
  await page.click('#rig-tab');
  await pill.waitFor({ state: 'attached' });
  assert.ok(await page.locator('#rig-signals').isHidden());
  await checkDirectPreset();
});

test('Studio excludes inherited mappings to solver outputs and handles a snapshot without vtube.json', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t, { withPhysics: true, withVTube: true });
  f.snapshot.vtube!.ParameterSettings[0].OutputLive2D = 'ParamHairSway';
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  await page.waitForSelector('#vtube-workspace .inactive', { state: 'attached' });
  assert.ok(await page.locator('#rig-signals').isHidden());
  await page.click('#vtube-tab');
  assert.equal(await page.locator('#vtube-workspace .inactive').count(), 1);
  assert.equal(await page.locator('.chip-vtube').count(), 0);
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().vtube.loaded), false);
  await rm(join(f.project, f.stepDir, 'vtube.json'));
  await page.reload();
  await page.waitForSelector('#physics-drivers [data-driver="ParamAngleX"]', { state: 'attached' });
  assert.equal(await page.locator('#vtube-workspace .inactive').count(), 0);
  assert.ok(await page.locator('#vtube-status').isVisible());
  await page.click('#rig-tab');
  assert.ok(await page.locator('#rig-signals').isHidden());
  await page.click('[data-mouse-param="ParamAngleX"][data-mouse-axis="x"]');
  await page.click('[data-mouse-param="ParamAngleY"][data-mouse-axis="y"]');
  await page.locator('#effect-nine-axis').check();
  await page.mouse.move(880, 180);
  await page.waitForFunction(() => {
    const { ParamAngleX, ParamAngleY } = (window as any).studioDiagnostics().rig.params;
    return ParamAngleX > 5 && ParamAngleY > 5;
  });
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
  const badgeLayerRow = page.locator('[data-layer="{badge-1}"], [data-layer="badge-1"]').first();
  const originalBadge = await badgeLayerRow.elementHandle();
  await page.locator('[data-param-id="ParamBadge"] button[data-key="1"]').click();
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.rig.drawables.find((x: any) => x.id === 'badge-1')?.visible === false;
  });

  assert.match((await badgeLayerRow.getAttribute('class')) ?? '', /param-hidden/);
  assert.match((await badgeLayerRow.textContent()) ?? '', /参数隐/);
  assert.equal(await badgeLayerRow.locator('[data-eye]').getAttribute('aria-pressed'), 'true', 'base KRA eye state stays intact when hidden by parameter');
  assert.ok(await originalBadge!.evaluate(el => el.isConnected), 'posing keeps the original layer row');
  const blushRow = page.locator('[data-layer="{blush-1}"], [data-layer="blush-1"]').first();
  const blush = page.locator('#rig-param-ParamBlush');
  await blush.evaluate(el => {
    (el as HTMLInputElement).value = '0.5';
    el.dispatchEvent(new Event('input'));
  });
  await blushRow.locator('.param-badge', { hasText: '50%' }).waitFor();
  assert.match(await blushRow.getAttribute('title') ?? '', /50%/);
  await page.locator('#layer-filter').fill('Blush');
  assert.equal(await blushRow.locator('.param-badge').textContent(), '50%');
  await page.locator('[data-param-id="ParamBlush"] button[data-key="1"]').click();
  await blushRow.locator('.param-badge').waitFor({ state: 'detached' });
  assert.equal(await blushRow.locator('.layer-badge').textContent(), 'α');
  await page.locator('#layer-filter').fill('');
  assert.match(await badgeLayerRow.getAttribute('class') ?? '', /param-hidden/);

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
    const shadowsPath = '/studio/deformer/shadow-visibility.js';
    const { PhysicsPanel } = await import(physicsPath);
    const { RigPanel } = await import(rigPath);
    const { createShadowVisibility } = await import(shadowsPath);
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
      projections: createShadowVisibility([], null),
      syncLayerPanelState(){}, renderOverlay(){},
    });
    rig.present();
    rig.present();
    const duplicateTime = panel.tick(1000);
    return {steps,received,duplicateTime};
  });
  assert.deepEqual(clock,{steps:1,received:[[{x:3,hair:.4},false],[{x:3,hair:.4},false]],duplicateTime:false});

  await page.click('[data-param-filter="outputs"]');
  // Switch to physics tab and confirm Cubism physics3 group is active
  await page.locator('[data-workspace="physics"]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().workspace === 'physics');
  assert.match((await page.locator('#physics-status').textContent()) ?? '', /physics3/);
  assert.equal(await page.locator('#physics-group option').count(), 1);
  assert.equal(await page.locator('#physics-drivers input').count(), 1);
  assert.equal(await page.locator('#rig-param-ParamHairSway').isDisabled(), true);
  const pan = () => page.evaluate(() => (window as any).studioDiagnostics().camera.pan);
  const originalPan = await pan();
  const box = (await page.locator('#stage').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const pull = async (button: 'left' | 'right') => {
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x + box.width * .22, y, { steps: 4 });
  };
  await pull('left');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.rig.params.ParamAngleX > 10 && Math.abs(d.physics.output.ParamHairSway) > .01;
  });
  await page.mouse.up();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamAngleX === 0);
  assert.deepEqual(await pan(), originalPan);
  await page.locator('#physics-routing summary').click();
  await page.locator('#physics-routes select').selectOption('z');
  await page.locator('#physics-routes input[type=checkbox]').check();
  await page.locator('#physics-routes input[type=number]').fill('40');
  await pull('right');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamAngleX < -5);
  assert.ok(await page.evaluate(() => (window as any).studioDiagnostics().rig.params.ParamAngleX >= -12));
  await page.mouse.up({ button: 'right' });
  await page.locator('#physics-gravity').evaluate(el => {
    (el as HTMLInputElement).value = '25';
    el.dispatchEvent(new Event('input'));
  });
  await page.waitForFunction(() => Math.abs((window as any).studioDiagnostics().physics.output.ParamHairSway) > .1);
  await page.locator('#rig-tab').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamAngleX === 0);
  assert.equal(await page.locator('#physics-gravity').inputValue(), '0');
  await page.locator('#effect-physics').uncheck();
  assert.ok(await page.locator('#rig-param-ParamHairSway').isEnabled());
  await page.locator('#rig-param-ParamHairSway').press('End');
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().rig.params.ParamHairSway), 1);
  await page.locator('#effect-physics').check();
  assert.ok(await page.locator('#rig-param-ParamHairSway').isDisabled());
  assert.notEqual(await page.locator('#rig-param-ParamHairSway').inputValue(), '1');
});

test('Studio and view_rig paint the same mapped pose through a translucent KRA group', async t => {
  const page = await openPage(t);
  if (!page) return;
  t.after(closePreviewBrowser);
  const f = await objectFixture(t, { withVTube: true, withPhysics: true, groupOpacity: 128 });
  f.snapshot.vtube!.ModelPositionMovement = { Use: true, X: 2, Y: 0, Z: -2, SmoothingX: 0, SmoothingY: 0, SmoothingZ: 0 };
  const settings = f.snapshot.vtube!.ParameterSettings;
  settings.push(
    { ...settings[0], Name: 'Blush', OutputLive2D: 'ParamBlush', OutputRangeLower: 0, OutputRangeUpper: .5 },
    { ...settings[0], Name: 'Badge', OutputLive2D: 'ParamBadge', OutputRangeLower: 0, OutputRangeUpper: 1 },
  );
  await saveStepSnapshot(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=rig`);
  await page.click('#rig-signals > summary');
  await page.locator('#rig-signal-FaceAngleX').press('End');
  await page.locator('#rig-signal-FacePositionX').press('End');
  await page.locator('#rig-signal-FacePositionZ').press('Home');
  await page.waitForFunction(() => {
    const { presentation, rig } = (window as any).studioDiagnostics();
    return presentation === 'rig' && rig.params.ParamAngleX === 30
      && rig.drawables.find((d: any) => d.id === 'blush-1')?.opacity === .5
      && rig.drawables.find((d: any) => d.id === 'badge-1')?.visible === false;
  });
  const view = createViewRigTool({ taskRoot: f.project, stepDir: f.stepDir });
  const { computeAlphaBounds } = await import(new URL('../studio/camera-focus.js', import.meta.url).href);
  async function measure(src: string | Buffer) {
    const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const i = 4 * (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2));
    return { center: [...data.subarray(i, i + 4)], bounds: computeAlphaBounds(data, info.width, info.height) };
  }
  for (const [crop, zoom] of [['full', 1], ['half', 1], ['half', 2], ['full', 1]] as const) {
    if (zoom === 1) await page.locator(`[data-framing="${crop}"]`).click();
    else {
      await page.locator('#stage').hover();
      await page.mouse.wheel(0, -Math.log(zoom) * 1000);
    }
    await page.waitForFunction(mode => {
      const camera = (window as any).studioDiagnostics().camera;
      return camera.mode === mode && !camera.moving;
    }, zoom === 1 ? crop : 'free', { timeout: 10_000 });
    const { urlData, size } = await page.locator('#stage').evaluate(el => {
      const canvas = el as HTMLCanvasElement;
      return { urlData: canvas.toDataURL(), size: [canvas.width, canvas.height] };
    });
    const signals = { FaceAngleX: 30, FacePositionX: 10, FacePositionZ: -10 };
    const result = await view.execute({ frames: [{ signals }], crop, zoom, size }, t.signal);
    const item = result.contentItems[0];
    assert.equal(item.type, 'inputText');
    const studio = await measure(Buffer.from(urlData.split(',')[1], 'base64'));
    const preview = await measure(JSON.parse(item.text).savedPath);
    assert.ok(Math.abs(studio.center[3] - 128) <= 1, String(studio.center));
    assert.ok(studio.center.every((v, i) => Math.abs(v - preview.center[i]) <= 2), crop);
    for (const side of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(studio.bounds[side] - preview.bounds[side]) <= 1,
        JSON.stringify({ crop, zoom, side, studio, preview }));
    }
  }
});

test('an enabled empty KRA group mask suppresses its paint and linked projections only while active', async t => {
  const { paintStack } = await import('../../.agents/skills/live2d-maker/shared/deformer/paint.js');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-coverage-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const xml = `<DOC><IMAGE width="8" height="8"><layers>
    <layer uuid="{shade}" nodetype="paintlayer"/>
    <layer uuid="{g}" nodetype="grouplayer"><masks>
      <mask uuid="{mask}" nodetype="transparencymask"/>
    </masks><layers><layer uuid="{base}" nodetype="paintlayer"/></layers></layer>
  </layers></IMAGE></DOC>`;
  const kra = zipSync({ 'maindoc.xml': strToU8(xml) });
  await writeFile(join(root, 'character.kra'), kra);
  await mkdir(join(root, 'layers'));
  for (const id of ['mask', 'base', 'shade']) {
    await writeFile(join(root, 'layers', id + '.png'), await pngBytes(id === 'mask' ? '#00000000' : '#fff', 8, 8));
  }
  const { layers } = await loadRigMaterials(root, '.');
  const initial = parseKraCatalog(kra).layers;
  assert.equal(initial.find(l => l.uuid === 'mask')!.maskBounds, undefined);
  assert.equal(layers.find(l => l.uuid === 'mask')!.maskBounds, null);
  const document = { shadows: [{ shadowLayerUuid: 'shade', receiverLayerUuids: ['g'] }] };
  const frame = createPaintEvaluator({ layers, canvas: [8,8],
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: { version: 2, kind: 'parameters', parameters: [], objects: {} }, forms: new Map() }).evaluate();
  const draw = (base: typeof layers) => {
    const visible = createShadowVisibility(base, document).apply(frame);
    return paintStack(base, new Map(visible.drawables.map(d => [d.id,d])), {}).length;
  };
  assert.equal(draw(layers), 0);
  assert.equal(draw(initial), 2);
  for (const edit of [{ id: 'mask', visible: false }, { id: 'g', passThrough: true }]) {
    const updated = applyBaseLayersToSnapshot(layers, [edit as any]);
    assert.equal(draw(updated), 2);
  }
});

test('KRA masks, pass-through and isolated opacity reach the paint stack in sibling order', async t => {
  const { paintStack } = await import('../../.agents/skills/live2d-maker/shared/deformer/paint.js');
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
  for (const state of [layers, base]) {
    assert.deepEqual(state.find(l => l.uuid === 'ink')!.alphaInheritedFrom, ['bottom', 'top']);
  }
  const isolated = applyBaseLayersToSnapshot(layers, [{id:'pass', passThrough:false} as any]);
  assert.deepEqual(isolated.find(l => l.uuid === 'ink')!.alphaInheritedFrom, []);
  const frame = createPaintEvaluator({layers:base,canvas:[8,8],
    deformers:{version:3,kind:'deformer-tree',deformers:[]},
    parameters:{version:1,kind:'parameters',parameters:[],bindings:[]},forms:new Map()}).evaluate();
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

test('RigRenderer, RigPanel, and RigPreview release GPU targets, bitmaps, evaluators, and listeners without leaking', async t => {
  const page = await openPage(t, { viewport: { width: 960, height: 640 } });
  if (!page) return;
  const f = await createCubismFixture(t, { withPhysics: true, withVTube: true });
  await seedModel(t, f.project);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=rig`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded === true, null, { timeout: 15_000 });

  const result = await page.evaluate(async (projectFolder: string) => {
    const rigRendererUrl = '/studio/rig-renderer.js';
    const rigPreviewUrl = '/rig-preview.js';
    const { RigRenderer } = await import(rigRendererUrl);
    const { RigPreview } = await import(rigPreviewUrl);

    // 1. RigRenderer releases offscreen targets, maskLayouts, lastFrame on disposeMeshes, and calls forceContextLoss on dispose.
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.append(canvas);
    const rr = new RigRenderer(canvas);
    let lostCalled = 0;
    const origLose = rr.renderer.forceContextLoss?.bind(rr.renderer);
    rr.renderer.forceContextLoss = () => { lostCalled++; origLose?.(); };
    const bmp = await createImageBitmap(new ImageData(4, 4));
    let bmpClosed = 0;
    const origClose = bmp.close.bind(bmp);
    bmp.close = () => { bmpClosed++; origClose(); };
    rr.setTextures([64, 64], new Map([['l1', bmp]]), []);
    rr.renderFrame({
      drawables: [{
        id: 'l1',
        enabled: true,
        visible: true,
        opacity: 1,
        drawOrder: 0,
        blendMode: 'normal',
        doubleSided: true,
        multiplyColor: [1, 1, 1],
        screenColor: [0, 0, 0],
        positions: new Float32Array([0, 0, 64, 0, 0, 64, 64, 64]),
        uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
        indices: new Uint32Array([0, 1, 2, 2, 1, 3]),
      }],
    });
    const targetsBefore = rr.targets.size;
    rr.disposeMeshes();
    const afterDisposeMeshes = {
      targetsBefore,
      targetsAfter: rr.targets.size,
      meshesAfter: rr.meshes.size,
      texturesAfter: rr.textures.size,
      maskLayoutsAfter: rr.maskLayouts.size,
      lastFrameAfter: rr.lastFrame,
      bmpClosed,
    };
    rr.dispose();
    canvas.remove();

    // 2. RigPreview reuses its live WebGL2 canvas across DOM re-renders, stops when detached, and cleans up on dispose.
    const host = document.createElement('div');
    host.innerHTML = '<section><canvas width="120" height="120"></canvas><p data-rig-status></p></section>';
    document.body.append(host);
    const preview = new RigPreview('nine-axis');
    const folder = projectFolder;
    await preview.update(host.firstElementChild, folder);
    const liveCanvas = preview.canvas;
    const liveRenderer = preview.renderer;
    // Simulate workbench polling replacing panel DOM with a fresh <canvas>.
    host.innerHTML = '<section><canvas width="120" height="120"></canvas><p data-rig-status></p></section>';
    await preview.update(host.firstElementChild, folder);
    const reusedCanvas = host.querySelector('canvas') === liveCanvas && preview.renderer === liveRenderer;
    // Draw once while connected so targets are allocated, then detach and verify draw() halts & frees targets.
    preview.draw(performance.now());
    const previewTargetsConnected = preview.renderer.targets.size;
    host.remove();
    preview.draw(performance.now() + 16);
    const previewTargetsDetached = preview.renderer.targets.size;
    const rafAfterDetach = preview.raf;
    preview.dispose();
    const afterPreviewDispose = {
      reusedCanvas,
      previewTargetsConnected,
      previewTargetsDetached,
      rafAfterDetach,
      evaluatorAfter: preview.evaluator,
      rendererAfter: preview.renderer,
      canvasAfter: preview.canvas,
    };

    // 3. Partial-decode ImageBitmap leak guard on mid-flight texture failure.
    const origFetch = window.fetch.bind(window);
    const origCreateBitmap = window.createImageBitmap.bind(window);
    let partialCreated = 0;
    let partialClosed = 0;
    const host2 = document.createElement('div');
    host2.innerHTML = '<section><canvas width="80" height="80"></canvas><p data-rig-status></p></section>';
    document.body.append(host2);
    const failingPreview = new RigPreview('nine-axis');
    let texFetches = 0;
    let firstDecoded!: () => void;
    const firstDecodedReady = new Promise<void>(r => { firstDecoded = r; });
    window.createImageBitmap = async (...args: any[]) => {
      const b = await (origCreateBitmap as any)(...args);
      partialCreated++;
      const c = b.close.bind(b);
      b.close = () => { partialClosed++; c(); };
      firstDecoded();
      return b;
    };
    window.fetch = async (input: any, init?: any) => {
      const u = String(input);
      if (u.includes('/api/studio/rig/texture')) {
        texFetches++;
        if (texFetches > 1) {
          await firstDecodedReady;
          return new Response('fail', { status: 500 });
        }
      }
      return origFetch(input, init);
    };
    try {
      await failingPreview.update(host2.firstElementChild, folder);
      // Let any sibling in-flight createImageBitmap settle to verify closed-on-arrival too.
      await new Promise(r => setTimeout(r, 40));
    } finally {
      window.fetch = origFetch;
      window.createImageBitmap = origCreateBitmap;
      failingPreview.dispose();
      host2.remove();
    }

    return { afterDisposeMeshes, lostCalled, afterPreviewDispose, partialCreated, partialClosed };
  }, f.project);

  assert.ok(result.afterDisposeMeshes.targetsBefore >= 1);
  assert.equal(result.afterDisposeMeshes.targetsAfter, 0);
  assert.equal(result.afterDisposeMeshes.meshesAfter, 0);
  assert.equal(result.afterDisposeMeshes.texturesAfter, 0);
  assert.equal(result.afterDisposeMeshes.maskLayoutsAfter, 0);
  assert.equal(result.afterDisposeMeshes.lastFrameAfter, null);
  assert.equal(result.afterDisposeMeshes.bmpClosed, 1);
  assert.equal(result.lostCalled, 1);

  assert.equal(result.afterPreviewDispose.reusedCanvas, true);
  assert.ok(result.afterPreviewDispose.previewTargetsConnected >= 1);
  assert.equal(result.afterPreviewDispose.previewTargetsDetached, 0);
  assert.equal(result.afterPreviewDispose.rafAfterDetach, 0);
  assert.equal(result.afterPreviewDispose.evaluatorAfter, null);
  assert.equal(result.afterPreviewDispose.rendererAfter, null);
  assert.equal(result.afterPreviewDispose.canvasAfter, null);

  assert.ok(result.partialCreated >= 1, 'at least one bitmap decoded before sibling texture failed');
  assert.equal(result.partialClosed, result.partialCreated, 'every partially decoded ImageBitmap must be closed on error');
});

test('Studio lists both upstream groups on a mixed physics input', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t, { withPhysics: true });
  f.snapshot.parameters.parameters.push(
    { id: 'ParamBreath', min: 0, max: 1, default: 0 },
    { id: 'ParamShared', min: -1, max: 1, default: 0 },
  );
  const physics = f.snapshot.physics!;
  const [base] = physics.groups;
  const shared = { ...base.outputs[0], param: 'ParamShared', weight: 50 };
  physics.groups = [
    { ...base, id: 'breath', name: '呼吸', inputs: [{ ...base.inputs[0], param: 'ParamBreath' }], outputs: [shared] },
    { ...base, id: 'turn', name: '转头', outputs: [shared] },
    { ...base, id: 'ribbon', name: '飘带', inputs: [{ ...base.inputs[0], param: 'ParamShared' }] },
  ];
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=physics');
  await page.click('#physics-kind-filter [data-physics-kind="mixed"]');
  assert.equal(await page.locator('#physics-group').inputValue(), 'ribbon');
  assert.match(await page.locator('#physics-group-kind').textContent() ?? '', /混合/);
  const input = await page.locator('#physics-inputs').innerText();
  for (const label of ['ParamShared', '混合', '呼吸', '转头']) assert.ok(input.includes(label), input);
});

test('Studio reads hold and toggle from the snapshot and matches native geometry to the same solved input', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t, { withPhysics: true });
  f.snapshot.motions = { version: 1, kind: 'motions', motions: [
    { id: 'pose', name: 'Pose', role: 'trigger', source: 'sample', fadeIn: .32, fadeOut: .3 },
    { id: 'once', name: 'Once', role: 'trigger', source: 'sample', fadeIn: 0, fadeOut: .05 },
  ] };
  f.snapshot.animations = new Map([['sample', {
    Version: 3 as const, Meta: { Duration: .1, Fps: 30, Loop: false, AreBeziersRestricted: true, CurveCount: 1,
      TotalSegmentCount: 1, TotalPointCount: 2, UserDataCount: 0, TotalUserDataSize: 0 },
    Curves: [{ Target: 'Parameter' as const, Id: 'ParamBlush', Segments: [0, 0, 0, .1, 1] }],
  }]]);
  f.snapshot.vtube = { ...f.snapshot.vtube, ParameterSettings: [], Hotkeys: [
    { Action: 'TriggerAnimation', File: 'pose.motion3.json', StopsOnLastFrame: true },
    { Action: 'TriggerAnimation', File: 'once.motion3.json', StopsOnLastFrame: false },
  ] };
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  await page.waitForSelector('#moc3-open');
  await page.click('#motions-tab');
  const pose = page.locator('#rig-triggers [data-motion-id="pose"]');
  const once = page.locator('#rig-triggers [data-motion-id="once"]');
  assert.equal(await pose.getByRole('button').count(), 1);
  assert.equal(await once.getByRole('button').count(), 1);
  await pose.getByText('持续姿势').waitFor();
  await once.getByText('单次播放').waitFor();
  assert.match(await pose.locator('summary').innerText(), /0\.32s.*0\.3s/);
  await page.evaluate(() => {
    const root = window as any;
    root.fadeSamples = [];
    function record() {
      root.fadeSamples.push(root.studioDiagnostics().rig.params.ParamBlush);
      root.sampleId = requestAnimationFrame(record);
    }
    record();
  });
  await pose.getByRole('button', { name: 'Pose' }).click();
  await pose.getByText('保持中').waitFor();
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().rig.params.ParamBlush), 1);
  await pose.getByRole('button', { name: 'Pose' }).click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0);
  const samples: number[] = await page.evaluate(() => {
    const root = window as any;
    cancelAnimationFrame(root.sampleId);
    return root.fadeSamples;
  });
  const peak = samples.indexOf(1);
  assert.ok(peak > 0 && samples.slice(0, peak).some(x => x > 0 && x < 1), JSON.stringify(samples));
  assert.ok(samples.slice(peak).some(x => x > 0 && x < 1), JSON.stringify(samples));
  await pose.getByText('持续姿势').waitFor();
  await pose.getByRole('button', { name: 'Pose' }).click();
  await pose.getByText('保持中').waitFor();
  await once.getByRole('button', { name: 'Once' }).click();
  await pose.getByText('持续姿势').waitFor();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0);
  assert.equal(await once.getByRole('button', { name: 'Once' }).getAttribute('aria-pressed'), null);

  const native = await page.evaluate(async () => {
    const path = '/studio/moc3-compare.js';
    const { nativeFrame, physicsCopies } = await import(path);
    const output = (Id: string) => ({ Destination: { Id }, VertexIndex: 2, Type: 'X', Weight: 100, Scale: 1 });
    const links = physicsCopies({ PhysicsSettings: [{ Output: [output('A'), output('ParamBlendLink1')] }] }, new Set(['A']));
    const data = new Float32Array([1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, -.25, .125]);
    new Uint32Array(data.buffer)[10] = 2;
    const frame = nativeFrame({ origin: [32, 32], ppu: 64, drawables: [
      { id: 'mask', uvs: [0, 0], masks: ['other'], flags: 10 },
    ] }, data.buffer);
    const d = frame.drawables[0];
    return { links, xy: [...d.positions], visible: d.visible, opacity: d.opacity, mask: d.maskOpacity, blend: d.blendMode, clip: d.clip };
  });
  assert.deepEqual(native, { links: [['ParamBlendLink1', 'A']], xy: [16, 24], visible: false, opacity: 1, mask: 1,
    blend: 'multiply', clip: { by: ['other'], invert: true } });
  const invalid = await page.request.post(url + '/api/studio/moc3/open', { data: Buffer.from('invalid'),
    headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(invalid.status(), 400);
});

test('MOC3 input packet accepts large keyform tables and still bounds chunked uploads', async () => {
  const block = Buffer.alloc(1024 * 1024);
  const upload = (blocks: number) => ({
    headers: { 'content-type': 'application/octet-stream' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from('MO');
      yield Buffer.from('C3');
      for (let i = 0; i < blocks; i++) yield block;
    },
  });
  const packet = await readMoc(upload(82));
  assert.equal(packet.length, 82 * block.length + 8);
  assert.equal(packet.readUInt32LE(), packet.length - 4);
  assert.equal(packet.toString('ascii', 4, 8), 'MOC3');
  await assert.rejects(readMoc(upload(256)), /256 MiB/);
});

test('MOC3 comparison loads a folder, draws the matched frame in each mode and closes the Core session', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t);
  const folder = join(f.root, 'VTube Studio');
  await mkdir(folder);
  const library = join(folder, process.platform === 'win32' ? 'Live2DCubismCore.dll'
    : process.platform === 'darwin' ? 'Live2DCubismCore.bundle' : 'libLive2DCubismCore.so');
  await writeFile(library, 'test');
  const coreLocator = createCoreLocator(async file => file === library, async function* () {});
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json'), coreLocator });
  const pack = join(f.root, 'runtime');
  await mkdir(pack);
  await writeFile(join(pack, 'runtime.model3.json'), JSON.stringify({ FileReferences: {
    Moc: 'runtime.moc3', Textures: ['page.png'],
  } }));
  await writeFile(join(pack, 'runtime.moc3'), 'stub');
  await writeFile(join(pack, 'page.png'), await pngBytes('#00ff00'));
  // Keep the browser test independent of the optional, locally installed SDK.
  await page.route('**/api/studio/moc3/open', route => route.fulfill({ json: { session: 'stub', model: {
    canvas: [64, 64], origin: [32, 32], ppu: 64, params: f.snapshot.parameters.parameters.map(p => p.id),
    drawables: [{ id: 'part', flags: 4, textureId: 0, masks: [], uvs: [0, 0, 1, 0, .5, 1], indices: [0, 1, 2] }],
  } } }));
  const frame = new Float32Array([1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, -.5, -.5, .5, -.5, 0, .5]);
  new Uint32Array(frame.buffer)[10] = 1;
  await page.route('**/api/studio/moc3/frame', route => route.fulfill({ body: Buffer.from(frame.buffer) }));
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  await page.waitForSelector('#moc3-open');
  await page.click('#moc3-open');
  await page.waitForSelector('#settings-dialog[open] #settings-cubismCore');
  assert.ok(await page.locator('[data-scan="cubismCore"]').isVisible());
  await page.fill('#settings-cubismCore', folder);
  await page.click('[data-pick="cubismCore"]');
  await page.waitForSelector('#picker-dialog .picker-path');
  await page.click('#picker-dialog [data-choose]');
  const picker = page.waitForEvent('filechooser');
  await page.click('#settings-dialog .primary');
  await (await picker).setFiles(pack);
  const saved = await (await page.request.get(url + '/api/settings')).json();
  assert.equal(saved.cubismCore, library);
  await page.waitForSelector('#moc3-output', { state: 'visible' });
  await page.selectOption('#moc3-mode', 'overlay');
  await page.locator('#moc3-opacity').fill('100');
  await page.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#moc3-output')!;
    const [r, g, b] = canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    return r < 10 && g > 245 && b < 10;
  });
  await page.selectOption('#moc3-mode', 'diff');
  await page.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#moc3-output')!;
    return canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[0] === 0;
  });
  const close = page.waitForRequest('**/api/studio/moc3/close');
  await page.click('#moc3-close');
  assert.equal((await close).postDataJSON().session, 'stub');
  assert.ok(await page.locator('#moc3-output').isHidden());
  const next = page.waitForEvent('filechooser');
  await page.click('#moc3-open');
  await next;
  assert.ok(await page.locator('#settings-dialog').isHidden());
});

test('Studio plays inherited idle, toggles it independently and triggers and auditions clips on the live rig', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t, { withPhysics: true });
  const owner = 'nine-axis/step00_anim';
  const source = owner + '/animations/rest.motion3.json';
  const clip = (Id: string, value: number) => ({
    Version: 3 as const, Meta: { Duration: 5, Fps: 30, Loop: false, AreBeziersRestricted: true, CurveCount: 1,
      TotalSegmentCount: 1, TotalPointCount: 2, UserDataCount: 0, TotalUserDataSize: 0 },
    Curves: [{ Target: 'Parameter' as const, Id, Segments: [0, value, 0, 5, value] }],
  });
  const idle = clip('ParamBlush', 0.5);
  await mkdir(join(f.project, owner, 'animations'), { recursive: true });
  await writeFile(join(f.project, source), JSON.stringify(idle));
  f.snapshot.motions = { version: 1, kind: 'motions', motions: [
    { id: 'rest', source, role: 'idle', fadeIn: 0 },
    { id: 'hide', name: '隐藏徽章', source: 'hide', role: 'trigger', fadeIn: 0 },
  ] };
  f.snapshot.animations = new Map([[source, idle], ['hide', clip('ParamBadge', 1)]]);
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().rig.params.ParamBlush === 0.5);
  assert.ok(await page.isChecked('#effect-idle'));
  await page.click('#motions-tab');
  await page.waitForSelector('#motions-idle-list [data-motion-id="rest"]');
  // Individual idle track toggle can pause and resume a single idle track.
  const idleBox = page.locator('#motions-idle-list [data-motion-id="rest"] input[type="checkbox"]');
  assert.ok(await idleBox.isChecked());
  await idleBox.uncheck();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0);
  await idleBox.check();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0.5);
  await page.uncheck('#effect-idle');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0);
  await page.getByRole('button', { name: '隐藏徽章' }).click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.drawables
    .some((item: any) => item.id === 'badge-1' && !item.visible));
  const external = clip('ParamAngleX', 15);
  external.Curves.push(...clip('UnrelatedParameter', 1).Curves);
  // The metadata still describes a single curve. Audition the actual matched track
  // while the physics tab also supplies its manual inputs.
  await page.click('#physics-tab');
  await page.waitForFunction(() => (window as any).studioDiagnostics().physics.output.ParamHairSway === 0);
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().physics.groupKinds.hair), 'passive');
  assert.match(await page.locator('#physics-group-kind').textContent() ?? '', /无源/);
  assert.ok(await page.locator('#physics-kind-filter [data-physics-kind="passive"]').isVisible());
  await page.evaluate(doc => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([JSON.stringify(doc)], 'external.motion3.json'));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer }));
  }, external);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.rig.params.ParamAngleX === 15 && Math.abs(d.physics.output.ParamHairSway) > .01;
  });
  assert.equal(await page.evaluate(() => 'UnrelatedParameter' in (window as any).studioDiagnostics().rig.params), false);
  await page.click('#motions-tab');
  assert.equal(await page.locator('#rig-drop-trigger').textContent(), 'external.motion3.json');
  assert.deepEqual(JSON.parse(await readFile(join(f.project, f.stepDir, 'motions.json'), 'utf8')), f.snapshot.motions);
});

test('Studio expressions tab supports single/stack preview, preserves model baseline, and auditions dropped exp3', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t, { withPhysics: true });
  const owner = 'nine-axis/step00_exp';
  const source = owner + '/expressions/blush.exp3.json';
  const blushDoc = {
    Type: 'Live2D Expression' as const,
    FadeInTime: 0.25,
    FadeOutTime: 0.25,
    Parameters: [{ Id: 'ParamBlush', Value: 0.75, Blend: 'Add' as 'Add' | 'Overwrite' }],
  };
  const hideBadgeDoc = {
    Type: 'Live2D Expression' as const,
    FadeInTime: 0,
    FadeOutTime: 0,
    Parameters: [{ Id: 'ParamBadge', Value: 1, Blend: 'Overwrite' as 'Add' | 'Overwrite' }],
  };
  const idleDoc = {
    Version: 3 as const,
    Meta: {
      Duration: 1, Fps: 30, Loop: true, AreBeziersRestricted: true,
      CurveCount: 1, TotalSegmentCount: 1, TotalPointCount: 2, UserDataCount: 0, TotalUserDataSize: 0,
    },
    Curves: [{ Target: 'Parameter' as const, Id: 'ParamAngleX', Segments: [0, 5, 0, 1, 5] }],
  };
  await mkdir(join(f.project, owner, 'expressions'), { recursive: true });
  await writeFile(join(f.project, source), JSON.stringify(blushDoc));
  f.snapshot.motions = { version: 1, kind: 'motions', motions: [{ id: 'idle_head', role: 'idle', source: 'idle_head' }] };
  f.snapshot.animations = new Map([['idle_head', idleDoc]]);
  f.snapshot.expressions = {
    version: 1,
    kind: 'expressions',
    expressions: [
      { id: 'blush', name: '害羞', source, fadeIn: 0, fadeOut: 0 },
      { id: 'hide_badge', name: '隐藏徽章', source: 'hide_badge' },
    ],
  };
  f.snapshot.expressionDocs = new Map([[source, blushDoc], ['hide_badge', hideBadgeDoc]]);
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);

  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=rig');
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded === true, null, { timeout: 15_000 });

  // Establish a custom model-parameter baseline in 模型参数 first (ParamAngleX also has an active idle motion).
  await page.locator('[data-param-id="ParamBlush"] .axis-value-input').fill('0.2');
  await page.locator('[data-param-id="ParamBlush"] .axis-value-input').press('Enter');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.rig.params.ParamAngleX === 5 && Math.abs(d?.rig.params.ParamBlush - 0.2) < 1e-4;
  });

  // Switch to the dedicated 表情 workspace tab; baseline stays intact and is reported.
  await page.click('#expressions-tab');
  await page.waitForSelector('#expressions-workspace:not([hidden])');
  assert.match(await page.locator('#expressions-baseline').textContent() ?? '', /已手调 1 项模型参数/);

  // Toggle both expressions in parallel (default stack mode) on top of baseline.
  const blushBtn = page.getByRole('button', { name: '害羞' });
  const badgeBtn = page.getByRole('button', { name: '隐藏徽章' });
  await blushBtn.click();
  await badgeBtn.click();
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.rig.params.ParamAngleX === 5
      && Math.abs(d?.rig.params.ParamBlush - 0.95) < 1e-4
      && d?.rig.params.ParamBadge === 1;
  });
  assert.equal(await blushBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await badgeBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#expressions-active-count').textContent(), '2 项');
  // Card displays effective ref fade override (0s / 0s) rather than raw doc FadeInTime (0.25s).
  assert.match(await page.locator('#expressions-active-list').textContent() ?? '', /害羞0s \/ 0s/);

  // Switch back to 模型参数: ParamBlush keeps baseline 0.2 + chip-exp, while idle-animated ParamAngleX is NOT tagged as expression.
  await page.click('#rig-tab');
  assert.equal(await page.locator('#rig-param-ParamBlush').inputValue(), '0.2');
  assert.match(await page.locator('[data-param-id="ParamBlush"] .chip-exp').textContent() ?? '', /0\.95/);
  assert.equal(await page.locator('[data-param-id="ParamAngleX"] .chip-exp').isHidden(), true);

  // Resetting model parameters clears baseline (0.2 -> 0) without disabling active expressions (0 + 0.75 = 0.75).
  await page.click('#rig-pose-reset');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return Math.abs(d?.rig.params.ParamBlush - 0.75) < 1e-4 && d?.rig.params.ParamBadge === 1;
  });

  // Restore baseline ParamBlush = 0.2 and test single-preview mode + 清除表情.
  await page.locator('[data-param-id="ParamBlush"] .axis-value-input').fill('0.2');
  await page.locator('[data-param-id="ParamBlush"] .axis-value-input').press('Enter');
  await page.click('#expressions-tab');
  await page.click('[data-expression-mode="single"]');
  await blushBtn.click(); // clicking active turns it off
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return Math.abs(d?.rig.params.ParamBlush - 0.2) < 1e-4 && d?.rig.params.ParamBadge === 1;
  });
  await blushBtn.click(); // exclusive switch activates 害羞 and turns off 隐藏徽章
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return Math.abs(d?.rig.params.ParamBlush - 0.95) < 1e-4 && d?.rig.params.ParamBadge === 0;
  });
  assert.equal(await blushBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await badgeBtn.getAttribute('aria-pressed'), 'false');

  // Clear all expressions without resetting the 模型参数 baseline.
  await page.click('#expressions-reset');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.rig.params.ParamAngleX === 5
      && Math.abs(d?.rig.params.ParamBlush - 0.2) < 1e-4
      && d?.rig.params.ParamBadge === 0;
  });

  // Audition an external .exp3.json via drag-and-drop on top of idle+baseline without mutating disk files.
  const external = {
    Type: 'Live2D Expression',
    FadeInTime: 0,
    FadeOutTime: 0,
    Parameters: [
      { Id: 'ParamAngleX', Value: 12, Blend: 'Add' },
      { Id: 'UnknownParam', Value: 1, Blend: 'Add' },
    ],
  };
  await page.evaluate(doc => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([JSON.stringify(doc)], 'external.exp3.json'));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer }));
  }, external);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().rig.params.ParamAngleX === 17);
  assert.equal(await page.evaluate(() => 'UnknownParam' in (window as any).studioDiagnostics().rig.params), false);
  assert.equal(await page.locator('#rig-drop-expression').textContent(), 'external.exp3.json');
  assert.deepEqual(JSON.parse(await readFile(join(f.project, f.stepDir, 'expressions.json'), 'utf8')), f.snapshot.expressions);
});

test('Studio previews a chord on one clock, freezes physics, replays sampled results and releases only its own targets', async t => {
  const page = await openPage(t, { viewport: { width: 1060, height: 730 } });
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const f = await createCubismFixture(t, { withVTube: true, withPhysics: true });
  const chord = { Trigger1: 'G', Trigger2: 'N1' };
  f.snapshot.vtube!.Hotkeys = [
    { Action: 'TriggerAnimation', File: 'animations\\POSE.motion3.json', Triggers: chord,
      StopsOnLastFrame: true, FadeSecondsAmount: .1, DeactivateAfterKeyUp: true },
    { Action: 'ToggleExpression', File: 'smile.exp3.JSON', Triggers: chord, FadeSecondsAmount: .1 },
    { Action: 'RemoveAllExpressions', Triggers: { Trigger1: 'R' } },
    { Action: 'ToggleExpression', File: 'smile.exp3.json', Triggers: { Trigger1: 'T' },
      DeactivateAfterSeconds: true, DeactivateAfterSecondsAmount: .25 },
    { Action: 'TriggerAnimation', File: 'missing.motion3.json', Triggers: { Trigger1: 'M' } },
    { Action: 'ToggleExpression', File: 'smile.exp3.json', Triggers: { Trigger1: 'B' }, IsActive: false },
  ];
  f.snapshot.motions = { version: 1, kind: 'motions', motions: [
    { id: 'pose', name: 'Raise', role: 'trigger', source: 'source' },
  ] };
  f.snapshot.animations = new Map([['source', {
    Version: 3, Meta: { Duration: .15, Fps: 60, Loop: false, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'ParamAngleX', Segments: [0, 20, 0, .15, 20] }],
    UserData: [{ Time: .01, Value: 'marker' }],
  }]]);
  f.snapshot.expressions = { version: 1, kind: 'expressions', expressions: [
    { id: 'smile', name: 'Smile', source: 'smile' },
  ] };
  f.snapshot.expressionDocs = new Map([['smile', { Type: 'Live2D Expression', Parameters: [
    { Id: 'ParamBlush', Value: 1, Blend: 'Overwrite' },
  ] }]]);
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?folder=' + encodeURIComponent(f.project) + '&workspace=motions');
  await page.waitForSelector('#playback-pause', { timeout: 15_000 });
  await page.click('#playback-details summary');
  assert.match(await page.locator('#playback-notes').innerText(), /missing.motion3.json/);
  await page.selectOption('#playback-param', 'ParamBlush');
  await page.click('#playback-pause');
  await page.evaluate(() => {
    const w = window as any;
    w.markers = 0;
    document.addEventListener('astra:motion-event', () => w.markers++);
  });
  const sample = () => page.evaluate(() => {
    const d = (window as any).studioDiagnostics();
    return [d.rig.params.ParamAngleX, d.rig.params.ParamBlush, d.physics.output.ParamHairSway, (window as any).markers];
  });
  await page.keyboard.down('g');
  await page.keyboard.down('1');
  await page.keyboard.down('1');
  await page.click('#playback-next');
  await page.waitForFunction(() => (window as any).markers === 1);
  const first = await sample();
  assert.ok(Math.abs(first[1] - (1 - Math.cos(Math.PI / 6)) / 2) < 1e-6, String(first));
  assert.ok(Math.abs(first[0] - 20 * first[1]) < 1e-6);
  assert.match(await page.innerText('#playback-trace'), /Smile/);
  await page.click('#playback-next');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush > .2);
  const second = await sample();
  await page.click('#playback-prev');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush < .1);
  assert.deepEqual(await sample(), first);
  await page.click('#playback-next');
  assert.deepEqual(await sample(), second);
  await page.keyboard.up('1');
  await page.keyboard.up('g');
  await page.click('#playback-pause');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics().rig.params;
    return d.ParamAngleX === 0 && d.ParamBlush === 1;
  });
  await page.keyboard.press('r');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0);
  await page.keyboard.press('t');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush > .8);
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamBlush === 0);
  await page.keyboard.press('b');
  await page.locator('#layer-filter').press('t');
  assert.equal(await page.locator('#rig-expression-toggles button').getAttribute('aria-pressed'), 'false');
  await page.click('#rig-tab');
  assert.equal(await page.locator('#playback-debug').isVisible(), false);
  assert.deepEqual(errors, []);
});

test('Studio restores the current mapped input over idle after the trigger fades out', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await createCubismFixture(t, { withVTube: true });
  const motion = (value: number) => ({
    Version: 3 as const, Meta: { Duration: 1, Fps: 60, Loop: false, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter' as const, Id: 'ParamAngleX', Segments: [0, value, 0, 1, value] }],
  });
  f.snapshot.vtube!.Hotkeys = [{ Action: 'TriggerAnimation', File: 'turn.motion3.json',
    StopsOnLastFrame: true, FadeSecondsAmount: .12, Triggers: { Trigger1: 'J' } }];
  f.snapshot.motions = { version: 1, kind: 'motions', motions: [
    { id: 'idle', role: 'idle', source: 'idle', fadeIn: 0 },
    { id: 'turn', role: 'trigger', source: 'turn' },
  ] };
  f.snapshot.animations = new Map([['idle', motion(5)], ['turn', motion(-15)]]);
  await installLegacyFixture(f.project, f.stepDir, f.snapshot);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/studio?workspace=rig&folder=' + encodeURIComponent(f.project));
  const atAngle = (angle: number) => page.waitForFunction(a => (window as any).studioDiagnostics?.().rig.params.ParamAngleX === a,
    angle, { timeout: 12_000 });
  await atAngle(5);
  await page.click('#rig-signals > summary');
  await page.locator('#rig-signal-FaceAngleX').press('End');
  await atAngle(30);
  await page.click('#motions-tab');
  await page.click('#playback-details summary');
  await page.selectOption('#playback-param', 'ParamAngleX');
  await page.keyboard.press('j');
  await atAngle(-15);
  await page.waitForFunction(() => document.querySelector('#playback-trace')?.textContent?.includes('-15'));
  assert.deepEqual((await page.innerText('#playback-trace')).split('\n').slice(-3).map(line => Number(line.split('　').at(-1))),
    [5, 30, -15]);
  await page.keyboard.press('j');
  await atAngle(30);
});
