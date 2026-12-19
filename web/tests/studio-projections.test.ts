import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShadowVisibility, includeVisibleShadows, readShadowTable } from '../../.agents/skills/live2d-maker/shared/deformer/shadow-visibility.js';
import type { EvaluatedDrawable } from '../../.agents/skills/live2d-maker/shared/deformer/types.js';
import { projectionLayers, projectionOnlyEdit } from '../studio/projection-model.js';
import { presets, validateSettings } from '../studio/lighting-model.js';

test('Production shadow UUIDs resolve native layers and only shadow color edits preserve data maps', () => {
  const bindings = readShadowTable({ version: 3, shadows: [
    { shadowLayerUuid: 'abc-123', casterLayerUuids: ['CASTER'], receiverLayerUuids: ['receiver'] },
  ] });
  const baseline = [
    { id: 'n0', uuid: '{ABC-123}', visible: true, opacity: 255, blend: 'multiply', inheritAlpha: true, passThrough: null },
    { id: 'n1', uuid: 'caster', visible: true, opacity: 255, blend: 'normal', inheritAlpha: false, passThrough: null },
    { id: 'n2', uuid: 'receiver', visible: true, opacity: 255, blend: 'normal', inheritAlpha: false, passThrough: null },
  ];
  const resolved = projectionLayers(bindings, baseline)[0];
  assert.equal(resolved.layer?.id, 'n0'); assert.equal(resolved.casters[0].id, 'n1'); assert.equal(resolved.receivers[0].id, 'n2');
  const edited = baseline.map(l => ({ ...l }));
  edited[0].visible = false; edited[0].opacity = 100;
  assert.equal(projectionOnlyEdit(bindings, baseline, edited), true);
  edited[1].visible = false;
  assert.equal(projectionOnlyEdit(bindings, baseline, edited), false);
  edited[1].visible = true; edited[0].inheritAlpha = false;
  assert.equal(projectionOnlyEdit(bindings, baseline, edited), false);
  assert.equal(projectionOnlyEdit(null, baseline, edited), false);
  assert.equal(projectionLayers(bindings, [])[0].layer, undefined);
});
test('linked projection visibility uses both endpoints, their parents and the saved shadow toggle', () => {
  const bindings = {
    shadows: [{ shadowLayerUuid: 'shade', casterLayerUuids: ['hair-group'],
      receiverLayerUuids: ['skin', 'ear'], clipBaseLayerUuid: 'surface' }],
  };
  const layers = [
    { id: 'h', uuid: 'hair-group', group: true, visible: true },
    { id: 'lock', parentId: 'h', visible: true },
    { id: 's', uuid: 'surface', group: true, visible: true },
    { id: 'skin', parentId: 's', visible: true },
    { id: 'ear', parentId: 's', visible: true },
    { id: 'shade', parentId: 's', visible: true },
  ];
  const visibility = createShadowVisibility(layers, bindings);
  assert.deepEqual([...visibility.hidden()], []);
  assert.deepEqual([...visibility.hidden(id => id !== 'skin')], []);
  assert.deepEqual([...visibility.hidden(id => id === 'lock')], ['shade']);
  assert.deepEqual([...visibility.hidden(undefined, false)], ['shade']);
  layers[0].visible = false;
  assert.deepEqual([...createShadowVisibility(layers, bindings).hidden()], ['shade']);
  layers[0].visible = true;

  const face = new Map([['hair-group', false], ['lock', false], ['surface', true], ['skin', true], ['ear', true], ['shade', false]]);
  const shown = includeVisibleShadows(layers, bindings, face)!;
  assert.equal(shown.get('shade'), true, 'a preset preserves the own eye; the association controls drawing');
  const selected = layers.map(l => ({ ...l, visible: shown.get(l.uuid ?? l.id) }));
  assert.deepEqual([...createShadowVisibility(selected, bindings).hidden()], ['shade']);
  face.set('hair-group', true); face.set('lock', true);
  assert.equal(includeVisibleShadows(layers, bindings, face, new Map([['shade', false]]))?.get('shade'), false);
});

test('animated shadow receivers contribute only their live outlines and preserve a narrower authored clip', () => {
  const links = [{ shadowLayerUuid: 'shadow', casterLayerUuids: ['caster'], receiverLayerUuids: ['left', 'right'] }];
  const ids = ['caster', 'left', 'right', 'shadow'];
  const table = createShadowVisibility(ids.map(id => ({ id, visible: id !== 'right' })), { shadows: links });
  const drawables = ids.map((id): EvaluatedDrawable => ({
    id, visible: id !== 'left', enabled: true, opacity: 1, drawOrder: 0, blendMode: 'normal', doubleSided: true,
    textureRepeat: false, positions: new Float32Array(), uvs: new Float32Array(), indices: new Uint32Array(),
    multiplyColor: [1, 1, 1], screenColor: [0, 0, 0],
  }));
  const frame = { drawables, parameters: {} };
  const shadow = () => table.apply(frame).drawables[3];
  assert.deepEqual(shadow().clip?.by, ['right']);
  assert.equal(frame.drawables[3].clip, undefined);
  drawables[3].clip = { by: ['left', 'mask'] };
  assert.deepEqual(shadow().clip?.by, ['mask']);
  assert.deepEqual(drawables[3].clip.by, ['left', 'mask']);
  drawables[1].visible = true;
  assert.deepEqual(shadow().clip?.by, ['left', 'mask']);
  drawables[0].opacity = .25;
  drawables[0].opacityFades = new Map([[3, .25]]);
  assert.equal(shadow().opacity, .25, 'a fading caster dims the projection on an opaque receiver');
  drawables[3].clip = { by: ['left'] };
  drawables[1].opacityFades = new Map([[3, .25]]);
  assert.equal(shadow().opacity, 1, 'a shared switch is already applied by the clip');
  drawables[0].opacity = 0;
  assert.equal(shadow().visible, false);
});

test('Lighting blend has bounded endpoints and old recipes keep full MToon lighting', () => {
  assert.equal(validateSettings({}).lightingMix, 1);
  assert.equal(validateSettings({ lightingMix: 0 }).lightingMix, 0);
  assert.equal(validateSettings({ lightingMix: 1 }).lightingMix, 1);
  assert.throws(() => validateSettings({ lightingMix: 1.1 }), Error);
});
test('Built-in presets start with active lighting and distinct directional or color effects', () => {
  for (const preset of Object.values(presets)) {
    assert.deepEqual(validateSettings(preset.values), preset.values);
    assert.ok(preset.values.lightingMix > 0);
    assert.ok(preset.values.normalStrength > 0);
    assert.doesNotMatch(preset.label, /jianma/i);
  }
  assert.ok(presets.leftSoft.values.lightX < 0);
  assert.ok(presets.rightSoft.values.lightX > 0);
  assert.notEqual(presets.warm.values.lightColor, presets.cool.values.lightColor);
  assert.equal(presets.maskSoft.values.lightingMix, 0.55);
  assert.equal(presets.maskSoft.values.shadow, false);
});
