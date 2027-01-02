export const blendNames = ['normal', 'multiply', 'add', 'screen', 'overlay', 'darken', 'lighten'];

function orderedSiblings(layers) {
  const siblings = new Map();
  for (const layer of layers) {
    if (!siblings.has(layer.parentUuid)) siblings.set(layer.parentUuid, []);
    siblings.get(layer.parentUuid).push(layer);
  }
  for (const list of siblings.values()) list.sort((a, b) => a.order - b.order);
  return siblings;
}

// A pass-through group paints into the current buffer. An isolated group
// starts with an empty buffer and contributes only its non-inheriting bases.
// Keep hidden candidates here: a keyform may reveal them later.
export function resolvePaintLayers(layers) {
  const resolved = layers.map(layer => ({ ...layer, alphaInheritedFrom: [] }));
  const siblings = orderedSiblings(resolved);
  function visit(parent, visible, opacity, below, inherit = false) {
    for (const layer of siblings.get(parent) ?? []) {
      layer.effectiveVisible = visible && layer.visible;
      layer.effectiveOpacity = opacity * layer.opacity;
      const atop = inherit || layer.alphaInherit;
      if (atop) layer.alphaInheritedFrom = [...below];
      if (layer.nodeType === 'grouplayer') {
        const pass = layer.passThrough;
        const children = pass ? below : [];
        visit(layer.uuid, layer.effectiveVisible, layer.effectiveOpacity, children, pass && atop);
        if (!pass && !atop) below.push(...children);
      } else if (layer.nodeType === 'paintlayer' && !atop) {
        below.push(layer.uuid);
      }
    }
  }
  visit(null, true, 1, []);
  return resolved;
}

export function paintHierarchy(layers) {
  const siblings = orderedSiblings(layers);
  function bottomPaint(parent) {
    for (const l of siblings.get(parent) ?? []) {
      if (l.nodeType === 'paintlayer') return l;
      if (l.nodeType === 'grouplayer') {
        const first = bottomPaint(l.uuid);
        if (first) return first;
      }
    }
  }
  const groups = new Map();
  for (const layer of layers) {
    if (layer.nodeType !== 'grouplayer' || layer.passThrough || !layer.visible) continue;
    const masks = (siblings.get(layer.uuid) ?? []).filter(m => m.nodeType === 'transparencymask' && m.visible);
    if (masks.length) groups.set(layer.uuid, {
      masks, anchor: bottomPaint(layer.uuid) ?? null, empty: masks.some(m => m.maskBounds === null),
    });
  }
  return { siblings, groups };
}

export function paintStack(layers, byId, overrides) {
  const { siblings, groups } = paintHierarchy(layers);
  function visit(parent, opacity = 1, inherit = false) {
    const nodes = [];
    for (const l of siblings.get(parent) ?? []) {
      const alpha = inherit || l.alphaInherit;
      if (l.nodeType === 'grouplayer') {
        if (!l.visible || !l.opacity || groups.get(l.uuid)?.empty) continue;
        if (l.passThrough) {
          nodes.push(...visit(l.uuid, opacity * l.opacity, alpha));
          continue;
        }
        const children = visit(l.uuid);
        if (!children.length) continue;
        const attached = siblings.get(l.uuid) ?? [];
        const unsupported =
            attached.find(m => m.visible && ['filtermask', 'transformmask', 'colorizemask'].includes(m.nodeType));
        if (unsupported) throw Error(l.name + ' 含有暂不支持的 KRA 组蒙版 ' + unsupported.nodeType);
        const { masks = [], anchor = null } = groups.get(l.uuid) ?? {};
        const mode = l.nativeBlend ?? l.blendMode;
        const inline = !alpha && opacity * l.opacity === 1 && mode === 'normal' && !masks.length &&
            children.every(c => !c.inherit && c.blend === 'normal');
        nodes.push({
          children,
          masks,
          anchor,
          order: l.order * 100,
          opacity: opacity * l.opacity,
          blend: mode,
          inherit: alpha,
          inline
        });
      } else {
        const d = byId.get(l.uuid);
        if (!d?.enabled || !d.visible || !d.opacity) continue;
        nodes.push({
          id: d.id,
          order: d.drawOrder,
          opacity: opacity * d.opacity,
          inherit: alpha,
          blend: overrides?.[d.id]?.blendMode ?? l.nativeBlend ?? d.blendMode
        });
      }
    }
    return nodes.sort((a, b) => a.order - b.order);
  }
  // Collapse only after sorting all sibling scopes. In particular, passing
  // through a parent must never interleave an isolated child's paint.
  function compact(nodes) {
    return nodes.flatMap(node => {
      if (!node.children) return [node];
      // Atop needs destination alpha. Leading inherited entries in an
      // isolated buffer cannot contribute, even with a live external clip.
      const firstBase = node.children.findIndex(child => !child.inherit);
      if (firstBase < 0) return [];
      const children = compact(firstBase ? node.children.slice(firstBase) : node.children);
      if (!children.length) return [];
      return node.inline ? children : [{ ...node, children }];
    });
  }
  return compact(visit(null));
}
