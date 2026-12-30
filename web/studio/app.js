import { bindLanguage, languagePicker, bindLabel, setText, translateElements, t } from '../i18n.js';
import { LightingStage, loadImage } from "./renderer.js";
import { ProjectSession, ProjectDiscovery, artifactResponse, consistentRead, revision } from './project-discovery.js';
import { imageFromBlob, deliveries, prepareDocument, readMaps, fallbackProject } from './project-document.js';
import { presentationPlan } from './presentation.js';
import { LayerPanel } from "./layer-panel.js";
import { SurfacePreview } from "./surface-preview.js";
import { normalizeLayerUuid, stateKey } from "./layer-model.js";
import { HeadVisibility, headVisibilityButtons } from "./head-visibility.js";
import { openDocument } from "./document-loader.js";
import { ProjectionPanel } from './projection-panel.js';
import { createShadowVisibility, includeVisibleShadows } from './deformer/shadow-visibility.js';
import { projectionLayers, projectionOnlyEdit } from './projection-model.js';
import { RigPanel } from './rig-panel.js';
import { PhysicsPanel } from './physics-panel.js';
import { MotionPanel } from './motion-panel.js';
import { buildDriveGraph } from './drive-graph.js';
import { CameraFocus, artworkFullBodyRect } from './camera-focus.js';
import { artworkHalfBodyRect } from './deformer/preview-frame.js';
import { validateVTube } from './deformer/index.js';
import { createSettings } from '../settings-dialog.js';
import { openCubismExport } from '../cubism-export-dialog.js';
import { pickServerPath } from '../server-picker.js';
import {
  defaults,
  presets,
  validateSettings,
  rendererVersion,
} from "./lighting-model.js";
const $ = (s) => document.querySelector(s);
let refreshPanels;
bindLanguage(() => {
  document.title = 'AstraLayering · ' + t('studio.title');
  $('#language-control').innerHTML = languagePicker();
  refreshPanels?.();
});

function projectStatus(key, error) {
  const status = $('#project-status');
  if (key) status.dataset.i18n = key;
  else delete status.dataset.i18n;
  status.textContent = key ? t(key) : error;
}
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const requested = new URLSearchParams(location.search);
const WORKSPACE_SPECS = Object.freeze({
  mask: { panel: '#projection-workspace', requiresRig: false, syncsRigControls: false },
  lighting: { panel: '#lighting-workspace', requiresRig: false, syncsRigControls: false },
  physics: { panel: '#physics-workspace', requiresRig: true, syncsRigControls: false, activatesRig: false },
  rig: { panel: '#rig-workspace', requiresRig: true, syncsRigControls: true, activatesRig: true },
  expressions: { panel: '#expressions-workspace', requiresRig: true, syncsRigControls: true, activatesRig: true },
  motions: { panel: '#motions-workspace', requiresRig: true, syncsRigControls: false, activatesRig: true },
  vtube: { panel: '#vtube-workspace', requiresRig: true, syncsRigControls: false, activatesRig: true },
});
const workspaces = Object.keys(WORKSPACE_SPECS);
const requestedWorkspace = requested.get('workspace');
const normalizeWorkspace = (value) =>
  ['nine-axis', 'head-nine-axis', 'body-nine-axis'].includes(value) ? 'rig' : value;
const normalizedWorkspace = normalizeWorkspace(requestedWorkspace);
const state = {
  settings: { ...presets.rightSoft.values },
  tool: "move",
  view: "auto",
  source: null,
  inputs: null,
  busy: false,
  layerBusy: false,
  projectOpening: false,
  waitingProject: null,
  generation: 0,
  workspace: workspaces.includes(normalizedWorkspace) ? normalizedWorkspace : 'lighting',
  lightingEnabled: true,
  shadowsEnabled: true,
};
let pageState = 'active';
const pageLifetime = new AbortController();
let surfaces, projections, rig, motionPreview, layers;
let projectionEditing = false;
let plan = presentationPlan({});
const headVisibility = new HeadVisibility();
const headVisibilityPanel = $('#head-visibility-panel');
const headVisibilityControls = $('#head-visibility-controls');
headVisibilityControls.innerHTML = headVisibilityButtons();
let appliedHeadVisibility = null;
let linkedHeadVisibility = requested.get('headVisibility');
function restoreHeadVisibility() {
  const applied = appliedHeadVisibility;
  appliedHeadVisibility = null;
  if (applied && applied.epoch === layers.epoch) layers.applyVisibilityMap(applied.saved);
}
function syncHeadVisibility() {
  const source = state.source;
  const ownsLayers = source && layers?.owner?.docId === source.docId;
  if (ownsLayers) {
    const activeStep = rigReady() ? rig.stepDir : null;
    const headStep = activeStep?.startsWith('nine-axis/') ? activeStep
      : source.project?.rigSteps?.find(step => step.startsWith('nine-axis/'));
    headVisibility.update(layers.layers, headStep, activeStep === headStep ? rig.snapshot : null);
  }
  const hasPresets = ownsLayers && headVisibility.presets.some(preset => preset.available);
  headVisibilityPanel.hidden = !hasPresets;
  const canToggle = !!(hasPresets && layers.editable && !state.busy && !state.layerBusy);
  if (canToggle && linkedHeadVisibility) {
    headVisibility.select(linkedHeadVisibility === 'all' ? null : linkedHeadVisibility);
    linkedHeadVisibility = null;
    const url = new URL(location.href);
    url.searchParams.delete('headVisibility');
    history.replaceState(null, '', url);
  }
  headVisibility.syncButtons(headVisibilityControls, canToggle, id => {
    if (headVisibility.toggle(id)) syncHeadVisibility();
  });
  if (!canToggle) return;
  const id = headVisibility.activeId;
  if (!id) {
    if (appliedHeadVisibility) restoreHeadVisibility();
  } else if (appliedHeadVisibility?.id !== id || appliedHeadVisibility.rows !== layers.layers || appliedHeadVisibility.snapshot !== rig.snapshot ||
      appliedHeadVisibility.bindings !== state.source?.shadowBindings) {
    const saved = layers.captureVisibilityMap();
    for (const [uuid, visible] of appliedHeadVisibility?.saved ?? []) saved.set(uuid, visible);
    const bindings = state.source?.shadowBindings;
    const map = includeVisibleShadows(layers.layers, bindings, headVisibility.visibilityMap(saved), saved);
    appliedHeadVisibility = { id, saved, bindings, epoch: layers.epoch, rows: layers.layers, snapshot: rig.snapshot };
    if (map) layers.applyVisibilityMap(map);
  }
  if (rigReady()) {
    rig.refreshLocks();
    rig.syncControlValues();
  }
}
function toast(message) {
  if (pageState !== 'active') return;
  $("#toast").textContent = message;
  $("#toast").classList.add("visible");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $("#toast").classList.remove("visible"), 5500);
}
async function get(url, signal = pageLifetime.signal) {
  const r = await fetch(url, { signal });
  const data = await r.json();
  if (!r.ok) throw Object.assign(Error(data.error || r.statusText), { status: r.status });
  return data;
}
async function blob(url) {
  const r = await fetch(url, { signal: pageLifetime.signal });
  if (!r.ok) throw Error(t('studioView.readFailed', { status: r.status }));
  return r.blob();
}
// UI units are separate from renderer units. One world unit = half canvas height.
const sliders = {
  lightingMix: ['light.mix', 0, 100, 1, '%', 'light.base', 'light.lighting', v => v * 100, v => v / 100, 'light.mixHint'],
  lightX: [
    'light.horizontal',
    -300,
    300,
    1,
    "%",
    'controls.left',
    'controls.right',
    (v) => v * 50,
    (v) => v / 50,
    'light.centerHint',
  ],
  lightY: [
    'light.vertical',
    -300,
    300,
    1,
    "%",
    'light.down',
    'controls.up',
    (v) => v * 50,
    (v) => v / 50,
    'light.centerHint',
  ],
  lightZ: [
    'light.depth',
    -200,
    400,
    1,
    "%",
    'light.behind',
    'light.front',
    (v) => v * 50,
    (v) => v / 50,
    'light.depthHint',
  ],
  ambient: [
    'light.ambient',
    0,
    70,
    1,
    "%",
    'light.dark',
    'light.bright',
    (v) => v * 100,
    (v) => v / 100,
    'light.ambientHint',
  ],
  toony: [
    'light.edge',
    0,
    100,
    1,
    "%",
    'light.soft',
    'light.hard',
    (v) => (v / 0.99) * 100,
    (v) => v * 0.0099,
    'light.edgeHint',
  ],
  shift: [
    'light.litArea',
    0,
    100,
    1,
    "%",
    'light.less',
    'light.more',
    (v) => ((v + 0.9) / 1.8) * 100,
    (v) => v * 0.018 - 0.9,
    'light.litHint',
  ],
  depthScale: [
    'light.thickness',
    0,
    75,
    1,
    "%",
    'light.flat',
    'light.thick',
    (v) => v * 50,
    (v) => v / 50,
    'light.thicknessHint',
  ],
  shadowStrength: [
    'light.strength',
    0,
    100,
    1,
    "%",
    'light.faint',
    'light.dense',
    (v) => v * 100,
    (v) => v / 100,
    'light.strengthHint',
  ],
  shadowSoftness: [
    'light.softness',
    0,
    100,
    1,
    "%",
    'light.sharp',
    'light.soft',
    (v) => ((v - 1) / 7) * 100,
    (v) => 1 + v * 0.07,
    'light.softHint',
  ],
  normalStrength: [
    'light.relief',
    0,
    200,
    1,
    "%",
    'light.flat',
    'light.strong',
    (v) => v * 100,
    (v) => v / 100,
    'light.reliefHint',
  ],
};
function slider(key) {
  const [label, min, max, step, unit, left, right, , , title] = sliders[key];
  return `<div class="slider" data-i18n-title="${title}">
    <div class="slider-head"><label for="${key}" data-i18n="${label}"></label>
      <label class="slider-number"><input type="number" id="number-${key}" data-number="${key}" min="${min}" max="${max}" step="${step}"><span>${unit}</span></label>
    </div>
    <div class="range-wrap"><input id="${key}" data-setting="${key}" type="range" min="${min}" max="${max}" step="${step}" data-i18n-aria="${label}">
      ${min < 0 ? `<i class="zero-mark" style="--zero:${(-min / (max - min)) * 100}%" data-i18n-title="${key === 'lightZ' ? 'light.plane' : 'light.center'}"></i>` : ''}
    </div>
    <div class="range-ends"><span data-i18n="${left}"></span>${key === 'lightZ' ? '<span data-i18n="light.planeZero"></span>' : ''}<span data-i18n="${right}"></span></div>
  </div>`;
}
$("#position-controls").innerHTML = ["lightX", "lightY", "lightZ"]
  .map(slider)
  .join("");
$("#main-controls").innerHTML = ["lightingMix", "ambient", "toony", "shift"]
  .map(slider)
  .join("");
$("#shadow-controls").innerHTML = ["shadowStrength", "shadowSoftness"]
  .map(slider)
  .join("");
$("#map-controls").innerHTML = ["normalStrength", "depthScale"]
  .map(slider)
  .join("");
translateElements($('#lighting-workspace'));
for (const [key, [label]] of Object.entries(sliders)) {
  const field = $('#number-' + key);
  bindLabel(field, () => field.setAttribute('aria-label', t(label) + t('light.value')));
}
for (const [key, preset] of Object.entries(presets)) {
  const option = new Option('', key);
  bindLabel(option, () => { option.textContent = preset.label; });
  $('#preset').append(option);
}
const customPreset = new Option('', 'custom');
customPreset.disabled = true;
setText(customPreset, 'light.custom');
$('#preset').append(customPreset);
$("#preset").value = "rightSoft";
let stage;
try {
  stage = new LightingStage($("#stage"));
} catch (e) {
  $("#empty-state").textContent = t('studioView.webgl') + e.message;
  throw e;
}
$("#stage").addEventListener("studio-error", (e) => toast(e.detail));
let studioFrame, studioDirty = false;
function wakeStudio() {
  if (pageState !== 'active') return;
  studioFrame ??= requestAnimationFrame(updateStudio);
}
function requestStudioDraw() {
  studioDirty = true;
  wakeStudio();
}
function updateStudio(time) {
  studioFrame = undefined;
  const playback = motionsPanel.debug;
  const dt = playback.tick(time);
  const posed = dt !== null && rig.tickCustomMouse(time, dt);
  if (resolvePresentation().backend !== plan.backend) sync();
  physics.syncEnabled();
  const moved = cameraFocus.tick(time);
  const animated = dt !== null && rig.tickMotions(time, dt);
  const simulated = dt !== null && physics.tick(time, dt);
  // Show the mapped inputs and this frame's solved outputs together.
  const spec = WORKSPACE_SPECS[state.workspace];
  if (posed || ((animated || simulated) && rig.inspecting && spec?.syncsRigControls)) rig.syncControlValues();
  if ((studioDirty || animated || simulated) && state.workspace === 'motions') motionsPanel.sync();
  if (studioDirty || posed || moved || animated || simulated) stage.render();
  studioDirty = false;
  if (cameraFocus.moving || playback.pending || (playback.live && (rig.customMousePending || physics.ticking || animated))) wakeStudio();
}
const cameraFocus = new CameraFocus(stage, $('#framing'), $('#fit'), requestStudioDraw);
function overlay() {
  const active =
    plan.lightTool && plan.lit && state.tool === 'light' && !state.busy;
  $("#light-overlay").hidden = !active;
  if (!active) return;
  const b = $("#stage").getBoundingClientRect();
  const [x, y] = stage.worldToScreen(
      state.settings.lightX,
      state.settings.lightY,
    ),
    [cx, cy] = stage.worldToScreen(0, 0);
  const px = Math.max(38, Math.min(b.width - 38, x)),
    py = Math.max(30, Math.min(b.height - 70, y));
  const outside = Math.abs(px - x) > 1 || Math.abs(py - y) > 1;
  const h = $("#light-handle");
  h.style.left = px + "px";
  h.style.top = py + "px";
  h.classList.toggle("behind", state.settings.lightZ < 0);
  h.dataset.outside = String(outside);
  h.classList.toggle("edge-right", px > b.width - 90);
  h.classList.toggle("edge-left", px < 90);
  $("#light-label").textContent =
    `${outside ? t('studioView.outside') : ""}${state.settings.lightZ < 0 ? t('studioView.backSide') : t('studioView.frontSide')} ${Math.round(Math.abs(state.settings.lightZ) * 50)}%`;
  const line = $("#light-line line"),
    origin = $("#light-line circle");
  for (const [k, v] of Object.entries({ x1: cx, y1: cy, x2: px, y2: py }))
    line.setAttribute(k, v);
  origin.setAttribute("cx", cx);
  origin.setAttribute("cy", cy);
}
stage.onRender = () => {
  overlay();
  $("#zoom").textContent = Math.round(stage.viewScale() * 100) + "%";
};
function sync(labelsOnly = false) {
  if (pageState !== 'active') return;
  syncMotionPreview();
  if (!labelsOnly) for (const [k, spec] of Object.entries(sliders)) {
    const value = spec[7](state.settings[k]);
    $("#" + k).value = value;
    $("#number-" + k).value = Number(value.toFixed(1));
    $("#" + k).style.setProperty(
      "--fill",
      `${((value - spec[1]) / (spec[2] - spec[1])) * 100}%`,
    );
  }
  $("#shade").value = state.settings.shade;
  $("#lightColor").value = state.settings.lightColor;
  $("#background").value = state.settings.background;
  $("#normal-y").value = state.settings.normalY;
  $("#shadow").checked = state.settings.shadow;
  $('#show-shading').checked = plan.channel === 'shading';
  const lighting = state.workspace === 'lighting';
  const hasNormal = !!state.source?.normal,
    hasDepth = !!state.source?.depth;
  $('#effect-lighting').checked = plan.lit;
  $('#effect-lighting').disabled = !hasNormal || state.busy || state.layerBusy;
  $("#lighting-controls").disabled = !plan.lit || state.busy;
  const project = state.source?.project || state.waitingProject;
  $("#lighting-status").hidden = hasNormal && !project?.previewDraft;
  $("#lighting-status").textContent = hasNormal && project?.previewDraft
    ? project.previewReview === 'awaiting-publication' ? t('studioView.publication') : t('studioView.review')
    : project
    ? project.mapsStale ? t('studioView.stale') : project.files?.normal.available
      ? t('studioView.paused')
      : t('studioView.needNormal')
    : t('controls.bindNormal');
  $("#lighting-status").title = project?.previewDraft ? project.previewReviewReason : '';
  $("#depth-status-hint").textContent = project
    ? project.files?.depth.available
      ? t('studioView.pausedShadow')
      : t('studioView.needDepth')
    : t('controls.bindDepth');
  $("#shadow").disabled = !hasDepth;
  $("#shadow-controls").disabled = !hasDepth || !state.settings.shadow;
  $("#depthScale").disabled = $("#number-depthScale").disabled =
    !hasDepth || !plan.lit || state.busy;
  $("#depth-status-hint").hidden = hasDepth;
  for (const k of ["normalStrength", "number-normalStrength", "normal-y"])
    $("#" + k).disabled = !hasNormal || !(plan.lit || plan.channel === "normal") || state.busy;
  const lightToggle = $('[data-tool="light"]');
  lightToggle.disabled = !plan.lightTool || state.busy;
  lightToggle.hidden = !lighting;
  lightToggle.classList.toggle("active", state.tool === "light");
  lightToggle.setAttribute("aria-pressed", String(state.tool === "light"));
  $("#interaction-divider").hidden = !lighting;
  $('#views').hidden = false;
  $('#show-shading').disabled = !hasNormal || !state.lightingEnabled || state.busy;
  for (const [id, spec] of Object.entries(WORKSPACE_SPECS)) {
    const panel = $(spec.panel);
    if (panel) panel.hidden = state.workspace !== id;
  }
  syncHeadVisibility();
  syncPreviewEffects();
  motionsPanel?.debug.configure(state.workspace === 'motions' || state.workspace === 'expressions');
  if (state.workspace === 'motions') motionsPanel?.sync();
  const backendLabel = { rig: t('studioView.mesh'), static: t('studioView.composite'), surface: t('controls.surface') };
  $('#engine').textContent = backendLabel[plan.backend] + (plan.lit ? t('studioView.lit') : '');
  for (const button of document.querySelectorAll('[data-workspace]')) {
    const selected = button.dataset.workspace === state.workspace;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', selected);
    button.disabled = state.busy || state.layerBusy;
  }
  projections?.render();
  $("#zoom").textContent = Math.round(stage.viewScale() * 100) + "%";
  for (const el of document.querySelectorAll("[data-view]")) {
    const view = el.dataset.view;
    el.disabled = !state.source || (view !== 'auto' && !plan.channels[view]);
    el.classList.toggle("active", view === state.view);
    el.setAttribute('aria-pressed', String(view === state.view));
  }
  cameraFocus.syncButtons();
  $("#refresh-project").disabled = $("#export-project").disabled = $("#retry-project").disabled =
    state.busy || state.layerBusy;
  for (const el of document.querySelectorAll('#open-task, [data-open-task], #project-base-choose, #project-base-reset'))
    el.disabled = state.busy || state.layerBusy;
  $(".layer-panel").inert = state.projectOpening || !!(surfaces?.fetchController || surfaces?.active);
  $('#surface-prepare').disabled = !!(surfaces?.fetchController || surfaces?.active || state.busy || state.layerBusy ||
    !hasNormal || !hasDepth || !layers.session || layers.framePending || layers.hasLayerChanges);

  overlay();
}
function apply(custom = false) {
  state.settings = validateSettings(state.settings);
  stage.apply(state.settings);
  if (custom) $("#preset").value = "custom";
  sync();
}
let frame = 0;
function schedule() {
  if (pageState === 'active' && !frame)
    frame = requestAnimationFrame(() => {
      frame = 0;
      apply(true);
    });
}
for (const el of document.querySelectorAll("[data-setting],[data-number]")) {
  const key = el.dataset.setting || el.dataset.number,
    spec = sliders[key];
  el.addEventListener(el.dataset.number ? "change" : "input", () => {
    if (el.value === "" || !Number.isFinite(el.valueAsNumber)) {
      sync();
      return;
    }
    state.settings[key] = spec[8](
      Math.max(spec[1], Math.min(spec[2], el.valueAsNumber)),
    );
    schedule();
  });
}
for (const k of ["shade", "background", "lightColor"])
  $("#" + k).oninput = (e) => {
    state.settings[k] = e.target.value;
    schedule();
  };
$("#normal-y").onchange = (e) => {
  state.settings.normalY = Number(e.target.value);
  apply(true);
  if (surfaces.active) surfaces.schedule();
};
$("#shadow").onchange = (e) => {
  state.settings.shadow = e.target.checked;
  apply(true);
};
function initialPreset(source) {
  return source?.project?.previewMode === 'mixed' ? 'maskSoft' : 'rightSoft';
}
function applyPreset(key) {
  $("#preset").value = key;
  state.settings = { ...presets[key].values };
  apply();
}
$("#preset").onchange = (e) => {
  applyPreset(e.target.value);
};
$("#reset").onclick = () => {
  applyPreset(initialPreset(state.source));
};
const positions = {
  left: [-2.8, 0.5, 1],
  front: [0, 0.4, 3],
  right: [2.8, 0.5, 1],
  top: [0.4, 2.8, 0.8],
};
for (const el of document.querySelectorAll("[data-position]"))
  el.onclick = () => {
    [state.settings.lightX, state.settings.lightY, state.settings.lightZ] =
      positions[el.dataset.position];
    apply(true);
  };
function selectView(view) {
  state.view = view;
  if (state.tool === "light" && !["lit", "split", "shading"].includes(view)) selectTool("move");
  sync();
  stage.render();
}
$("#views").onclick = (e) => {
  const el = e.target.closest("[data-view]");
  if (el && !el.disabled) selectView(el.dataset.view);
};
$('#show-shading').onchange = e => selectView(e.target.checked ? 'shading' : 'lit');
function selectTool(tool) {
  if (tool === 'light' && (state.workspace !== 'lighting' || !state.lightingEnabled)) tool = 'move';
  pointer = null;
  if (rig?.physics) rig.physics.preview.drag = null;
  state.tool = tool;
  if (tool === 'light' && !['lit', 'split', 'shading'].includes(state.view)) state.view = 'lit';
  const lightToggle = $('[data-tool="light"]');
  lightToggle.classList.toggle("active", tool === "light");
  lightToggle.setAttribute("aria-pressed", String(tool === "light"));
  $("#stage").classList.toggle("light", tool === "light");
  overlay();
}
$('[data-tool="light"]').onclick = (e) => {
  const el = e.currentTarget;
  if (!el.disabled) { selectTool(state.tool === "light" ? "move" : "light"); sync(); stage.render(); }
};
let pointer;
let spacePan = false;
window.addEventListener('keydown', e => {
  if (e.code !== 'Space' || !physics.preview.enabled ||
    (!$('#stage').matches(':hover') && e.target.closest?.('input,button,select,textarea,summary,[contenteditable]'))) return;
  e.preventDefault();
  spacePan = true;
});
window.addEventListener('keyup', e => { if (e.code === 'Space') spacePan = false; });
window.addEventListener('blur', () => {
  spacePan = false;
  pointer = null;
  physics.preview.drag = null;
});
$('#stage').addEventListener('contextmenu', e => {
  if (physics.preview.enabled) e.preventDefault();
});
function placeLight(e) {
  const b = $("#stage").getBoundingClientRect(),
    [x, y] = stage.screenToWorld(e.clientX - b.x, e.clientY - b.y);
  state.settings.lightX = Math.max(-6, Math.min(6, x));
  state.settings.lightY = Math.max(-6, Math.min(6, y));
  schedule();
}
for (const el of [$("#stage"), $("#light-handle")]) {
  el.onpointerdown = (e) => {
    if (state.busy || !state.source || pointer) return;
    const driving = !spacePan && el.id === 'stage' && physics.preview.begin(e);
    if (!driving && e.button !== 0) return;
    if (!driving && state.tool !== "light") cameraFocus.interrupt(true);
    pointer = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      pan: [...stage.pan],
      tool: driving ? 'physics' : state.tool,
    };
    el.setPointerCapture(e.pointerId);
    // A click in light mode places the actual XY projection at the pointer.
    if (state.tool === "light") placeLight(e);
  };
  el.onpointermove = (e) => {
    if (!pointer || pointer.id !== e.pointerId) return;
    if (pointer.tool === 'physics') physics.preview.move(e);
    else if (pointer.tool === "light") placeLight(e);
    else {
      const b = $("#stage").getBoundingClientRect(),
        s = (stage.camera.top - stage.camera.bottom) / b.height;
      stage.pan = [
        pointer.pan[0] - (e.clientX - pointer.x) * s,
        pointer.pan[1] + (e.clientY - pointer.y) * s,
      ];
      requestStudioDraw();
    }
  };
  el.onpointerup =
    el.onpointercancel =
    el.onlostpointercapture =
      e => {
        if (pointer?.id !== e.pointerId) return;
        if (pointer.tool === 'physics') physics.preview.release(e.type === 'pointerup');
        pointer = null;
      };
}
$("#light-handle").onkeydown = (e) => {
  const step = e.shiftKey ? 0.2 : 0.02,
    s = state.settings;
  if (e.key === "ArrowLeft") s.lightX -= step;
  else if (e.key === "ArrowRight") s.lightX += step;
  else if (e.key === "ArrowUp") s.lightY += step;
  else if (e.key === "ArrowDown") s.lightY -= step;
  else if (e.key === "PageUp") s.lightZ += step;
  else if (e.key === "PageDown") s.lightZ -= step;
  else return;
  e.preventDefault();
  s.lightX = Math.max(-6, Math.min(6, s.lightX));
  s.lightY = Math.max(-6, Math.min(6, s.lightY));
  s.lightZ = Math.max(-4, Math.min(8, s.lightZ));
  apply(true);
};
$("#drop-zone").addEventListener(
  "wheel",
  (e) => {
    if (!state.source || state.busy) return;
    e.preventDefault();
    if (state.tool === "light" && e.altKey) {
      state.settings.lightZ = Math.max(
        -4,
        Math.min(8, state.settings.lightZ - e.deltaY * 0.005),
      );
      schedule();
    } else {
      cameraFocus.interrupt(true);
      stage.zoom = Math.max(
        0.25,
        Math.min(40, stage.zoom * Math.exp(-e.deltaY * 0.001)),
      );
      requestStudioDraw();
    }
  },
  { passive: false },
);
$("#framing").onclick = (e) => {
  const button = e.target.closest("[data-framing]");
  if (button && !button.disabled) cameraFocus.select(button.dataset.framing);
};
$("#fit").onclick = () => cameraFocus.fit();
layers = new LayerPanel({
  error: toast,
  gpu: () => plan.backend === 'rig' ? rig?.view : null,
  canEdit: () => plan.colorLayers && !surfaces?.active,
  manualEdit() {
    if (appliedHeadVisibility) {
      headVisibility.select(null);
      appliedHeadVisibility = null;
      syncHeadVisibility();
    }
  },
  rendered() {
    rig?.updateLayers();
    if (rig) syncPreviewEffects();
    syncHeadVisibility();
    projections?.render();
  },
  busy(value) {
    state.layerBusy = value;
    sync();
  },
  changed(owner, rows) {
    if (state.source?.docId !== owner.docId) return;
    state.source.layers = rows;
    state.source.nativeBaseline ??= rows.map(l => ({ ...l }));
    showSource();
  },
  async composite(owner, data, color, signal) {
    const source = state.source;
    if (source?.docId !== owner.docId) return false;
    const frameColor = data.baseline ? source.originalColor : color;
    const colorImage = await imageFromBlob(frameColor);
    if (signal.aborted || state.source !== source || layers.owner !== owner || layers.isLivePreview || layers.hasLayerChanges) return false;
    const key = data.baseline ? 'baseline' : stateKey(data.layers);
    const valid = data.baseline || projectionOnlyEdit(source.shadowBindings, source.nativeBaseline, data.layers);
    const maps = source.mapBindings.get(key) ?? (valid && source.mapBindings.get('baseline')) ?? {};
    const frame = { ...source, color: frameColor, layerKey: key, layers: data.layers,
      normal: maps.normal, depth: maps.depth };
    // Use the baseline decoded by the current delivery. A map may have arrived
    // while Krita's composite was being decoded.
    const images = { color: colorImage, normal: maps.normal && maps.normalImage, depth: maps.depth && maps.depthImage };
    install(frame, images, { reset: false });
    if (!maps.normal) selectTool("move");
    return true;
  },
});
let baseImages, shadowPreview, shadowRequest, shadowFailure;

function rigReady() {
  const source = state.source;
  return !!(source?.project?.folder && rig?.snapshot && rig.docId === source.docId);
}

// Select the pixels from installed geometry, the active workspace/pose, and explicit view intent.
function meshCandidate() {
  if (!rigReady()) return null;
  if (WORKSPACE_SPECS[state.workspace]?.requiresRig
    || rig.customMouseFollow || rig.animating || rig.hasPose || physics.wantsMesh) {
    return 'rig';
  }
  return null;
}

function resolvePresentation() {
  return presentationPlan({ view: state.view, workspace: state.workspace, lighting: state.lightingEnabled,
    normal: !!state.source?.normal, depth: !!state.source?.depth, surface: surfaces?.active, motion: meshCandidate() });
}

function syncMotionPreview() {
  if (!rig) return;
  const source = state.source;
  const ready = rigReady();

  const previous = plan;
  plan = resolvePresentation();
  motionPreview = plan.mesh ? 'rig' : null;
  stage.presentation = { backend: plan.backend, draw: presentRig };
  if (stage.mode !== plan.channel || stage.lightingEnabled !== plan.lit) {
    stage.lightingEnabled = plan.lit;
    stage.setMode(plan.channel, false);
    requestStudioDraw();
  }
  $('#split-line').hidden = plan.channel !== 'split';

  const inPhysics = state.workspace === 'physics';
  rig.activate(!!WORKSPACE_SPECS[state.workspace]?.activatesRig, !!motionPreview);
  physics.setPresentation(
    plan.backend === 'rig',
    inPhysics,
    ready && plan.backend === 'static' && ['auto', 'color'].includes(state.view),
  );
  $('#nine-axis-view').hidden = !motionPreview;

  cameraFocus.configure(source?.docId, stage.source ? {
    half: () => ready ? rig.focusRect('half') : artworkHalfBodyRect(stage.source),
    full: () => ready ? rig.focusRect('full') : artworkFullBodyRect(stage.source),
  } : {}, plan.mesh);
  const follow = $('#effect-nine-axis');
  const canFollow = rig.mouseMap.size > 0 || rig.hasNineAxisPreset;
  follow.disabled = inPhysics || !ready || !canFollow;
  follow.title = inPhysics
    ? t('studioView.physicsHint')
    : rig.mouseMap.size ? t('studioView.followHint')
    : canFollow ? t('studioView.enableHint') : t('studioView.bindHint');
  rig.syncMouseMapUI();
  if (previous.backend !== plan.backend || previous.colorLayers !== plan.colorLayers) {
    layers.onPreviewModeChanged();
    requestStudioDraw();
  }
}
function syncPreviewEffects() {
  const source = state.source;
  const shadows = $('#effect-shadows'), follow = $('#effect-nine-axis');
  const bound = projectionLayers(source?.shadowBindings, layers.frameLayers).filter(item => item.layer);
  const suppressed = createShadowVisibility(layers.frameLayers, source?.shadowBindings).hidden(undefined, state.shadowsEnabled);
  rig?.setProjectionState(source?.shadowBindings, state.shadowsEnabled);
  const baked = bound.some(item => item.layer.visible);
  const native = !!layers.session && layers.owner?.docId === source?.docId && !!bound.length;
  const gpuShadows = plan.backend === 'rig' && bound.length > 0;
  const available = plan.colorLayers && (gpuShadows || (plan.backend === 'static' && native));
  const checked = plan.colorLayers && (available ? state.shadowsEnabled :
    plan.backend === 'surface' ? state.shadowsEnabled && baked : plan.backend === 'static' && baked);
  const failed = plan.backend === 'static' && shadowFailure && shadowFailure.source === source &&
    shadowFailure.revision === layers.ackRevision && shadowFailure.session === layers.session;
  const pending = !!(available && plan.backend === 'static' && !shadowPreview && !failed &&
    bound.some(({ layer }) => layer.visible && suppressed.has(normalizeLayerUuid(layer.uuid))));
  projectionEditing = plan.colorLayers && (state.shadowsEnabled || !available || failed);
  shadows.disabled = !available || state.busy || state.layerBusy || !!surfaces?.fetchController;
  shadows.checked = failed ? !shadowPreview && baked : checked;
  shadows.indeterminate = pending;
  shadows.title = failed ? t('studioView.retryShadow') : pending ? t('studioView.loadingShadow') :
    !available && baked && plan.backend === 'static' ? t('studioView.baked') : '';
  const hidden = new Set(plan.backend === 'static' ? shadowPreview?.hidden : []);
  if (!state.shadowsEnabled && (plan.mesh || plan.backend === 'surface')) {
    for (const item of bound) hidden.add(normalizeLayerUuid(item.layer.uuid));
  }
  layers.hiddenByEffect = hidden;
  const gpu = layers.gpu;
  $('#gpu-blends').textContent = gpu?.blendWarnings?.length ? t('studioView.gpu') + gpu.blendWarnings.join(t('common.separator')) : '';
  follow.checked = state.workspace !== 'physics' && rig.customMouseFollow;
  if (rig && !state.busy && !state.layerBusy && !surfaces?.active) void updateShadowPreview(suppressed);
}
function redrawStatic(images) {
  const zoom = stage.zoom, pan = [...stage.pan];
  stage.load(images);
  stage.zoom = zoom; stage.pan = pan;
  cameraFocus.refit();
  stage.render();
}
async function updateShadowPreview(suppressed) {
  const source = state.source;
  const posed = () => plan.backend !== 'static';
  if (pageState !== 'active' || !source || !baseImages || posed()) return;
  const { session, ackRevision: revision } = layers;
  if (layers.framePending) return;
  const hidden = new Set(session ? layers.frameLayers
    .filter(layer => layer.visible && suppressed.has(normalizeLayerUuid(layer.uuid))).map(layer => layer.id) : []);
  if (!hidden.size) {
    shadowRequest = shadowFailure = null;
    if (shadowPreview) {
      shadowPreview = null;
      redrawStatic(baseImages);
      layers.render();
    }
    return;
  }
  const key = JSON.stringify([...hidden].sort());
  if ([shadowRequest, shadowFailure].some(item => item?.source === source && item.session === session && item.revision === revision && item.key === key)) return;
  if (shadowPreview?.source === source && shadowPreview.session === session && shadowPreview.revision === revision && shadowPreview.key === key) {
    shadowRequest = shadowFailure = null;
    return;
  }
  shadowFailure = null;
  const rows = layers.layers.map(layer => hidden.has(layer.id) ? { ...layer, visible: false } : layer);
  if (!projectionOnlyEdit(source.shadowBindings, layers.layers, rows)) return;
  const request = shadowRequest = { source, session, revision, key, hidden };
  const current = () => shadowRequest === request && state.source === source && layers.session === session &&
    layers.ackRevision === revision && !posed() && !surfaces?.active;
  try {
    const response = await fetch('./api/studio/layers/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, revision, hidden: [...hidden] }),
    });
    if (!current()) return;
    if (!response.ok) throw Error((await response.json()).error);
    const url = URL.createObjectURL(await response.blob());
    try {
      const color = await loadImage(url);
      if (!current()) return;
      redrawStatic({ ...baseImages, color });
      shadowPreview = { ...request, color };
      layers.render();
    } finally { URL.revokeObjectURL(url); }
  } catch (error) {
    if (current()) {
      shadowFailure = request;
      toast(error.message);
      layers.render();
    }
  } finally {
    if (shadowRequest === request) shadowRequest = null;
  }
}
projections = new ProjectionPanel(layers, () => state.source, () => projectionEditing);
surfaces = new SurfacePreview({ stage, source: () => state.source,
  session: () => {
    if (!layers.session || layers.framePending || layers.hasLayerChanges) return null;
    const suppressed = createShadowVisibility(layers.layers, state.source?.shadowBindings).hidden(undefined, state.shadowsEnabled);
    const hidden = layers.layers.filter(layer => layer.visible && suppressed.has(normalizeLayerUuid(layer.uuid))).map(layer => layer.id);
    return { session: layers.session, revision: layers.renderedRevision, hidden };
  },
  restore() { if (baseImages) redrawStatic(shadowPreview ? { ...baseImages, color: shadowPreview.color } : baseImages); },
  error: toast, changed: () => sync() });
let physics = null;
let motionsPanel = null;
let lastDriveKey = null;
const syncDriveGraph = (force = false, labelsOnly = false) => {
  const dropped = rig?.droppedMotionInfo();
  const groupSig = physics?.config ? physics.config.groups.map(g => `${g.id}:${(g.inputs ?? []).map(i => i.param).join(',')}`).join(';') : '';
  const motionSig = rig?.motionDescriptors?.().map(d => `${d.id}:${d.role}:${d.params.join(',')}`).join(';') ?? '';
  const key = `${rig?.hasSnapshot ? 1 : 0}|${motionSig}|${dropped ? dropped.name + ':' + dropped.params.join(',') : ''}|${groupSig}`;
  if (!force && key === lastDriveKey) return;
  lastDriveKey = key;
  const graph = buildDriveGraph({
    descriptors: rig?.motionDescriptors(),
    motions: rig?.snapshot?.motions,
    animations: rig?.snapshot?.animations,
    physics: physics?.config,
  });
  physics?.setDriveGraph(graph, labelsOnly);
  motionsPanel?.setDriveGraph(graph);
};
const pickerIcon = name => ({ folder: '▸', close: '×', file: '·' })[name] ?? '';
const coreSettings = createSettings({
  get, esc, icon: pickerIcon, onSaved: () => {},
  async post(path, values) {
    const response = await fetch('./api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: coreSettings.current().directory, ...values }),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || response.statusText);
    return result;
  },
});
rig = new RigPanel({
  configureCore: () => coreSettings.show({ focus: 'cubismCore', coreOnly: true,
    error: t('studioView.core') }),
  stage,
  layers,
  headVisibility,
  toolbarChanged: () => sync(),
  requestDraw: requestStudioDraw,
  onMotionsChanged: () => syncDriveGraph(true),
});
physics = new PhysicsPanel(rig, () => { syncDriveGraph(); sync(); requestStudioDraw(); });
rig.physics = physics;
motionsPanel = new MotionPanel(rig);
syncDriveGraph(true);
$('#rig-open-physics').onclick = () => $('#physics-tab').click();
const presentRig = () => rig.present();
$('#effect-shadows').onchange = e => {
  shadowFailure = null;
  state.shadowsEnabled = e.target.checked;
  if (rig.active) requestStudioDraw();
  layers.render();
};
$('#effect-nine-axis').onchange = e => rig.setCustomMouseFollow(e.target.checked);
$('#effect-lighting').onchange = e => {
  state.lightingEnabled = e.target.checked;
  if (!state.lightingEnabled) selectTool('move');
  selectView(state.lightingEnabled ? 'lit' : 'color');
};
function showSource(labelsOnly = false) {
  const source = state.source;
  $("#document-info").hidden = !source;
  $("#empty-state").hidden = !!source || !!state.waitingProject;
  $("#project-empty").hidden = !!source || !state.waitingProject;
  $("#project-empty-name").textContent = state.waitingProject?.name || "";
  if (source) {
    $("#document-name").textContent = source.project?.displayName || source.project?.name || source.name;
    $("#document-meta").textContent =
      `${stage.source.w} × ${stage.source.h}${source.layers?.length ? " · " + source.layers.filter((l) => !l.mask).length + t('studioView.layers') : ""}`;
  }
  $("#quality").textContent = source
    ? `${stage.source.w} × ${stage.source.h} px`
    : t('controls.noFile');
  $("#refresh-project").hidden = !source?.project;
  $("#refresh-project").disabled = state.busy || state.layerBusy;
  $("#export-project").hidden = !source?.project?.canExport;
  $("#export-project").disabled = state.busy || state.layerBusy;
  for (const k of ["normal", "depth"]) {
    const artifact = source?.docId && discovery.session?.docId === source.docId && discovery.session.artifacts.get(k);
    $("#" + k + "-status").textContent = ['error', 'stale'].includes(artifact?.status)
      ? artifact.error || t('studioView.staleOutput') : source?.[k]
      ? source.project
        ? source.project.kind === 'example' ? t('studioView.boundProject') : t('studioView.boundPipeline')
        : source[k].name || t('studioView.bound')
      : source?.project
        ? source.project.files[k].available
          ? t('studioView.changed')
          : t('studioView.pending')
        : state.waitingProject
          ? t('studioView.pending')
          : t('controls.unbound');
  }
  $("#map-validity").hidden =
    !source || source.layerKey === "baseline" || !!source.normal;
  $("#map-validity").textContent = source?.project
    ? source.project.files?.normal.available ||
      source.project.files?.depth.available
      ? t('studioView.restoreMaps')
      : t('studioView.pendingMaps')
    : t('controls.mapStale');
  sync(labelsOnly);
}
function begin(message, projectOpening = false) {
  state.busy = true;
  state.projectOpening = projectOpening;
  const id = ++state.generation;
  $("#loading").hidden = false;
  setText($("#loading"), message);
  sync();
  return id;
}
function finish(id) {
  if (id !== state.generation) return;
  state.busy = false;
  state.projectOpening = false;
  $("#loading").hidden = true;
  sync();
}
async function decodeImages(source) {
  const keys = ['color', 'normal', 'depth'].filter(key => source[key]);
  return Object.fromEntries(await Promise.all(keys.map(async key => [key, await imageFromBlob(source[key])])));
}

function install(source, images, { reset = true, workspace = state.workspace } = {}) {
  const priorZoom = stage.zoom, priorPan = [...stage.pan];
  // The stage validates dimensions and reads pixels before replacing the active frame.
  stage.load(images);
  baseImages = images;
  shadowPreview = shadowRequest = shadowFailure = null;
  if (source.docId && source.docId === state.source?.docId) {
    stage.zoom = priorZoom;
    stage.pan = priorPan;
  }
  if (reset) {
    if (source.project?.folder !== state.source?.project?.folder || !state.source) {
      state.shadowsEnabled = true;
    }
    state.waitingProject = null;
    source.docId ??= Symbol("document");
    if (source.docId !== state.source?.docId) {
      appliedHeadVisibility = null;
      if (!source.project || source.project.folder !== state.source?.project?.folder) headVisibility.reset();
    }
    source.layerKey = "baseline";
    source.originalColor = source.color;
    source.savedLayers = source.layers;
    source.mapBindings = new Map([
      ["baseline", { normal: source.normal, depth: source.depth, normalImage: images.normal, depthImage: images.depth }],
    ]);
    state.lightingEnabled = source.project?.previewMode !== 'mask';
  }
  state.source = source;
  state.workspace = workspace;
  surfaces.clear();
  // Generated maps are data only. First lighting entry always uses an active
  // studio preset; later layer/workspace updates preserve the user's settings.
  if (reset) {
    const key = initialPreset(source);
    state.settings = { ...presets[key].values };
    $("#preset").value = key;
  }
  if (reset) selectTool("move");
  apply();
  if (reset) selectView('auto');
  else if (state.view !== 'auto' && !plan.channels[state.view]) selectView('color');
  showSource();
  if (source.project) projectURL(source.project, source.selection);
  else {
    const u = new URL(location.href);
    for (const key of ['name', 'sample', 'project', 'folder', 'preview', 'rigStep']) u.searchParams.delete(key);
    if (source.sample) u.searchParams.set("name", source.sample);
    history.replaceState(null, "", u);
  }
  if (reset) void layers.open(source);
}
function closeDiscovery() {
  discovery.close();
  physics.clear();
  rig.clear();
}
$("#close-document").onclick = () => {
  closeDiscovery();
  headVisibility.reset();
  appliedHeadVisibility = null;
  surfaces.clear();
  layers.clear();
  state.generation++;
  state.busy = false;
  state.projectOpening = false;
  state.source = null;
  state.shadowsEnabled = true;
  baseImages = shadowPreview = shadowRequest = shadowFailure = null;
  state.waitingProject = null;
  $("#loading").hidden = true;
  stage.clear();
  selectTool("move");
  selectView("color");
  showSource();
  const u = new URL(location.href);
  u.searchParams.delete("name");
  u.searchParams.delete("sample");
  u.searchParams.delete("project");
  u.searchParams.delete("folder");
  for (const key of ['preview', 'rigStep']) u.searchParams.delete(key);
  history.replaceState(null, "", u);
};
// A dropped motion or expression is a local audition on the loaded rig. It never changes the snapshot.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async e => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  const lower = file?.name.toLowerCase() ?? '';
  const isMotion = lower.endsWith('.motion3.json');
  const isExpression = lower.endsWith('.exp3.json');
  if (!isMotion && !isExpression) return;
  if (!rigReady()) return toast(t('studioView.needModel'));
  const snapshot = rig.snapshot;
  try {
    const doc = JSON.parse(await file.text());
    if (snapshot !== rig.snapshot) return;
    if (isMotion) {
      const count = rig.previewMotion(file.name, doc);
      toast(t('studioView.temporary') + file.name + t('studioView.matched') + count + t('studioView.curves'));
    } else {
      const count = rig.previewExpression(file.name, doc);
      toast(t('studioView.temporary') + file.name + t('studioView.matched') + count + t('studioView.overlays'));
    }
  } catch (error) { toast(error.message); }
});
async function openJianma() {
  const id = begin('studioView.jianma');
  try {
    const [kra, normal, depth] = await Promise.all([
      blob("./studio-document?id=jianma"),
      blob("./studio-asset?sample=jianma&kind=normal"),
      blob("./studio-asset?sample=jianma&kind=depth"),
    ]);
    if (id !== state.generation) return;
    const source = await openDocument(new File([kra], "jianma-assembled.kra"), pageLifetime.signal);
    const candidate = { ...source, normal, depth, sample: "jianma" };
    const images = await decodeImages(candidate);
    if (id === state.generation) { install(candidate, images); closeDiscovery(); }
  } catch (e) {
    if (id === state.generation) toast(e.message);
  } finally {
    finish(id);
  }
}
let projectListGeneration = 0;
function manifest(folder, selection, signal) {
  const query = new URLSearchParams({ folder });
  for (const key of ['preview', 'rigStep']) if (selection[key]) query.set(key, selection[key]);
  return get('./api/studio/project?' + query, signal);
}

function reloadBlocked() {
  return layers.undo.length || layers.redo.length || layers.pending;
}

async function deliverModels(session, project) {
  const { docId } = session;
  await session.update('rig', project.rig, async entry => {
    const previous = rig.snapshot;
    await rig.load(project, docId, entry);
    if (!session.active) return;
    if (previous !== rig.snapshot) physics.clear();
    if (rig.loadError) throw rig.loadError;
  });
  if (!session.active) return;
  const snapshot = rig.snapshot;
  const matchesRig = !!(snapshot && rig.stepDir === project.rig?.stepDir && rig.version === project.rig?.version);
  const attach = entry => !matchesRig && entry?.available
    ? { ...entry, available: false, status: 'stale', error: t('studioView.waiting') }
    : entry;

  // ProjectSession skips unchanged artifacts. Keep the live inputs and open groups on an idle poll.
  let controlsChanged = false;
  const vtubeTask = session.update('vtube', attach(project.vtube), async entry => {
    controlsChanged = true;
    if (session.active && rig.snapshot === snapshot) rig.setVTubeSource(null);
    if (!entry?.available) return null;
    const raw = validateVTube(await (await artifactResponse(project.folder, entry)).json());
    if (session.active && rig.snapshot === snapshot) rig.setVTubeSource(raw);
    return raw;
  }, snapshot);

  const physicsTask = session.update('physics', attach(project.physics), entry => {
    controlsChanged = true;
    return physics.load(project, snapshot, entry);
  }, snapshot);

  await deliveries([vtubeTask, physicsTask]);
  if (controlsChanged && session.active && rig.snapshot === snapshot) {
    rig.buildControls();
    syncHeadVisibility();
  }
}

function reportArtifacts(session) {
  const labels = { rig: t('studioView.snapshot'), physics: t('studioView.physics'), vtube: t('studioView.vtube'), normal: t('studioView.normal'), depth: t('studioView.depthMap'), bindings: t('studioView.shadows') };
  const issues = Object.entries(session.statuses())
    .filter(([, entry]) => ['error', 'stale'].includes(entry.status))
    .map(([key, entry]) => (labels[key] ?? key) + ' · ' + (entry.error || t('studioView.staleOutput')));
  if (session.deferred) issues.unshift(t('studioView.deferred'));
  $('#artifact-status').textContent = issues.join(' ／ ');
  $('#artifact-status').hidden = !issues.length;
}

function commitProject(candidate, workspace) {
  const { session, source, images } = candidate;
  install(source, images, { workspace });
  return discovery.attach(session, () => deliverModels(session, source.project).finally(() => {
    if (session.active) { reportArtifacts(session); showSource(); }
  }));
}

async function reconcile(session, project, retry) {
  if (state.projectOpening) return;
  const previous = session.project;
  if (session.rejectedDocument === revision(project.files.document)) project = fallbackProject(project, previous.rig?.error);
  if (!state.source || revision(previous.files.document) !== revision(project.files.document)) {
    session.deferred = !!state.source && !!reloadBlocked();
    reportArtifacts(session);
    if (session.deferred || !project.files.document.available) {
      if (state.source) {
        const rigMatches = revision(previous.rig) === revision(project.rig);
        await deliverModels(session, {
          ...previous,
          physics: rigMatches ? project.physics : previous.physics,
          vtube: rigMatches ? project.vtube : previous.vtube,
        });
      }
      return;
    }
    const candidate = await prepareDocument(project, session.selection, !retry, pageLifetime.signal);
    if (!session.active || state.projectOpening || reloadBlocked()) return;
    if (state.source && revision(previous.files.document) === revision(candidate.source.project.files.document)) {
      session.rejectedDocument = candidate.session.rejectedDocument;
      project = candidate.source.project;
    } else {
      await commitProject(candidate, state.workspace);
      return;
    }
  }
  session.deferred = false;
  session.project = state.source.project = project;
  const updateMaps = async () => {
    const maps = await readMaps(session, project, baseImages.color, !retry);
    if (!session.active) return;
    const source = state.source;
    source.shadowBindings = maps.bindings;
    source.mapBindings.set('baseline', { normal: maps.normal?.blob, depth: maps.depth?.blob, normalImage: maps.normal?.image, depthImage: maps.depth?.image });
    const valid = source.layerKey === 'baseline' || projectionOnlyEdit(maps.bindings, source.nativeBaseline, source.layers);
    const normal = valid && maps.normal, depth = valid && maps.depth;
    if (source.normal !== normal?.blob || source.depth !== depth?.blob) {
      source.normal = normal?.blob; source.depth = depth?.blob;
      baseImages = { color: baseImages.color, normal: normal?.image, depth: depth?.image };
      shadowPreview = shadowRequest = shadowFailure = null;
      if (surfaces.active || surfaces.fetchController) surfaces.clear();
      redrawStatic(baseImages);
      if ((!normal && ['lit', 'normal', 'split', 'shading'].includes(state.view)) || (!depth && state.view === 'depth')) selectView('color');
      if (!normal && state.tool === 'light') selectTool('move');
    }
  };
  await deliveries([updateMaps(), deliverModels(session, project)]);
  if (session.active) { reportArtifacts(session); showSource(); }
}

const discovery = new ProjectDiscovery(async (session, signal) => {
  const { folder } = session.project;
  try { return await manifest(folder, session.selection, signal); }
  catch (error) {
    if (error.status !== 400 || !['mixed', 'mask'].includes(session.selection.preview)) throw error;
    return manifest(folder, { ...session.selection, preview: null }, signal);
  }
}, reconcile,
  error => toast(error.message));

// Refresh labels from the live session without loading a snapshot, resetting
// tracking, reinstalling physics or restarting playback.
refreshPanels = () => {
  headVisibilityControls.innerHTML = headVisibilityButtons();
  rig.refreshLanguage();
  physics.preview.refreshLanguage();
  motionsPanel.debug.refreshLanguage();
  syncDriveGraph(true, true);
  projections.key = null;
  layers.render(true);
  if (discovery.session?.active) reportArtifacts(discovery.session);
  showSource(true);
  requestStudioDraw();
};

async function openProject(folder, selection = {}) {
  if (discovery.session?.project.folder === folder && state.source) {
    if (state.projectOpening) finish(++state.generation);
    await discovery.refresh(); $('#task-dialog').close(); return;
  }
  const id = begin('studioView.opening', true);
  try {
    await consistentRead(async retry => {
      const project = await manifest(folder, selection);
      if (id !== state.generation) return;
      if (!project.files.document.available) {
        if (!state.source) {
          discovery.attach(new ProjectSession(project, selection));
          state.waitingProject = { name: project.displayName || project.name, folder: project.folder };
          showSource(); projectURL(project, selection); $('#task-dialog').close();
        }
        throw Error(project.name + t('studioView.missing'));
      }
      const candidate = await prepareDocument(project, selection, !retry, pageLifetime.signal);
      if (id !== state.generation) return;
      const requested = new URLSearchParams(location.search).get('workspace');
      const normalized = normalizeWorkspace(requested);
      const workspace = workspaces.includes(normalized) ? normalized : project.previewMode === 'mask' ? 'mask' : 'lighting';
      $('#task-dialog').close();
      commitProject(candidate, workspace);
    });
  } catch (error) {
    if (id === state.generation) { projectStatus(null, error.message); toast(error.message); }
  } finally { finish(id); }
}

function projectURL(project, selection = {}) {
  const u = new URL(location.href);
  for (const key of ['name', 'sample', 'project', 'folder', 'preview', 'rigStep']) u.searchParams.delete(key);
  if (project.inDirectory) u.searchParams.set('project', project.name);
  else u.searchParams.set('folder', project.folder);
  for (const key of ['preview', 'rigStep']) if (selection[key]) u.searchParams.set(key, selection[key]);
  history.replaceState(null, '', u);
}
// The base folder the project list reads lives in this browser only; without one, or once
// it no longer exists on the server, the list follows the run directory from settings.
const projectBaseKey = 'astra-studio-project-base';
function projectBase() { try { return localStorage.getItem(projectBaseKey) || ''; } catch { return ''; } }
function setProjectBase(folder) {
  try { if (folder) localStorage.setItem(projectBaseKey, folder); else localStorage.removeItem(projectBaseKey); } catch {}
}
async function chooseProjectBase() {
  if (state.busy || state.layerBusy) return;
  const folder = await pickServerPath({ get, esc, icon: pickerIcon, kind: 'dir',
    path: $('#project-directory').textContent, titleKey: 'studioView.chooseFolder', noteKey: 'studioView.folderHint' });
  if (!folder) return;
  setProjectBase(folder);
  void chooseProject();
}
async function chooseProject() {
  const generation = ++projectListGeneration;
  if (!$("#task-dialog").open) $("#task-dialog").showModal();
  $("#project-list").replaceChildren();
  projectStatus('studio.read');
  const addProject = (label, open, rename) => {
    const button = document.createElement('button');
    button.className = 'project-item';
    button.textContent = label;
    button.onclick = open;
    if (rename) {
      const row = document.createElement('div'); row.className = 'project-item-row';
      const edit = document.createElement('button'); edit.className = 'project-name-edit'; edit.textContent = '✎';
      bindLabel(edit, () => {
        edit.title = t('studioView.rename');
        edit.setAttribute('aria-label', t('studioView.renameProject', { label }));
      });
      edit.onclick = rename;
      row.append(button, edit); $('#project-list').append(row);
    } else $('#project-list').append(button);
    return button;
  };
  try {
    let base = projectBase(), response = await fetch('./api/studio/projects?' + new URLSearchParams(base ? { dir: base } : {}));
    let data = await response.json();
    if (generation !== projectListGeneration) return;
    if (response.status === 404 && data.missing && base) {
      // The stored base is gone: forget it and fall back to the run directory.
      setProjectBase(''); base = '';
      toast(data.error + t('studioView.restored'));
      response = await fetch('./api/studio/projects'); data = await response.json();
    }
    if (generation !== projectListGeneration) return;
    if (!response.ok) throw Error(data.error || response.statusText);
    const isDefault = data.directory === data.default;
    $("#project-directory").textContent = data.directory;
    $("#project-base-reset").hidden = !base;
    projectStatus(data.projects.length ? 'studio.select' : 'studio.noTasks');
    for (const project of data.projects) {
      const label = project.displayName || project.name;
      // Display names are kept with the run directory's tasks only.
      addProject(label, () => void openProject(project.folder),
        isDefault ? () => editProjectName(project.name, label, data.directory) : undefined).dataset.project = project.name;
    }
  } catch (e) {
    if (generation === projectListGeneration)
      projectStatus(null, e.message);
  }
}
let projectNameSelection;
function editProjectName(name, label, dir) {
  projectNameSelection = { name, dir };
  $('#project-display-name').value = label;
  $('#project-name-error').textContent = '';
  $('#project-name-dialog').showModal(); $('#project-display-name').focus();
}
$('#project-name-close').onclick = () => $('#project-name-dialog').close();
$('#project-name-form').onsubmit = async e => {
  e.preventDefault();
  const selection = projectNameSelection;
  $('#project-name-save').disabled = true;
  try {
    const response = await fetch('./api/project-name', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...selection, displayName: $('#project-display-name').value }) });
    const result = await response.json(); if (!response.ok) throw Error(result.error || response.statusText);
    if (state.source?.project?.name === selection.name && state.source.project.dir === selection.dir) {
      state.source.project.displayName = result.displayName; showSource();
    }
    $('#project-name-dialog').close(); void chooseProject();
  } catch (error) { $('#project-name-error').textContent = error.message; }
  finally { $('#project-name-save').disabled = false; }
};
for (const el of document.querySelectorAll('#open-task, [data-open-task]')) el.onclick = chooseProject;
$('#project-base-choose').onclick = () => void chooseProjectBase();
$('#project-base-reset').onclick = () => { setProjectBase(''); void chooseProject(); };
$("#retry-project").onclick = $("#refresh-project").onclick = () => void discovery.refresh();
$("#export-project").onclick = () => {
  const project = state.source?.project;
  if (!project?.canExport) return;
  openCubismExport(
    new URLSearchParams({ folder: project.folder }),
    project.name,
    toast,
    { archive: './api/studio/export', cmo3: './api/studio/export/cmo3', inspect: './api/studio/export/cmo3/inspect' },
  );
};
for (const button of document.querySelectorAll('[data-workspace]')) button.onclick = () => {
  const workspace = button.dataset.workspace;
  if (workspace === state.workspace || state.busy || state.layerBusy) return;
  selectTool('move');
  state.workspace = workspace;
  if (workspace !== 'lighting' && (surfaces.active || surfaces.fetchController)) surfaces.close();
  const u = new URL(location.href); u.searchParams.set('workspace', workspace); history.replaceState(null, '', u);
  sync();
};
sync();
// Projects load the complete document; workspaces only choose the editor.
// A run-directory project is named; an imported one keeps its folder. With neither, the list opens.
async function openRequested() {
  const name = requested.get('project') || (requested.get('name') !== 'jianma' && requested.get('name'));
  const folder = requested.get('folder') || (name && (await get('./api/settings')).directory.replace(/[\\/]$/, '') + '/' + name);
  if (pageState === 'closed') return;
  if (folder) return openProject(folder, Object.fromEntries(['preview', 'rigStep'].map(key => [key, requested.get(key)])));
  void chooseProject();
}
if (requested.get("name") === "jianma" || requested.get("sample") === "jianma") void openJianma();
else void openRequested().catch(error => toast(error.message));
window.addEventListener("pagehide", event => {
  if (pageState === 'closed') return;
  pageState = event.persisted ? 'paused' : 'closed';
  stage.pause();
  discovery.pause();
  layers.pause();
  surfaces.pause();
  shadowRequest = null;
  clearTimeout(toast.timer);
  $("#toast").classList.remove("visible");
  cancelAnimationFrame(frame);
  if (frame) apply(true);
  frame = 0;
  pointer = null;
  spacePan = false;
  physics.preview.drag = null;
  rig.endPadDrag();
  physics.pauseClock();
  motionsPanel.debug.last = undefined;
  cancelAnimationFrame(studioFrame);
  studioFrame = undefined;
  if (event.persisted) {
    rig.renderer.disposeTargets();
    return;
  }
  state.generation++;
  projectListGeneration++;
  pageLifetime.abort();
  motionsPanel.dispose();
  closeDiscovery();
  rig.dispose();
  surfaces.clear();
  layers.clear(true);
  state.source = baseImages = shadowPreview = shadowFailure = null;
  stage.dispose();
});
window.addEventListener("pageshow", event => {
  if (!event.persisted || pageState !== 'paused') return;
  pageState = 'active';
  stage.resume();
  sync();
  layers.resume();
  surfaces.resume();
  void discovery.resume();
  requestStudioDraw();
});
window.studioDiagnostics = () => ({
  rig: rig.diagnostics(),
  motionPreview,
  presentation: plan.backend,
  artifacts: discovery.session?.statuses(),
  camera: { mode: cameraFocus.mode, focused: cameraFocus.focused, moving: cameraFocus.moving, zoom: stage.zoom, pan: [...stage.pan] },
  viewScale: stage.viewScale(),
  physics: physics.diagnostics(),
  vtube: { loaded: !!(rig.catalog?.settings.length || rig.catalog?.positionMovement?.Use) },
  surface: surfaces.diagnostics(),
  renderer: rendererVersion,
  document: state.source?.name,
  sample: state.source?.sample,
  project: state.source?.project?.name,
  workspace: state.workspace,
  headVisibility: {
    activeId: headVisibility.activeId,
    presets: headVisibility.presets.map(({ id, available, missing }) => ({ id, available, missing })),
  },
  previewMode: state.source?.project?.previewMode,
  previewDraft: !!state.source?.project?.previewDraft,
  projections: state.source?.shadowBindings?.shadows?.length || 0,
  layers: state.source?.layers?.length || 0,
  layerSession: layers.session,
  layerRevision: layers.ackRevision,
  layerRenderedRevision: layers.renderedRevision,
  layerBusy: state.layerBusy || layers.pending,
  layerKey: state.source?.layerKey === "baseline" ? "baseline" : "edited",
  layerStates: layers.layers.map(
    ({
      id,
      name,
      type,
      parentId,
      visible,
      opacity,
      inheritAlpha,
      passThrough,
    }) => ({
      id,
      name,
      type,
      parentId,
      visible,
      opacity,
      inheritAlpha,
      passThrough,
    }),
  ),
  maps: { normal: !!state.source?.normal, depth: !!state.source?.depth },
  settings: { ...state.settings },
  lightingEnabled: state.lightingEnabled,
  effects: { shadows: state.shadowsEnabled, follow: state.workspace !== 'physics' && rig.customMouseFollow, shadowOverlay: !!shadowPreview, posed: stage.posed },
  view: plan.channel,
  tool: state.tool,
  busy: state.busy,
  source: stage.source
    ? { width: stage.source.w, height: stage.source.h }
    : null,
  textureSizes: stage.textures.map((t) => [t.image.width, t.image.height]),
  drawCalls: stage.renderer.info.render.calls,
  projectedLight: stage.source
    ? stage.worldToScreen(state.settings.lightX, state.settings.lightY)
    : null,
});
