import { LightingStage, loadImage } from "./renderer.js";
import { ProjectSession, ProjectDiscovery, artifactResponse, consistentRead, revision } from './project-discovery.js';
import { imageFromBlob, deliveries, prepareDocument, readMaps, fallbackProject } from './project-document.js';
import { validateHeadCouplingDocument } from './nine-axis-model.js';
import { presentationPlan } from './presentation.js';
import { LayerPanel } from "./layer-panel.js";
import { SurfacePreview } from "./surface-preview.js";
import { normalizeLayerUuid, stateKey } from "./layer-model.js";
import { openDocument } from "./document-loader.js";
import { ProjectionPanel } from './projection-panel.js';
import { projectionLayers, projectionOnlyEdit } from './projection-model.js';
import { HeadNineAxisPanel } from './nine-axis-panel.js';
import { BodyNineAxisPanel } from './body-nine-axis-panel.js';
import { refreshModelProjections } from './model-projections.js';
import { PhysicsPanel } from './physics-panel.js';
import { HeadPoseState } from '../head-motion.js';
import { CameraFocus, artworkFullBodyRect, artworkHalfBodyRect } from './camera-focus.js';
import { NineAxisFollow } from './nine-axis-follow.js';
import { pickServerPath } from '../server-picker.js';
import {
  defaults,
  presets,
  validateSettings,
  rendererVersion,
} from "./lighting-model.js";
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const requested = new URLSearchParams(location.search);
const workspaces = ['mask', 'lighting', 'physics', 'nine-axis', 'body-nine-axis'];
const requestedWorkspace = requested.get('workspace');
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
  workspace: workspaces.includes(requestedWorkspace) ? requestedWorkspace : 'lighting',
  lightingEnabled: true,
  shadowsEnabled: true,
  followHead: false,
};
let pageState = 'active';
const pageLifetime = new AbortController();
let surfaces, projections, nineAxis, bodyNineAxis, motionPreview, motionInput;
let motionScene = {};
let projectionEditing = false;
let plan = presentationPlan({});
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
  if (!r.ok) throw Error(`文件读取失败 (${r.status})`);
  return r.blob();
}
// UI units are separate from renderer units. One world unit = half canvas height.
const sliders = {
  lightingMix: ['光照混合', 0, 100, 1, '%', '底图', '光照', v => v * 100, v => v / 100, '实时光照与底图的混合比例；0% 完整保留底图'],
  lightX: [
    "左右",
    -300,
    300,
    1,
    "%",
    "左",
    "右",
    (v) => v * 50,
    (v) => v / 50,
    "相对画布高度；画布中心为 0",
  ],
  lightY: [
    "上下",
    -300,
    300,
    1,
    "%",
    "下",
    "上",
    (v) => v * 50,
    (v) => v / 50,
    "相对画布高度；画布中心为 0",
  ],
  lightZ: [
    "前后",
    -200,
    400,
    1,
    "%",
    "背后",
    "面前",
    (v) => v * 50,
    (v) => v / 50,
    "画面为 0；100% 等于一个画布高度。近灯方向变化更明显",
  ],
  ambient: [
    "暗部提亮",
    0,
    70,
    1,
    "%",
    "深",
    "浅",
    (v) => v * 100,
    (v) => v / 100,
    "增加环境补光，亮面亮度保持不变",
  ],
  toony: [
    "边缘硬度",
    0,
    100,
    1,
    "%",
    "柔",
    "硬",
    (v) => (v / 0.99) * 100,
    (v) => v * 0.0099,
    "控制明暗分界的过渡宽度",
  ],
  shift: [
    "亮部范围",
    0,
    100,
    1,
    "%",
    "少",
    "多",
    (v) => ((v + 0.9) / 1.8) * 100,
    (v) => v * 0.018 - 0.9,
    "移动明暗分界，扩大或缩小受光区域",
  ],
  depthScale: [
    "厚度",
    0,
    75,
    1,
    "%",
    "平",
    "厚",
    (v) => v * 50,
    (v) => v / 50,
    "深度全黑到全白的距离，相对画布高度",
  ],
  shadowStrength: [
    "浓度",
    0,
    100,
    1,
    "%",
    "淡",
    "浓",
    (v) => v * 100,
    (v) => v / 100,
    "部件互相遮挡时的投影浓度",
  ],
  shadowSoftness: [
    "柔边",
    0,
    100,
    1,
    "%",
    "锐",
    "柔",
    (v) => ((v - 1) / 7) * 100,
    (v) => 1 + v * 0.07,
    "阴影贴图的滤波半径",
  ],
  normalStrength: [
    "立体感",
    0,
    200,
    1,
    "%",
    "平",
    "强",
    (v) => v * 100,
    (v) => v / 100,
    "法线横向倾斜的强度；100% 为原始法线",
  ],
};
function slider(key) {
  const [label, min, max, step, unit, left, right, , , title] = sliders[key];
  return `<div class="slider" title="${title}"><div class="slider-head"><label for="${key}">${label}</label><label class="slider-number"><input type="number" id="number-${key}" data-number="${key}" min="${min}" max="${max}" step="${step}" aria-label="${label}数值"><span>${unit}</span></label></div><div class="range-wrap"><input id="${key}" data-setting="${key}" type="range" min="${min}" max="${max}" step="${step}" aria-label="${label}">${min < 0 ? `<i class="zero-mark" style="--zero:${(-min / (max - min)) * 100}%" title="${key === "lightZ" ? "画面" : "中心"}"></i>` : ""}</div><div class="range-ends"><span>${left}</span>${key === "lightZ" ? "<span>0 = 画面</span>" : ""}<span>${right}</span></div></div>`;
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
$("#preset").innerHTML =
  Object.entries(presets)
    .map(([k, p]) => `<option value="${k}">${p.label}</option>`)
    .join("") + '<option value="custom" disabled>自定义</option>';
$("#preset").value = "rightSoft";
let stage;
try {
  stage = new LightingStage($("#stage"));
} catch (e) {
  $("#empty-state").textContent = "无法创建 WebGL2 预览：" + e.message;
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
  const posed = followInput.tick(time);
  const leaned = bodyNineAxis?.tick(time);
  if (resolvePresentation().backend !== plan.backend) sync();
  physics.syncEnabled();
  const moved = cameraFocus.tick(time);
  const simulated = physics.tick(time);
  if (studioDirty || posed || leaned || moved || simulated) stage.render();
  studioDirty = false;
  if (followInput.pending || bodyNineAxis?.animating || cameraFocus.moving || physics.ticking) wakeStudio();
}
const cameraFocus = new CameraFocus(stage, $('#framing'), $('#fit'), requestStudioDraw);
const headMotion = new HeadPoseState();
const followInput = new NineAxisFollow({
  wake: wakeStudio,
  read: motionDrivers,
  apply: ({ head, body, channels, bodyXToY }) => {
    if (body) bodyNineAxis.receivePose(body, channels, bodyXToY);
    if (head) nineAxis.receivePose(head);
  },
  blocked: () => !!(pageState !== 'active' || state.busy || state.layerBusy || pointer || nineAxis?.viewDrag || nineAxis?.padDrag),
});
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
    `${outside ? "画外 · " : ""}${state.settings.lightZ < 0 ? "后" : "前"} ${Math.round(Math.abs(state.settings.lightZ) * 50)}%`;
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
function sync() {
  if (pageState !== 'active') return;
  syncMotionPreview();
  for (const [k, spec] of Object.entries(sliders)) {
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
    ? project.previewReview === 'awaiting-publication' ? '交付待恢复' : "待视觉复核"
    : project
    ? project.mapsStale ? "贴图源已变化，请续跑生成" : project.files?.normal.available
      ? "图层已更改，光照已暂停"
      : "法线待管线生成"
    : "绑定法线后启用光照";
  $("#lighting-status").title = project?.previewDraft ? project.previewReviewReason : '';
  $("#depth-status-hint").textContent = project
    ? project.files?.depth.available
      ? "图层已更改，投影已暂停"
      : "深度待管线生成"
    : "绑定深度后启用投影";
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
  $('#projection-workspace').hidden = state.workspace !== 'mask';
  $('#lighting-workspace').hidden = !lighting;
  $('#physics-workspace').hidden = state.workspace !== 'physics';
  $('#nine-axis-workspace').hidden = state.workspace !== 'nine-axis';
  $('#body-nine-axis-workspace').hidden = state.workspace !== 'body-nine-axis';
  syncPreviewEffects();
  const backendLabel = { head: '头部网格', body: '身体网格', static: '原生合成', surface: '部件试验' };
  $('#engine').textContent = backendLabel[plan.backend] + (plan.lit ? ' · 光照' : '');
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
  $("#refresh-project").disabled = $("#retry-project").disabled =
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
function placeLight(e) {
  const b = $("#stage").getBoundingClientRect(),
    [x, y] = stage.screenToWorld(e.clientX - b.x, e.clientY - b.y);
  state.settings.lightX = Math.max(-6, Math.min(6, x));
  state.settings.lightY = Math.max(-6, Math.min(6, y));
  schedule();
}
for (const el of [$("#stage"), $("#light-handle")]) {
  el.onpointerdown = (e) => {
    if (state.busy || !state.source || e.button !== 0) return;
    if (state.tool !== "light") cameraFocus.interrupt(true);
    pointer = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      pan: [...stage.pan],
      tool: state.tool,
    };
    el.setPointerCapture(e.pointerId);
    // A click in light mode places the actual XY projection at the pointer.
    if (state.tool === "light") placeLight(e);
  };
  el.onpointermove = (e) => {
    if (!pointer || pointer.id !== e.pointerId) return;
    if (pointer.tool === "light") placeLight(e);
    else {
      const b = $("#stage").getBoundingClientRect(),
        s = (stage.camera.top - stage.camera.bottom) / b.height;
      stage.pan = [
        pointer.pan[0] - (e.clientX - pointer.x) * s,
        pointer.pan[1] + (e.clientY - pointer.y) * s,
      ];
      stage.render();
    }
  };
  el.onpointerup =
    el.onpointercancel =
    el.onlostpointercapture =
      () => {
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
      followInput.stop();
      stage.zoom = Math.max(
        0.25,
        Math.min(40, stage.zoom * Math.exp(-e.deltaY * 0.001)),
      );
      stage.render();
      sync();
    }
  },
  { passive: false },
);
$("#framing").onclick = (e) => {
  const button = e.target.closest("[data-framing]");
  if (button && !button.disabled) cameraFocus.select(button.dataset.framing);
};
$("#fit").onclick = () => cameraFocus.fit();
const layers = new LayerPanel({
  error: toast,
  gpu: () => plan.backend === 'body' ? bodyNineAxis?.view : plan.backend === 'head' ? nineAxis?.view3 : null,
  canEdit: () => plan.colorLayers && !surfaces?.active,
  graphReady: () => nineAxis?.applyLevelToLayers(),
  rendered() {
    nineAxis?.updateLayers();
    bodyNineAxis?.updateLayers();
    if (nineAxis) syncPreviewEffects();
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
function motionDrivers() {
  return motionInput ? [motionInput.followDriver()] : [];
}

// Select the pixels from installed geometry, the visible pose and explicit view intent.
// The pointer transport may be stopped at any pose, including a neutral frame.
function meshCandidate() {
  const { headReady, bodyReady } = motionScene;
  const headEditor = state.workspace === 'nine-axis', bodyEditor = state.workspace === 'body-nine-axis';
  const headPosed = Object.values(headMotion.pose).some(Boolean);
  if (bodyReady) {
    if (bodyEditor || bodyNineAxis.leanEngaged) return 'body';
    const inspectingHead = headEditor && nineAxis.selected;
    const bodyPosed = Object.values(bodyNineAxis.pose).some(Boolean);
    if (!inspectingHead && (bodyPosed || (headPosed && motionInput === bodyNineAxis) ||
        (!headReady && state.workspace === 'physics'))) return 'body';
  }
  return headReady && (headEditor || bodyEditor || state.workspace === 'physics' || headPosed || physics.wantsMesh) ? 'head' : null;
}

function resolvePresentation() {
  return presentationPlan({ view: state.view, workspace: state.workspace, lighting: state.lightingEnabled,
    normal: !!state.source?.normal, depth: !!state.source?.depth, surface: surfaces?.active, motion: meshCandidate() });
}

function syncMotionPreview() {
  if (!nineAxis || !bodyNineAxis) return;
  const headEditor = state.workspace === 'nine-axis', bodyEditor = state.workspace === 'body-nine-axis';
  const source = state.source, folder = source?.project?.folder;
  const headReady = !!(folder && nineAxis.doc && nineAxis.docId === source.docId);
  const bodyLoaded = !!(folder && bodyNineAxis.doc && bodyNineAxis.docId === source.docId);
  const attachment = bodyNineAxis.headIdentity;
  const wantsHead = source?.project?.nineAxis?.available || source?.selection?.nineStage;
  const compatible = !wantsHead || (headReady && attachment?.path === nineAxis.project.nineAxis.path &&
    attachment.version === nineAxis.version && !nineAxis.edits.changes.size);
  const bodyReady = bodyLoaded && compatible;
  const blockedMount = bodyLoaded && !compatible;
  $('#mount-status').hidden = !blockedMount;
  $('#mount-status').textContent = blockedMount ? '身体挂接的头部版本与当前头部不同，保留当前头部预览。' : '';
  motionScene = { headReady, bodyReady };
  const bodyAxes = bodyReady && bodyNineAxis.hasAuthoredAxes();
  const mountedAxes = bodyReady && bodyNineAxis.headAxes;
  const headAxes = headReady && nineAxis.axes;
  const canTurn = axes => axes && (axes.x.min < axes.x.max || axes.y.min < axes.y.max);
  const bodyCapable = bodyAxes || canTurn(mountedAxes);
  const previousInput = motionInput;
  motionInput = bodyCapable && (bodyAxes || !canTurn(headAxes) || bodyEditor) ? bodyNineAxis :
    canTurn(headAxes) ? nineAxis : null;
  const previous = plan;
  plan = resolvePresentation();
  motionPreview = plan.mesh ? plan.backend : null;
  const bodyOwns = motionPreview === 'body';
  nineAxis.showShadows = bodyNineAxis.showShadows = state.shadowsEnabled;
  stage.presentation = { backend: plan.backend, draw: bodyOwns ? presentBody : presentHead };
  if (stage.mode !== plan.channel || stage.lightingEnabled !== plan.lit) {
    stage.lightingEnabled = plan.lit;
    stage.setMode(plan.channel, false);
    requestStudioDraw();
  }
  $('#split-line').hidden = plan.channel !== 'split';
  const following = !!(state.followHead && motionInput);
  nineAxis.activate(headEditor, !!motionPreview, state.workspace === 'physics', following, bodyOwns);
  bodyNineAxis.activate(bodyEditor && bodyOwns, following && motionInput === bodyNineAxis, bodyOwns);
  physics.setPresentation(plan.backend === 'head' || (bodyOwns && !!bodyNineAxis.view?.headDoc && (!bodyEditor || bodyNineAxis.showHead)), state.workspace === 'physics',
    headReady && plan.backend === 'static' && ['auto', 'color'].includes(state.view));
  $('#nine-axis-view').hidden = !motionPreview;

  cameraFocus.configure(source?.docId, stage.source ? {
    half: () => artworkHalfBodyRect(stage.source, bodyReady ? bodyNineAxis.framingHints() :
      { headBounds: headReady ? nineAxis.doc?.view : undefined }),
    full: () => artworkFullBodyRect(stage.source),
  } : {});
  followInput.configure(motionInput?.doc, following);
  $('#effect-nine-axis').disabled = !motionInput;
  if (following && previousInput && previousInput !== motionInput && Object.values(headMotion.pointerXY).some(Boolean))
    followInput.refreshCoupling();
  if (previous.backend !== plan.backend || previous.colorLayers !== plan.colorLayers) {
    layers.onPreviewModeChanged();
    requestStudioDraw();
  }
}
function syncPreviewEffects() {
  const source = state.source;
  const shadows = $('#effect-shadows'), follow = $('#effect-nine-axis');
  const bound = projectionLayers(source?.shadowBindings, layers.frameLayers).filter(item => item.layer);
  const baked = bound.some(item => item.layer.visible);
  const native = !!layers.session && layers.owner?.docId === source?.docId && !!bound.length;
  const gpuShadows = plan.backend === 'head' ? nineAxis.doc.parts.some(part => part.shadow) || nineAxis.projections.length :
    plan.backend === 'body' && bodyNineAxis.hasShadows();
  const available = plan.colorLayers && (gpuShadows || (plan.backend === 'static' && native));
  const checked = plan.colorLayers && (available ? state.shadowsEnabled :
    plan.backend === 'surface' ? state.shadowsEnabled && baked : plan.backend === 'static' && baked);
  const failed = plan.backend === 'static' && shadowFailure && shadowFailure.source === source &&
    shadowFailure.revision === layers.ackRevision && shadowFailure.session === layers.session;
  const pending = !!(available && plan.backend === 'static' && !state.shadowsEnabled && !shadowPreview && !failed && baked);
  projectionEditing = plan.colorLayers && (state.shadowsEnabled || !available || failed);
  shadows.disabled = !available || state.busy || state.layerBusy || !!surfaces?.fetchController;
  shadows.checked = failed ? !shadowPreview && baked : checked;
  shadows.indeterminate = pending;
  shadows.title = failed ? '无投影合成失败，点击重试' : pending ? '正在等待无投影合成图' :
    !available && baked && plan.backend === 'static' ? '当前显示原生投影，连接 Krita 后可切换' : '';
  const hidden = new Set(plan.backend === 'static' ? shadowPreview?.hidden : []);
  if (!state.shadowsEnabled && (plan.mesh || plan.backend === 'surface')) {
    for (const item of bound) hidden.add(normalizeLayerUuid(item.layer.uuid));
    if (plan.mesh) {
      for (const { userData: { part, layer } } of layers.gpu.meshes.values()) {
        if (part?.shadow || layer?.projection) hidden.add(part?.uuid ?? layer?.uuid);
      }
    }
  }
  layers.hiddenByEffect = hidden;
  const gpu = layers.gpu;
  $('#gpu-blends').textContent = gpu?.blendWarnings?.length ? 'GPU 以正常模式显示：' + gpu.blendWarnings.join('、') : '';
  follow.checked = state.followHead;
  if (nineAxis && !state.busy && !state.layerBusy && !surfaces?.active) void updateShadowPreview();
}
function redrawStatic(images) {
  const zoom = stage.zoom, pan = [...stage.pan];
  stage.load(images);
  stage.zoom = zoom; stage.pan = pan;
  cameraFocus.refit();
  stage.render();
}
async function updateShadowPreview() {
  const source = state.source;
  const posed = () => plan.backend !== 'static';
  if (pageState !== 'active' || !source || !baseImages || posed()) return;
  const { session, ackRevision: revision } = layers;
  if (layers.framePending) return;
  const boundLayers = !state.shadowsEnabled && session ? projectionLayers(source.shadowBindings, layers.layers) : [];
  const hidden = new Set(boundLayers.map(item => item.layer).filter(layer => layer?.visible).map(layer => layer.id));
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
    layers.ackRevision === revision && !state.shadowsEnabled && !posed() && !surfaces?.active;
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
  session: () => layers.session && !layers.framePending && !layers.hasLayerChanges ? {
    session: layers.session, revision: layers.renderedRevision,
    hidden: state.shadowsEnabled ? [] : projectionLayers(state.source?.shadowBindings, layers.layers)
      .filter(item => item.layer?.visible).map(item => item.layer.id),
  } : null,
  restore() { if (baseImages) redrawStatic(shadowPreview ? { ...baseImages, color: shadowPreview.color } : baseImages); },
  error: toast, changed: () => sync() });
nineAxis = new HeadNineAxisPanel({ headMotion, stage, layers,
  toolbarChanged: () => sync(),
  requestDraw: requestStudioDraw,
  couplingChanged: options => followInput.refreshCoupling(options),
  manualPoseChanged: () => followInput.stop(),
  levelChanged: level => {
    const session = discovery.session;
    if (session?.docId !== nineAxis.docId) return;
    session.selection.nineLevel = level;
    projectURL(session.project, session.selection);
  } });
bodyNineAxis = new BodyNineAxisPanel({ headMotion, stage, layers, headPanel: nineAxis, requestDraw: requestStudioDraw,
  toolbarChanged: () => sync(), couplingChanged: () => followInput.refreshCoupling(), manualPoseChanged: () => followInput.stop(),
  blocked: () => !!(pageState !== 'active' || state.busy || state.layerBusy || surfaces?.active) });
const physics = new PhysicsPanel(nineAxis, () => { sync(); requestStudioDraw(); });
nineAxis.physics = physics;
physics.setExternalDriver(() => bodyNineAxis.headPhysicsInput());
const presentHead = () => nineAxis.present(), presentBody = () => bodyNineAxis.present();
$('#effect-shadows').onchange = e => {
  shadowFailure = null;
  state.shadowsEnabled = e.target.checked;
  nineAxis.showShadows = state.shadowsEnabled;
  bodyNineAxis.showShadows = state.shadowsEnabled;
  if (nineAxis.active) nineAxis.draw({ reuseXY: true });
  if (bodyNineAxis.active) bodyNineAxis.draw();
  layers.render();
};
$('#effect-nine-axis').onchange = e => {
  state.followHead = e.target.checked;
  sync();
};
$('#effect-lighting').onchange = e => {
  state.lightingEnabled = e.target.checked;
  if (!state.lightingEnabled) selectTool('move');
  selectView(state.lightingEnabled ? 'lit' : 'color');
};
function showSource() {
  const source = state.source;
  $("#document-info").hidden = !source;
  $("#empty-state").hidden = !!source || !!state.waitingProject;
  $("#project-empty").hidden = !!source || !state.waitingProject;
  $("#project-empty-name").textContent = state.waitingProject?.name || "";
  if (source) {
    $("#document-name").textContent = source.project?.displayName || source.project?.name || source.name;
    $("#document-meta").textContent =
      `${stage.source.w} × ${stage.source.h}${source.layers?.length ? " · " + source.layers.filter((l) => !l.mask).length + " 层" : ""}`;
  }
  $("#quality").textContent = source
    ? `${stage.source.w} × ${stage.source.h} px`
    : "未打开文件";
  $("#refresh-project").hidden = !source?.project;
  $("#refresh-project").disabled = state.busy || state.layerBusy;
  for (const k of ["normal", "depth"]) {
    const artifact = source?.docId && discovery.session?.docId === source.docId && discovery.session.artifacts.get(k);
    $("#" + k + "-status").textContent = ['error', 'stale'].includes(artifact?.status)
      ? artifact.error || '产物已过期' : source?.[k]
      ? source.project
        ? source.project.kind === 'example' ? "项目贴图 · 已绑定" : "管线产物 · 已绑定"
        : source[k].name || "已绑定"
      : source?.project
        ? source.project.files[k].available
          ? "图层已更改 · 已暂停"
          : "待管线生成"
        : state.waitingProject
          ? "待管线生成"
          : "未绑定";
  }
  $("#map-validity").hidden =
    !source || source.layerKey === "baseline" || !!source.normal;
  $("#map-validity").textContent = source?.project
    ? source.project.files?.normal.available ||
      source.project.files?.depth.available
      ? "图层已更改；还原后恢复管线贴图"
      : "图层已更改；贴图待管线生成"
    : "图层已更改，请为当前合成图更新贴图";
  sync();
}
function begin(message, projectOpening = false) {
  state.busy = true;
  state.projectOpening = projectOpening;
  const id = ++state.generation;
  $("#loading").hidden = false;
  $("#loading").textContent = message;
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
      state.followHead = false;
    }
    state.waitingProject = null;
    source.docId ??= Symbol("document");
    if (source.docId !== state.source?.docId) { headMotion.reset(); followInput.stop(); }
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
    for (const key of ['name', 'sample', 'project', 'folder', 'preview', 'nineStage', 'nineLevel']) u.searchParams.delete(key);
    if (source.sample) u.searchParams.set("name", source.sample);
    history.replaceState(null, "", u);
  }
  if (reset) void layers.open(source);
}
function closeDiscovery() {
  discovery.close();
  physics.clear();
  void nineAxis.load(null, false, null);
  void bodyNineAxis.load(null, null);
}
$("#close-document").onclick = () => {
  closeDiscovery();
  surfaces.clear();
  layers.clear();
  state.generation++;
  state.busy = false;
  state.projectOpening = false;
  state.source = null;
  state.shadowsEnabled = true;
  state.followHead = false;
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
  for (const key of ['preview', 'nineStage', 'nineLevel']) u.searchParams.delete(key);
  history.replaceState(null, "", u);
};
// Files are not opened by dropping; keep a stray drop from navigating away from the editor.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());
async function openJianma() {
  const id = begin("正在打开 Jianma…");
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
  for (const key of ['preview', 'nineStage']) if (selection[key]) query.set(key, selection[key]);
  return get('./api/studio/project?' + query, signal);
}

function reloadBlocked() {
  return layers.undo.length || layers.redo.length || layers.pending || nineAxis.editing;
}

async function deliverModels(session, project, force = false) {
  const { docId } = session;
  const bindings = session.artifacts.get('bindings');
  const bindingsVersion = bindings?.status === 'ready' && bindings.key === revision(project.files?.bindings) ? project.files.bindings.version : null;
  nineAxis.selectionIntent = session.selection;
  async function head() {
    await session.update('nineAxis', project.nineAxis, async entry => {
      const current = nineAxis.docId === docId;
      if (!force && current && !nineAxis.loadError && entry?.available && nineAxis.doc && nineAxis.project.nineAxis.path === entry.path && nineAxis.version === entry.version) return;
      const retained = () => Object.assign(Error('头部有新版本，已保留当前编辑'), { artifactStatus: 'stale' });
      if (!force && current && nineAxis.editing) throw retained();
      const previous = nineAxis.doc;
      const installed = await nineAxis.refresh(project, docId, force, bindingsVersion);
      if (!session.active) return;
      if (previous !== nineAxis.doc) physics.clear();
      if (nineAxis.loadError) throw nineAxis.loadError;
      if (entry?.available && !installed) throw retained();
    });
    if (!session.active) return;
    const doc = nineAxis.doc;
    const matchesHead = doc && nineAxis.project?.nineAxis?.path === project.nineAxis?.path && nineAxis.version === project.nineAxis?.version;
    const attachment = entry => !matchesHead && entry?.available
      ? { ...entry, available: false, status: 'stale', error: '等待匹配的头部模型' } : entry;
    const coupling = session.update('headCoupling', attachment(project.headCoupling), async entry => {
      let value = null;
      try {
        if (entry?.available) value = validateHeadCouplingDocument(await (await artifactResponse(project.folder, entry)).json());
      } catch (error) {
        if (session.active && nineAxis.doc === doc && nineAxis.couplingDoc) nineAxis.setCoupling(null);
        throw error;
      }
      if (session.active && nineAxis.doc === doc) nineAxis.setCoupling(doc?.headRoll ? value : null);
    }, doc);
    await deliveries([coupling, session.update('physics', attachment(project.physics), entry => physics.load(project, doc, entry), doc)]);
  }
  async function body() {
    const entry = project.bodyGeometryVersion ? { ...project.bodyNineAxis, version: project.bodyGeometryVersion } : project.bodyNineAxis;
    const geometry = session.update('bodyNineAxis', entry, async () => {
      await bodyNineAxis.load(project, docId, entry, bindingsVersion);
      if (bodyNineAxis.loadError) throw bodyNineAxis.loadError;
    });
    const records = project.bodyRecords ?? {};
    for (const key of session.artifacts.keys()) {
      if (key.startsWith('body.') && !Object.hasOwn(records, key.slice(5))) session.artifacts.delete(key);
    }
    const loadRecord = async ([name, record]) => {
      const result = await session.update('body.' + name, record, () => record.available
        ? get('./api/studio/body-nine-axis/record?' + new URLSearchParams({
            folder: project.folder, model: entry.path, key: name, version: record.version,
          })) : undefined);
      await geometry;
      if (session.active && bodyNineAxis.doc && bodyNineAxis[name] !== result.value) {
        bodyNineAxis.installRecord(name, result.value);
        if (name === 'rig') cameraFocus.refit();
      }
    };
    await deliveries([geometry, ...Object.entries(records).map(loadRecord)]);
  }
  await deliveries([head(), body()]);
}

async function updateProjectionLayers(session, project) {
  const record = session.artifacts.get('bindings');
  const version = record?.status === 'ready' ? project.files.bindings.version : null;
  const body = { ...project.bodyNineAxis, version: project.bodyGeometryVersion ?? project.bodyNineAxis?.version };
  await deliveries([[nineAxis, 'nine-axis', project.nineAxis], [bodyNineAxis, 'body-nine-axis', body]].map(([panel, kind, entry]) => {
    if (panel.docId !== session.docId || !panel.doc || !entry?.available || panel.version !== entry.version) return;
    return session.update(kind + '.projections', version ? project.files.bindings : null,
      () => refreshModelProjections(panel, project, kind, entry, version), panel.doc);
  }));
}

function reportArtifacts(session) {
  const labels = { nineAxis: '头部九轴', bodyNineAxis: '身体九轴', physics: '物理', headCoupling: '头部联动', normal: '法线', depth: '深度', bindings: '投影关系' };
  const issues = Object.entries(session.statuses())
    .filter(([, entry]) => ['error', 'stale'].includes(entry.status))
    .map(([key, entry]) => (labels[key] ?? key) + ' · ' + (entry.error || '产物已过期'));
  if (session.deferred) issues.unshift('画稿有新版本，已保留当前编辑');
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
  if (session.rejectedDocument === revision(project.files.document)) project = fallbackProject(project, previous.nineAxis.error);
  if (!state.source || revision(previous.files.document) !== revision(project.files.document)) {
    session.deferred = !!state.source && !!reloadBlocked();
    reportArtifacts(session);
    if (session.deferred || !project.files.document.available) {
      if (state.source) {
        const headMatches = revision(previous.nineAxis) === revision(project.nineAxis);
        const bodyMatches = previous.bodyGeometryVersion === project.bodyGeometryVersion && previous.bodyNineAxis?.path === project.bodyNineAxis?.path;
        await deliverModels(session, { ...previous,
          physics: headMatches ? project.physics : previous.physics, headCoupling: headMatches ? project.headCoupling : previous.headCoupling,
          bodyRecords: bodyMatches ? project.bodyRecords : previous.bodyRecords });
      }
      return;
    }
    const candidate = await prepareDocument(project, session.selection, !retry, pageLifetime.signal);
    if (!session.active || state.projectOpening || reloadBlocked()) return;
    if (state.source && revision(previous.files.document) === revision(candidate.source.project.files.document)) {
      // A corrupt optional model KRA fell back to the already installed base.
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
  if (session.active) await updateProjectionLayers(session, project);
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
nineAxis.restoreModel = async () => {
  const session = discovery.session;
  if (!session) return;
  await session.pending;
  if (!session.active) return;
  session.artifacts.delete('nineAxis');
  return discovery.refresh(() => deliverModels(session, session.project, true));
};

async function openProject(folder, selection = {}) {
  if (discovery.session?.project.folder === folder && state.source) {
    if (state.projectOpening) finish(++state.generation);
    await discovery.refresh(); $('#task-dialog').close(); return;
  }
  const id = begin('正在打开项目…', true);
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
        throw Error(project.name + '：角色组装结果尚未生成');
      }
      const candidate = await prepareDocument(project, selection, !retry, pageLifetime.signal);
      if (id !== state.generation) return;
      const requested = new URLSearchParams(location.search).get('workspace');
      const workspace = workspaces.includes(requested) ? requested : project.previewMode === 'mask' ? 'mask' : 'lighting';
      $('#task-dialog').close();
      commitProject(candidate, workspace);
    });
  } catch (error) {
    if (id === state.generation) { $('#project-status').textContent = error.message; toast(error.message); }
  } finally { finish(id); }
}

function projectURL(project, selection = {}) {
  const u = new URL(location.href);
  for (const key of ['name', 'sample', 'project', 'folder', 'preview', 'nineStage', 'nineLevel']) u.searchParams.delete(key);
  if (project.inDirectory) u.searchParams.set('project', project.name);
  else u.searchParams.set('folder', project.folder);
  for (const key of ['preview', 'nineStage', 'nineLevel']) if (selection[key]) u.searchParams.set(key, selection[key]);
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
  const folder = await pickServerPath({ get, esc, icon: (name) => name === 'folder' ? '▸' : name === 'close' ? '×' : '·', kind: 'dir',
    path: $('#project-directory').textContent, title: '选择基准文件夹', note: '列出该文件夹下的任务（含 run.json），进入后点「选择此目录」。' });
  if (!folder) return;
  setProjectBase(folder);
  void chooseProject();
}
async function chooseProject() {
  const generation = ++projectListGeneration;
  if (!$("#task-dialog").open) $("#task-dialog").showModal();
  $("#project-list").replaceChildren();
  $("#project-status").textContent = "正在读取项目…";
  const addProject = (label, open, rename) => {
    const button = document.createElement('button');
    button.className = 'project-item';
    button.textContent = label;
    button.onclick = open;
    if (rename) {
      const row = document.createElement('div'); row.className = 'project-item-row';
      const edit = document.createElement('button'); edit.className = 'project-name-edit'; edit.textContent = '✎';
      edit.title = '修改显示名称'; edit.setAttribute('aria-label', `修改 ${label} 的显示名称`);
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
      toast(data.error + '，已恢复默认基准文件夹');
      response = await fetch('./api/studio/projects'); data = await response.json();
    }
    if (generation !== projectListGeneration) return;
    if (!response.ok) throw Error(data.error || response.statusText);
    const isDefault = data.directory === data.default;
    $("#project-directory").textContent = data.directory;
    $("#project-base-reset").hidden = !base;
    $("#project-status").textContent = data.projects.length ? "选择项目，加载图层和贴图" : "该文件夹中还没有任务";
    for (const project of data.projects) {
      const label = project.displayName || project.name;
      // Display names are kept with the run directory's tasks only.
      addProject(label, () => void openProject(project.folder),
        isDefault ? () => editProjectName(project.name, label, data.directory) : undefined).dataset.project = project.name;
    }
  } catch (e) {
    if (generation === projectListGeneration)
      $("#project-status").textContent = e.message;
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
  if (folder) return openProject(folder, Object.fromEntries(['preview', 'nineStage', 'nineLevel'].map(key => [key, requested.get(key)])));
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
  followInput.stop();
  pointer = null;
  nineAxis.viewDrag?.();
  nineAxis.endPadDrag();
  bodyNineAxis.clearLeanKeys();
  physics.pauseClock();
  cancelAnimationFrame(studioFrame);
  studioFrame = undefined;
  if (event.persisted) return;
  state.generation++;
  projectListGeneration++;
  pageLifetime.abort();
  closeDiscovery();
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
  nineAxis: nineAxis.diagnostics(),
  bodyNineAxis: bodyNineAxis.diagnostics(),
  motionPreview,
  presentation: plan.backend,
  artifacts: discovery.session?.statuses(),
  camera: { mode: cameraFocus.mode, focused: cameraFocus.focused, moving: cameraFocus.moving, zoom: stage.zoom, pan: [...stage.pan] },
  viewScale: stage.viewScale(),
  physics: physics.diagnostics(),
  surface: surfaces.diagnostics(),
  renderer: rendererVersion,
  document: state.source?.name,
  sample: state.source?.sample,
  project: state.source?.project?.name,
  workspace: state.workspace,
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
  effects: { shadows: state.shadowsEnabled, follow: state.followHead, shadowOverlay: !!shadowPreview, posed: stage.posed },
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
