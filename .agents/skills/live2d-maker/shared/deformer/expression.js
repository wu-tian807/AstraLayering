import { ease, hotkeysByFile } from './motion.js';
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

export function createExpressionPlayer(expressionsDoc, expressionDocsMap, vtube) {
  const hotkeys = hotkeysByFile(vtube, 'ToggleExpression');
  const byId = new Map(), overrides = new Map(), tracks = [], fading = new Set();
  const defaults = [];
  for (const ref of validateExpressionDocument(expressionsDoc).expressions) {
    const doc = expressionDocsMap.get(ref.source);
    if (!doc) throw Error('Missing expression: ' + ref.source);
    const checked = validateExpression3Document(doc);
    const seconds = hotkeys.get(ref.id.toLowerCase() + '.exp3.json')?.FadeSecondsAmount;
    const fade = Number.isFinite(seconds) && seconds >= 0
      ? { fadeIn: seconds, fadeOut: seconds } : resolveExpressionFade(ref, checked);
    const entry = { id: ref.id, fade, inputs: [] };
    byId.set(ref.id, entry);
    if (ref.defaultActive) defaults.push(ref.id);
    for (const param of checked.Parameters) {
      const id = param.Id, blend = param.Blend ?? 'Add';
      // Overwrites hand off one parameter. Every modifier has its own fade
      // and remains active even while a different expression owns the base.
      let track = blend === 'Overwrite' && overrides.get(id);
      if (!track) {
        track = { id, blend, inputs: [] };
        tracks.push(track);
        if (blend === 'Overwrite') overrides.set(id, track);
      }
      const input = { track, entry, value: param.Value, weight: 0 };
      track.inputs.push(input);
      entry.inputs.push(input);
    }
  }
  const order = { Overwrite: 0, Multiply: 1, Add: 2 };
  tracks.sort((a, b) => order[a.blend] - order[b.blend]);

  function lookup(id) {
    const entry = byId.get(id);
    if (!entry) throw Error('Unknown expression: ' + id);
    return entry;
  }

  let active = new Set();
  function setActive(ids, immediate = false) {
    const next = new Set(ids);
    const owners = new Map();
    for (const id of next) {
      for (const input of lookup(id).inputs) owners.set(input.track, input);
    }
    for (const track of tracks) {
      const target = owners.get(track);
      if (!immediate && target === track.target) continue;
      // Revealing an earlier, still active owner uses the outgoing hotkey's
      // release. A new selection takes over with its own entry duration.
      track.duration = target && !active.has(target.entry.id)
        ? target.entry.fade.fadeIn : track.target?.entry.fade.fadeOut ?? 0;
      track.target = target;
      track.elapsed = 0;
      for (const input of track.inputs) {
        if (immediate) input.weight = Number(input === target);
        input.from = input.weight;
      }
      if (track.inputs.some(input => input.weight !== Number(input === target))) fading.add(track);
      else fading.delete(track);
    }
    active = next;
  }

  setActive(defaults, true);
  return {
    get activeIds() { return [...active]; },
    get active() { return active.size > 0 || fading.size > 0; },
    get fading() { return fading.size > 0; },
    reset() { setActive(defaults, true); },
    setActive,
    toggle(id, next) {
      const enabled = next === undefined ? !active.has(id) : Boolean(next);
      lookup(id);
      if (enabled !== active.has(id)) {
        const ids = new Set(active);
        if (enabled) ids.add(id);
        else ids.delete(id);
        setActive(ids);
      }
      return enabled;
    },
    fadeFor(id) { return { ...lookup(id).fade }; },
    weights(parameterId) {
      const result = [];
      for (const { id, inputs } of byId.values()) {
        let weight = 0;
        for (const input of inputs) {
          if (parameterId === undefined || input.track.id === parameterId) weight = Math.max(weight, input.weight);
        }
        if (weight > 0) result.push({ id, weight });
      }
      return result;
    },
    step(dt) {
      if (!Number.isFinite(dt) || dt < 0) throw Error('Expected a non-negative time step');
      for (const track of fading) {
        track.elapsed += dt;
        const t = ease(track.elapsed, track.duration);
        for (const input of track.inputs) {
          input.weight = input.from * (1 - t) + (input === track.target ? t : 0);
        }
        if (t === 1) fading.delete(track);
      }
    },
    apply(values, defaults = {}, trace) {
      if (!active.size && !fading.size) return values;
      for (const { id, blend, inputs } of tracks) {
        const base = Object.hasOwn(values, id) ? values[id] : Object.hasOwn(defaults, id) ? defaults[id] : 0;
        let result = base;
        for (const { weight, value, entry } of inputs) {
          if (weight <= 0) continue;
          // All outgoing and incoming overrides share one live baseline.
          if (blend === 'Overwrite') result += (value - base) * weight;
          else if (blend === 'Multiply') result *= 1 + (value - 1) * weight;
          else result += value * weight;
          values[id] = result;
          trace?.(id, 'expression', result, entry.id, weight, blend);
        }
      }
      return values;
    },
  };
}
