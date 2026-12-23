import { t, tHtml } from '../i18n.js';
import {
  layerState,
  stateKey,
  layerTree,
  layerTypes,
  blends,
  normalizeLayerUuid,
} from "./layer-model.js";
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const eye =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z"/><circle cx="10" cy="10" r="2.5"/></svg>';
async function api(operation, data) {
  const r = await fetch("./api/studio/layers/" + operation, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const value = await r.json();
  if (!r.ok) throw Error(value.error || r.statusText);
  return value;
}
export class LayerPanel {
  constructor({ composite, changed, busy, error, rendered, graphReady, gpu, canEdit, manualEdit }) {
    this.callbacks = { composite, changed, busy, error, rendered, graphReady, gpu, canEdit, manualEdit };
    this.epoch = 0;
    this.layers = [];
    this.original = [];
    this.ackFrame = null;
    this.renderedRevision = null;
    this.collapsed = new Set();
    this.undo = [];
    this.redo = [];
    $("#layer-filter").oninput = () => this.render();
    $("#layers").onclick = (e) => {
      const row = e.target.closest("[data-layer]");
      if (!row) return;
      const l = this.layers.find((l) => l.id === row.dataset.layer);
      if (e.target.closest("[data-fold]")) {
        this.collapsed.has(l.id)
          ? this.collapsed.delete(l.id)
          : this.collapsed.add(l.id);
      } else if (e.target.closest("[data-eye]") && this.editable) {
        this.setVisible(l.id, !l.visible);
      } else this.selected = l.id;
      this.render();
    };
    for (const id of ["layer-opacity", "layer-opacity-number"]) {
      const el = $("#" + id);
      el.addEventListener(id === "layer-opacity" ? "input" : "change", () => {
        if (el.value === "" || !Number.isFinite(el.valueAsNumber))
          return this.render();
        this.change(
          this.selected,
          "opacity",
          Math.round(Math.max(0, Math.min(100, el.valueAsNumber)) * 2.55),
          id === "layer-opacity",
        );
      });
      if (id === "layer-opacity")
        el.onchange = () => {
          this.gesture = false;
          if (!this.isLivePreview) void this.flush();
        };
    }
    $("#layer-blend").onchange = (e) =>
      this.change(this.selected, "blend", e.target.value);
    $("#layer-inherit").onchange = (e) =>
      this.change(this.selected, "inheritAlpha", e.target.checked);
    $("#layer-passthrough").onchange = (e) =>
      this.change(this.selected, "passThrough", e.target.checked);
    $("#layer-undo").onclick = () => this.history(this.undo, this.redo);
    $("#layer-redo").onclick = () => this.history(this.redo, this.undo);
    $("#layer-restore").onclick = () => {
      if (!this.editable) return;
      this.callbacks.manualEdit?.();
      this.undo.push(layerState(this.layers));
      this.redo = [];
      this.assign(this.original);
      this.queue();
    };
    $("#layer-retry").onclick = () => {
      if (this.retryAction === "frame") void this.flush();
      else if (this.owner && !this.loading) void this.connect(this.owner);
    };
    this.render();
  }
  get gpu() { return this.callbacks.gpu(); }
  get isLivePreview() { return !!this.gpu; }
  get editable() {
    return this.layers.length > 0 && this.callbacks.canEdit() && (!!this.session || this.isLivePreview);
  }
  get ackRevision() {
    return this.ackFrame?.revision ?? null;
  }
  get framePending() {
    return this.ackRevision !== this.renderedRevision;
  }
  get hasLayerChanges() {
    return !!this.ackFrame && stateKey(this.layers) !== stateKey(this.ackFrame.layers);
  }
  release(session) {
    if (session) void api("close", { session }).catch(() => {});
  }
  pause() {
    this.paused = true;
    this.gesture = false;
    clearTimeout(this.timer);
    this.frameRead?.abort();
  }
  resume() {
    this.paused = false;
    this.render();
    if (!this.working) this.syncStaticComposite();
  }
  clear(beacon = false) {
    this.epoch++;
    this.frameRead?.abort();
    clearTimeout(this.timer);
    if (this.session) {
      if (beacon)
        navigator.sendBeacon(
          "./api/studio/layers/close",
          new Blob([JSON.stringify({ session: this.session })], {
            type: "application/json",
          }),
        );
      else this.release(this.session);
    }
    this.session = null;
    this.owner = null;
    this.renderedLayers = [];
    this.layers = [];
    this.original = [];
    this.rigLayerStates = null;
    this.ackFrame = null;
    this.renderedRevision = null;
    this.undo = [];
    this.redo = [];
    this.selected = null;
    this.collapsed.clear();
    this.loading = this.working = this.gesture = false;
    this.message = "";
    this.retryAction = null;
    this.callbacks.busy(false);
    this.render();
  }
  async open(owner) {
    this.clear();
    this.owner = owner;
    if (!/\.(kra|psd)$/i.test(owner.name)) return;
    // Populate local layer graph from saved metadata immediately so live GPU
    // preview can toggle layer visibility and styles without waiting on Krita.
    const parents = [];
    this.layers = (owner.savedLayers || owner.layers || []).map((l, i) => {
      const id = l.uuid || "saved" + i;
      const parentId = l.depth ? parents[l.depth - 1] : null;
      parents[l.depth] = id;
      const type = l.type || (l.group ? "grouplayer" : "paintlayer");
      const group = l.group ?? type === "grouplayer";
      return {
        ...l,
        id,
        uuid: l.uuid ?? null,
        parentId,
        type,
        mask: l.mask ?? type.endsWith("mask"),
        group,
        opacity: Math.round((l.opacity ?? 1) * 255),
        blend: l.blend || "normal",
        inheritAlpha: !!l.inheritAlpha,
        passThrough: group ? !!l.passThrough : null,
      };
    });
    this.original = layerState(this.layers);
    this.renderedLayers = this.original;
    this.selected = this.layers.find((l) => !l.mask)?.id ?? null;
    return this.connect(owner);
  }
  async connect(owner) {
    if (this.session) this.release(this.session);
    this.session = this.ackFrame = null;
    const epoch = this.epoch;
    this.loading = true;
    this.message = () => t('layerPanel.loading');
    this.callbacks.graphReady?.();
    this.render();
    try {
      const availability = await fetch("./api/studio/layers").then((r) =>
        r.json(),
      );
      if (epoch !== this.epoch) return;
      if (!availability.available)
        throw Error(t('layerPanel.readonly'));
      const r = await fetch(
        "./api/studio/layers/open?format=" +
          owner.name.split(".").at(-1).toLowerCase(),
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: owner.file,
        },
      );
      const data = await r.json();
      if (!r.ok) throw Error(data.error || r.statusText);
      if (epoch !== this.epoch) {
        this.release(data.session);
        return;
      }
      // Preserve any local live-preview edits and undo/redo history made before Krita session opened.
      const localById = new Map(this.layers.map((l) => [l.id, l]));
      const localBaseline = new Map(this.original.map((l) => [l.id, l]));
      const localDiffs = new Map();
      for (const layer of this.layers) {
        const before = localBaseline.get(layer.id);
        const key = normalizeLayerUuid(layer.uuid ?? layer.id);
        if (!before || !key) continue;
        const patch = {};
        for (const field of ["visible", "opacity", "blend", "inheritAlpha", "passThrough"]) {
          if (layer[field] !== before[field]) patch[field] = layer[field];
        }
        if (Object.keys(patch).length) localDiffs.set(key, patch);
      }
      const prevSelectedUuid = normalizeLayerUuid(
        this.layers.find((l) => l.id === this.selected)?.uuid ?? this.selected,
      );
      const remapHistory = (stack) =>
        stack.map((snapshot) => {
          const byUuid = new Map();
          for (const row of snapshot) {
            const local = localById.get(row.id);
            const key = normalizeLayerUuid(local?.uuid ?? row.id);
            if (key) byUuid.set(key, row);
          }
          return data.layers.map((layer) => {
            const key = normalizeLayerUuid(layer.uuid ?? layer.id);
            const matched = key ? byUuid.get(key) : null;
            return matched ? { ...matched, id: layer.id } : layerState([layer])[0];
          });
        });
      this.session = data.session;
      this.ackFrame = data;
      this.renderedRevision = stateKey(this.renderedLayers) === stateKey(this.original) && owner.layerKey === 'baseline' ? data.revision : null;
      this.original = layerState(data.layers);
      if (this.renderedRevision !== null) this.renderedLayers = this.original;
      this.layers = data.layers.map((layer) => {
        const key = normalizeLayerUuid(layer.uuid ?? layer.id);
        const patch = key ? localDiffs.get(key) : null;
        return { ...layer, ...patch };
      });
      this.undo = remapHistory(this.undo);
      this.redo = remapHistory(this.redo);
      this.selected =
        this.layers.find((l) => normalizeLayerUuid(l.uuid ?? l.id) === prevSelectedUuid)?.id ??
        this.layers.find((l) => !l.mask)?.id ??
        null;
      this.callbacks.changed(owner, data.layers);
      this.callbacks.graphReady?.();
      this.message = () => t('layerPanel.krita');
      this.syncStaticComposite();
    } catch (e) {
      if (epoch === this.epoch) {
        this.message = e.message;
        this.retryAction = "reopen";
      }
    } finally {
      if (epoch === this.epoch) {
        this.loading = false;
        this.render();
      }
    }
  }
  assign(values) {
    const map = new Map(values.map((v) => [v.id, v]));
    this.layers = this.layers.map((l) => ({ ...l, ...map.get(l.id) }));
  }
  setRigLayerStates(states) {
    const previous = this.rigLayerStates;
    this.rigLayerStates = states instanceof Map && states.size ? states : null;
    // Pose changes only affect badges. A full render also invalidates the rig
    // through callbacks.rendered and replaces every thumbnail and eye button.
    if (this.paused || !this.rigRows) return;
    for (const uuid of new Set([...previous?.keys() ?? [], ...this.rigLayerStates?.keys() ?? []])) {
      const entry = this.rigRows.get(uuid);
      if (entry) this.updateRigRow(entry, this.isLivePreview ? this.rigLayerStates?.get(uuid) : null);
    }
  }
  updateRigRow({ layer, row, badge }, state) {
    const disabled = !!state && !state.enabled;
    const hidden = !!state?.enabled && !state.visible && layer.visible && !layer.inheritedHidden;
    const shown = !!(state?.enabled && state.visible && (!layer.visible || layer.inheritedHidden));
    const opacity = state?.enabled && state.visible && state.drivenOpacity
      ? `${Math.round(state.opacity * 100)}%` : "";
    const base = layer.type === "selectionmask" ? t('layerPanel.selection')
      : !layer.visible ? (layer.mask ? t('layerPanel.disabled') : t('layerPanel.hidden'))
      : layer.inheritedHidden ? t('layerPanel.parentHidden') : layer.mask ? t('layerPanel.enabled') : t('layerPanel.visible');
    const reason = disabled ? t('layerPanel.outside') : hidden ? t('layerPanel.hiddenByParam')
      : shown ? t('layerPanel.shownByParam') : opacity ? t('layerPanel.opacity') + opacity : "";
    const text = disabled ? t('layerPanel.outOfRange') : hidden ? t('layerPanel.hide') : shown ? t('layerPanel.show')
      : opacity || (layer.mask ? "M" : layer.group ? t('layerModel.group') : layer.inheritAlpha ? "α" : "");
    const title = `${layer.name} · ${layerTypes[layer.type] || layer.type} · ${base}${reason ? " · " + reason : ""}`;
    if (row.title === title) return;
    row.title = title;
    row.classList.toggle("param-disabled", disabled);
    row.classList.toggle("param-hidden", hidden);
    row.classList.toggle("param-shown", shown);
    badge.classList.toggle("param-badge", !!reason);
    badge.textContent = text;
  }
  supportsLayer(layer) {
    return !this.isLivePreview || !!this.gpu?.supportedLayers?.has(normalizeLayerUuid(layer.uuid ?? layer.id));
  }
  get frameLayers() {
    if (this.isLivePreview || !this.renderedLayers?.length) return this.layers;
    const frame = new Map(this.renderedLayers.map(layer => [layer.id, layer]));
    return this.layers.map(layer => ({ ...layer, ...frame.get(layer.id) }));
  }

  get displayedLayers() {
    const rows = this.frameLayers;
    if (!this.hiddenByEffect?.size) return rows;
    return rows.map(layer => this.hiddenByEffect.has(normalizeLayerUuid(layer.uuid)) ? { ...layer, visible: false } : layer);
  }

  canToggleEye(layer) {
    if (!this.editable || !layer || layer.type === "selectionmask") return false;
    if (this.hiddenByEffect?.has(normalizeLayerUuid(layer.uuid))) return false;
    if (this.isLivePreview && !this.supportsLayer(layer)) return false;
    if (this.isLivePreview && layer.mask) {
      const parent = this.layers.find((row) => row.id === layer.parentId);
      if (!parent?.group || layer.type !== "transparencymask") return false;
    }
    return true;
  }
  captureVisibilityMap() {
    const out = new Map();
    for (const layer of this.layers) {
      if (layer.type === "selectionmask") continue;
      const key = normalizeLayerUuid(layer.uuid ?? layer.id) || String(layer.id ?? "");
      if (key) out.set(key, !!layer.visible);
    }
    return out;
  }
  applyVisibilityMap(visibilityByKey) {
    if (!this.editable || !this.layers.length || !visibilityByKey?.size) return false;
    let changed = false;
    for (const layer of this.layers) {
      if (layer.type === "selectionmask") continue;
      const key = normalizeLayerUuid(layer.uuid ?? layer.id) || String(layer.id ?? "");
      if (!key || !visibilityByKey.has(key)) continue;
      const next = !!visibilityByKey.get(key);
      if (layer.visible !== next) {
        layer.visible = next;
        changed = true;
      }
    }
    if (changed) this.queue();
    else this.render();
    return changed;
  }
  setVisible(id, visible) {
    const row = this.layers.find((layer) => layer.id === id);
    if (!this.canToggleEye(row)) return;
    if (row.visible === visible) this.render();
    else {
      this.callbacks.manualEdit?.();
      this.change(id, "visible", visible);
    }
  }
  setVisibleByUuids(docId, targets) {
    if (!docId || this.owner?.docId !== docId || !this.layers.length || !targets?.size) return false;
    const baseline = new Map(this.original.map((l) => [l.id, l]));
    const changes = [];
    for (const layer of this.layers) {
      if (layer.type === "selectionmask") continue;
      const key = normalizeLayerUuid(layer.uuid ?? layer.id);
      if (!key || !targets.has(key)) continue;
      const desired = targets.get(key);
      const next = desired === "original" ? (baseline.get(layer.id)?.visible ?? true) : !!desired;
      if (layer.visible !== next) changes.push([layer, next]);
    }
    if (!changes.length) return false;
    this.undo.push(layerState(this.layers));
    if (this.undo.length > 50) this.undo.shift();
    this.redo = [];
    for (const [layer, next] of changes) layer.visible = next;
    this.queue();
    return true;
  }
  change(id, key, value, gesture = false) {
    const l = this.layers.find((l) => l.id === id);
    if (
      !this.editable ||
      !l || !this.supportsLayer(l) ||
      l[key] === value ||
      l.type === "selectionmask"
    )
      return;
    if (!gesture || !this.gesture) {
      this.undo.push(layerState(this.layers));
      if (this.undo.length > 50) this.undo.shift();
    }
    this.gesture = gesture;
    this.redo = [];
    l[key] = value;
    this.queue();
  }
  select(id) {
    const row = this.layers.find((l) => l.id === id);
    if (!row) return;
    this.selected = id;
    $("#layer-filter").value = "";
    let parent = row.parentId;
    while (parent) {
      this.collapsed.delete(parent);
      parent = this.layers.find((l) => l.id === parent)?.parentId;
    }
    this.render();
    [...document.querySelectorAll("[data-layer]")]
      .find((el) => el.dataset.layer === id)
      ?.scrollIntoView({ block: "nearest" });
  }
  history(from, to) {
    if (!from.length || !this.editable) return;
    this.callbacks.manualEdit?.();
    to.push(layerState(this.layers));
    this.assign(from.pop());
    this.queue();
  }
  onPreviewModeChanged() {
    if (this.isLivePreview) {
      clearTimeout(this.timer);
      if (!this.working) this.callbacks.busy(false);
    }
    this.render();
    if (!this.isLivePreview) this.syncStaticComposite();
  }
  syncStaticComposite() {
    if (
      this.session &&
      !this.isLivePreview &&
      (this.hasLayerChanges || this.framePending)
    ) {
      this.queue();
    }
  }
  queue() {
    if (this.paused) return;
    if (this.isLivePreview || !this.session) {
      clearTimeout(this.timer);
      if (!this.working) this.callbacks.busy(false);
      this.render();
      return;
    }
    this.retryAction = null;
    this.message = () => t('layerPanel.rendering');
    this.callbacks.busy(true);
    this.render();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 180);
  }
  async renderAcknowledgedFrame(epoch, signal) {
    const frame = this.ackFrame;
    let color = null;
    if (!frame.baseline) {
      const r = await fetch(this.assetURL(), { signal });
      if (!r.ok) throw Error(t('layerPanel.failed'));
      color = await r.blob();
    }
    if (signal.aborted || epoch !== this.epoch || this.hasLayerChanges || this.isLivePreview) return;
    const installed = await this.callbacks.composite(this.owner, frame, color, signal);
    if (epoch === this.epoch && installed) {
      this.renderedRevision = frame.revision;
      this.renderedLayers = layerState(frame.layers);
    }
  }
  async flush() {
    clearTimeout(this.timer);
    if (this.paused || this.working || !this.session) return;
    if (this.isLivePreview) {
      this.callbacks.busy(false);
      return;
    }
    const epoch = this.epoch;
    this.working = true;
    this.retryAction = null;
    this.callbacks.busy(true);
    let retryAction;
    try {
      while (!this.paused && epoch === this.epoch && !this.isLivePreview) {
        if (this.hasLayerChanges) {
          retryAction = "reopen";
          const desired = layerState(this.layers);
          const data = await api("edit", {
            session: this.session, revision: this.ackRevision, state: desired,
          });
          if (epoch !== this.epoch) return;
          this.ackFrame = data;
          if (stateKey(desired) !== stateKey(this.layers)) continue;
          this.assign(layerState(data.layers));
        }
        if (this.paused || !this.framePending || this.isLivePreview) break;
        retryAction = "frame";
        const read = this.frameRead = new AbortController();
        try {
          await this.renderAcknowledgedFrame(epoch, read.signal);
        } catch (e) {
          // A newer edit supersedes this frame even when its read failed.
          if (read.signal.aborted || this.hasLayerChanges) continue;
          throw e;
        } finally {
          if (this.frameRead === read) this.frameRead = null;
        }
      }
      if (epoch === this.epoch) this.message = () => t('layerPanel.krita');
    } catch (e) {
      if (epoch === this.epoch) {
        this.message = e.message;
        this.retryAction = retryAction;
        this.callbacks.error(e.message);
      }
    } finally {
      if (epoch === this.epoch) {
        this.working = false;
        this.callbacks.busy(false);
        this.render();
      }
    }
  }
  assetURL(kind = "png") {
    return (
      "./studio-layer-asset?" +
      new URLSearchParams({
        session: this.session,
        revision: this.ackRevision,
        kind,
      })
    );
  }
  get pending() {
    return (
      this.loading ||
      this.working ||
      (!!this.session &&
        !this.isLivePreview &&
        (this.hasLayerChanges || this.framePending))
    );
  }
  render(labelsOnly = false) {
    if (this.paused) return;
    if (!labelsOnly) this.callbacks.rendered?.();
    const editable = this.editable;
    const live = this.isLivePreview;
    const rows = layerTree(
        this.displayedLayers,
        this.collapsed,
        $("#layer-filter").value,
      ),
      selected = this.layers.find((l) => l.id === this.selected);
    const masks = this.layers.filter((l) => l.mask).length;
    $("#layer-count").textContent = this.layers.length
      ? t('layerPanel.count', { value: this.layers.length - masks, total: masks ? " · " + masks + t('layerPanel.masks') : "" })
      : "0";
    const list = $("#layers"),
      scroll = list.scrollTop;
    const shown = rows.filter(l => l.shown);
    list.innerHTML = shown
      .map(l => {
        return `<div class="layer-row ${l.id === this.selected ? "selected" : ""} ${!l.visible ? "hidden-layer" : ""} ${l.inheritedHidden ? "inherited-hidden" : ""} ${l.mask ? "mask-layer" : ""}" data-layer="${esc(l.id)}" role="listitem" style="--depth:${Math.min(l.depth, 12)}">
        <button class="layer-eye" data-eye aria-label="${esc((l.mask ? t('layerPanel.enableMask') : t('layerPanel.showLayer')) + l.name)}" aria-pressed="${l.visible}" ${!this.canToggleEye(l) ? "disabled" : ""}>${eye}${!l.visible ? "<i></i>" : ""}</button>
        <button class="layer-fold" data-fold aria-label="${this.collapsed.has(l.id) ? tHtml('layerPanel.expand') : tHtml('layerPanel.collapse')} ${esc(l.name)}" ${l.hasChildren ? "" : "disabled"}>${l.hasChildren ? (this.collapsed.has(l.id) ? "▸" : "▾") : ""}</button>
        <button class="layer-select" aria-label="${tHtml('layerPanel.select', { value: l.name })}" aria-pressed="${l.id === this.selected}">${l.thumbnail ? `<img src="${l.thumbnail}" alt="" loading="lazy">` : `<span class="layer-thumb">${l.group ? "▱" : "▧"}</span>`}<span class="layer-name">${esc(l.name)}</span><span class="layer-badge"></span></button></div>`;
      })
      .join("");
    this.rigRows = new Map();
    shown.forEach((layer, index) => {
      const row = list.children[index];
      const entry = { layer, row, badge: row.querySelector(".layer-badge") };
      const uuid = normalizeLayerUuid(layer.uuid ?? layer.id);
      this.rigRows.set(uuid, entry);
      this.updateRigRow(entry, live ? this.rigLayerStates?.get(uuid) : null);
    });
    list.scrollTop = scroll;
    const awaiting = !live && stateKey(this.layers) !== stateKey(this.renderedLayers ?? []);
    $("#layer-note").textContent = live && this.layers.length
      ? t('layerPanel.gpu')
      : (awaiting ? t('layerPanel.pending') : "") + (typeof this.message === 'function' ? this.message() : this.message ||
        (this.owner ? t('layerPanel.flat') : t('controls.edit')));
    $("#layer-retry").textContent = this.retryAction === "frame" ? t('layerPanel.retry') : t('controls.retry');
    $("#layer-retry").hidden = live || this.loading || this.working || !this.retryAction;
    $("#layer-undo").disabled =
      !editable || !this.undo.length;
    $("#layer-redo").disabled =
      !editable || !this.redo.length;
    $("#layer-restore").disabled =
      !editable ||
      stateKey(this.layers) === stateKey(this.original);
    $("#layer-properties").hidden = !selected || !editable || !this.supportsLayer(selected);
    if ($("#layer-properties").hidden) return;
    $("#layer-selected").textContent = selected.name;
    $("#layer-kind").textContent = layerTypes[selected.type] || selected.type;
    $("#layer-mask-hint").hidden = !selected.mask;
    $("#layer-mask-hint").textContent =
      selected.type === "selectionmask"
        ? t('layerPanel.selectionHint')
        : t('layerPanel.eyeHint');
    $("#layer-paint-properties").hidden = !!selected.mask;
    if (!labelsOnly) $("#layer-opacity").value = $("#layer-opacity-number").value = Math.round(
      selected.opacity / 2.55,
    );
    $("#layer-opacity").disabled = $("#layer-opacity-number").disabled =
      !!selected.passThrough;
    const modes = live
      ? Object.fromEntries(this.gpu.supportedBlends.map(id => [id, blends[id]]))
      : { ...blends };
    if (!modes[selected.blend])
      modes[selected.blend] = t('layerPanel.original') + selected.blend;
    $("#layer-blend").innerHTML = Object.entries(modes)
      .map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`)
      .join("");
    $("#layer-blend").value = selected.blend;
    $("#layer-blend").disabled = !!selected.passThrough;
    $("#layer-inherit").checked = selected.inheritAlpha;
    $("#layer-inherit").disabled = false;
    $("#layer-passthrough-row").hidden = !selected.group;
    $("#layer-passthrough").checked = !!selected.passThrough;
    $("#layer-passthrough").disabled = false;
  }
}
