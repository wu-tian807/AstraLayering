export const layerFields = [
  "visible",
  "opacity",
  "blend",
  "inheritAlpha",
  "passThrough",
];
export function layerState(layers) {
  return layers.map((l) =>
    Object.fromEntries([["id", l.id], ...layerFields.map((k) => [k, l[k]])]),
  );
}
export function stateKey(layers) {
  return JSON.stringify(layerState(layers));
}

export function layerTree(layers, collapsed = new Set(), query = "") {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const matched = new Set();
  const parents = new Set(layers.map((l) => l.parentId));
  if (query)
    for (const l of layers)
      if (l.name.toLowerCase().includes(query.toLowerCase())) {
        let n = l;
        while (n) {
          matched.add(n.id);
          n = byId.get(n.parentId);
        }
      }
  return layers.map((l) => {
    let parent = byId.get(l.parentId),
      inheritedHidden = false,
      folded = false;
    while (parent) {
      inheritedHidden ||= !parent.visible;
      folded ||= collapsed.has(parent.id);
      parent = byId.get(parent.parentId);
    }
    return {
      ...l,
      inheritedHidden,
      shown: query ? matched.has(l.id) : !folded,
      hasChildren: parents.has(l.id),
    };
  });
}
export const layerTypes = {
  paintlayer: "绘画层",
  grouplayer: "组",
  vectorlayer: "矢量层",
  clonelayer: "克隆层",
  filterlayer: "调整层",
  filllayer: "填充层",
  transparencymask: "透明蒙版",
  filtermask: "滤镜蒙版",
  transformmask: "变形蒙版",
  selectionmask: "选区蒙版",
  colorizemask: "着色蒙版",
};
export const blends = {
  normal: "正常",
  add: "线性减淡（加）",
  multiply: "正片叠底",
  screen: "滤色",
  overlay: "叠加",
  darken: "变暗",
  lighten: "变亮",
};

export const normalizeLayerUuid = (value) =>
  value ? String(value).replace(/[{}]/g, "").toLowerCase() : value;

const RIG_BLEND_MAP = { normal: "normal", multiply: "multiply", add: "add", addition: "add", linear_dodge: "add" };

/**
 * Project LayerPanel's base KRA edits (eye toggles, opacity, blend, alphaInherit, passThrough)
 * onto the snapshot's KraLayerSnapshot[] before feeding evaluateRig().
 * No extra override state machine: user edits strictly update base KRA layer state.
 */
export function applyBaseLayersToSnapshot(snapshotLayers, panelLayers, hiddenUuids = null) {
  if (!snapshotLayers?.length) return [];
  if (!panelLayers?.length && !hiddenUuids?.size) return snapshotLayers;

  const panelByUuid = new Map();
  for (const row of panelLayers ?? []) {
    const key = normalizeLayerUuid(row.uuid ?? row.id);
    if (key) panelByUuid.set(key, row);
  }

  const merged = snapshotLayers.map((layer) => {
    const key = normalizeLayerUuid(layer.uuid);
    const edit = panelByUuid.get(key);
    const hidden = hiddenUuids?.has(key) ?? false;
    if (!edit && !hidden) return { ...layer };
    const visible = hidden ? false : (edit?.visible ?? layer.visible);
    const opacity = edit && typeof edit.opacity === "number"
      ? Math.max(0, Math.min(1, edit.opacity / 255))
      : layer.opacity;
    const blendMode = edit?.blend && RIG_BLEND_MAP[edit.blend]
      ? RIG_BLEND_MAP[edit.blend]
      : layer.blendMode;
    const alphaInherit = edit?.inheritAlpha !== undefined ? !!edit.inheritAlpha : layer.alphaInherit;
    return {
      ...layer,
      visible,
      opacity,
      blendMode,
      alphaInherit,
      nativeBlend: RIG_BLEND_MAP[edit?.blend] ?? edit?.blend ?? layer.nativeBlend ?? blendMode,
      passThrough: edit?.passThrough ?? layer.passThrough ?? false,
    };
  });

  const byUuid = new Map(merged.map((l) => [l.uuid, l]));
  const childrenByParent = new Map();
  for (const l of merged) {
    const p = l.parentUuid ?? "";
    const list = childrenByParent.get(p) ?? [];
    list.push(l);
    childrenByParent.set(p, list);
  }

  const collectPaint = (layer, out) => {
    if (layer.nodeType === "paintlayer") out.push(layer.uuid);
    else if (layer.nodeType === "grouplayer") {
      for (const child of childrenByParent.get(layer.uuid) ?? []) collectPaint(child, out);
    }
  };

  const inheritedMap = new Map();
  for (const siblings of childrenByParent.values()) {
    const ordered = [...siblings].sort((a, b) => a.order - b.order);
    const below = [];
    for (const layer of ordered) {
      if (layer.alphaInherit) {
        inheritedMap.set(layer.uuid, [...below]);
      } else if (layer.nodeType === "paintlayer" || layer.nodeType === "grouplayer") {
        collectPaint(layer, below);
      }
    }
  }

  return merged.map((layer) => {
    let effectiveVisible = layer.visible;
    let effectiveOpacity = layer.opacity;
    let cursor = layer.parentUuid;
    while (cursor) {
      const parent = byUuid.get(cursor);
      if (!parent) break;
      if (!parent.visible) effectiveVisible = false;
      effectiveOpacity *= parent.opacity;
      cursor = parent.parentUuid;
    }
    return {
      ...layer,
      effectiveVisible,
      effectiveOpacity,
      alphaInheritedFrom: layer.alphaInherit ? (inheritedMap.get(layer.uuid) ?? []) : [],
    };
  });
}

// Group opacity and alpha inheritance are framebuffer operations. Evaluate the
// local paint once, then let the native group compositor apply its ancestors.
export function rigPaintLayers(layers) {
  return layers.map(l => ({ ...l, effectiveOpacity: l.opacity, alphaInheritedFrom: [] }));
}
