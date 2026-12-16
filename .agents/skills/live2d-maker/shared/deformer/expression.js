import { validateExpression3Document, validateExpressionDocument } from './validate.js';

const DEFAULT_FADE_SECONDS = 0.3;

function resolveFade(refFade, docFade) {
  if (refFade !== undefined) return refFade;
  return docFade !== undefined && docFade >= 0 ? docFade : DEFAULT_FADE_SECONDS;
}

export function resolveExpressionFade(ref, doc) {
  return {
    fadeIn: resolveFade(ref?.fadeIn, doc?.FadeInTime),
    fadeOut: resolveFade(ref?.fadeOut, doc?.FadeOutTime),
  };
}

export function createExpressionPlayer(expressionsDoc, expressionDocsMap) {
  const entries = validateExpressionDocument(expressionsDoc).expressions.map(ref => {
    const doc = expressionDocsMap.get(ref.source);
    if (!doc) throw Error('Missing expression: ' + ref.source);
    const checked = validateExpression3Document(doc);
    const { fadeIn, fadeOut } = resolveExpressionFade(ref, checked);
    return {
      ref,
      doc: checked,
      fadeIn,
      fadeOut,
      active: Boolean(ref.defaultActive),
      weight: ref.defaultActive ? 1 : 0,
    };
  });

  const byId = new Map(entries.map(entry => [entry.ref.id, entry]));

  const player = {
    get activeIds() {
      return entries.filter(e => e.active).map(e => e.ref.id);
    },
    get active() {
      return entries.some(e => e.active || e.weight > 0);
    },
    get fading() {
      return entries.some(e => e.weight !== (e.active ? 1 : 0));
    },
    reset() {
      for (const e of entries) {
        e.active = Boolean(e.ref.defaultActive);
        e.weight = e.active ? 1 : 0;
      }
    },
    setActive(ids, immediate = false) {
      const next = new Set(ids);
      for (const id of next) {
        if (!byId.has(id)) throw Error('Unknown expression: ' + id);
      }
      for (const e of entries) {
        e.active = next.has(e.ref.id);
        if (immediate) e.weight = e.active ? 1 : 0;
      }
    },
    toggle(id, next) {
      const e = byId.get(id);
      if (!e) throw Error('Unknown expression: ' + id);
      e.active = next === undefined ? !e.active : Boolean(next);
      return e.active;
    },
    step(dt) {
      if (!Number.isFinite(dt) || dt < 0) throw Error('Expected a non-negative time step');
      for (const e of entries) {
        const target = e.active ? 1 : 0;
        if (e.weight === target) continue;
        const duration = target > e.weight ? e.fadeIn : e.fadeOut;
        if (!duration) {
          e.weight = target;
        } else if (dt > 0) {
          const delta = dt / duration;
          e.weight = target > e.weight
            ? Math.min(1, e.weight + delta)
            : Math.max(0, e.weight - delta);
        }
      }
    },
    apply(values, defaults = {}) {
      for (const e of entries) {
        const weight = e.weight;
        if (weight <= 0) continue;
        for (const param of e.doc.Parameters) {
          const id = param.Id;
          const neutral = Object.hasOwn(defaults, id) ? defaults[id] : 0;
          const base = Object.hasOwn(values, id) ? values[id] : neutral;
          const blend = param.Blend ?? 'Add';
          if (blend === 'Overwrite') {
            values[id] = base * (1 - weight) + param.Value * weight;
          } else if (blend === 'Multiply') {
            values[id] = base * (1 + (param.Value - 1) * weight);
          } else {
            values[id] = base + param.Value * weight;
          }
        }
      }
      return values;
    },
  };

  player.reset();
  return player;
}
