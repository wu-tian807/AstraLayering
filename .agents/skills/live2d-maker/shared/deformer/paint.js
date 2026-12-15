export const blendNames = ['normal', 'multiply', 'add', 'screen', 'overlay', 'darken', 'lighten'];

// Reconstruct sibling scopes from the KRA inventory. A pass-through group
// contributes paint to its parent's buffer; an isolated group is one source.
export function paintStack(layers, byId, overrides) {
  const siblings = new Map();
  for (const layer of layers) {
    if (!siblings.has(layer.parentUuid)) siblings.set(layer.parentUuid, []);
    siblings.get(layer.parentUuid).push(layer);
  }
  for (const list of siblings.values()) list.sort((a, b) => a.order - b.order);
  function visit(parent, opacity = 1, inherit = false) {
    const nodes = [];
    for (const l of siblings.get(parent) ?? []) {
      const alpha = inherit || l.alphaInherit;
      if (l.nodeType === 'grouplayer') {
        // The evaluator already folds inherited visibility into each paint layer.
        // A keyed replacement can be visible inside an otherwise hidden group.
        if (!l.opacity) continue;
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
        const masks = attached.filter(m => m.nodeType === 'transparencymask' && m.visible);
        const mode = l.nativeBlend ?? l.blendMode;
        const inline = !alpha && opacity * l.opacity === 1 && mode === 'normal' && !masks.length &&
            children.every(c => !c.inherit && c.blend === 'normal');
        nodes.push({
          children,
          masks,
          anchor: masks.length ? bottomPaint(l.uuid) : null,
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
  function bottomPaint(parent) {
    for (const l of siblings.get(parent) ?? []) {
      if (l.nodeType === 'paintlayer') return l;
      if (l.nodeType === 'grouplayer') {
        const first = bottomPaint(l.uuid);
        if (first) return first;
      }
    }
  }
  // Collapse only after sorting all sibling scopes. In particular, passing
  // through a parent must never interleave an isolated child's paint.
  function compact(nodes) {
    return nodes.flatMap(node => {
      if (!node.children) return [node];
      const children = compact(node.children);
      return node.inline ? children : [{ ...node, children }];
    });
  }
  return compact(visit(null));
}
