export function computeAlphaBounds(rgba, width, height) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!rgba[i]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < left ? { x: 0, y: 0, width, height }
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export function artworkFullBodyRect(source) {
  return { ...source.contentBounds, margin: 1.04 };
}

export function artworkHalfBodyRect(source, { headBounds, rig, guides } = {}) {
  const art = source.contentBounds;
  // Some head stages declare the entire KRA as their view. Only a localized
  // head gives a useful waist estimate.
  const head = headBounds?.height > 0 && headBounds.height < art.height / 2 ? headBounds : null;
  const center = rig?.pelvis?.[0] ?? guides?.axis ?? (head ? head.x + head.width / 2 : art.x + art.width / 2);
  const waist = rig?.pelvis?.[1] ?? guides?.waistY ??
    (head ? head.y + head.height * 1.95 : art.y + art.height * .52);
  const span = Math.max(1, Math.min(art.height, waist - art.y));
  const top = art.y - span * .18;
  const width = Math.min(art.width, span * .55);
  return { x: center - width / 2, y: top, width, height: art.y + span - top, anchorBottom: true, margin: 1 };
}

const duration = 260;
const FREE_DEFAULT = { zoom: 1, pan: [0, 0] };

export class CameraFocus {
  constructor(stage, container, fitButton, invalidate, reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')) {
    Object.assign(this, { stage, container, fitButton, invalidate, reducedMotion, mode: 'free', presets: {} });
    stage.viewportChanged = () => this.refit();
    this.syncButtons();
  }

  buttons() {
    return [...(this.container?.querySelectorAll?.('[data-framing]') ?? [])];
  }

  configure(scene, presets = {}) {
    if (this.scene !== scene) {
      this.scene = scene;
      this.move = undefined;
      this.mode = 'free';
    }
    this.presets = presets ?? {};
    if (this.mode !== 'free' && typeof this.presets[this.mode] !== 'function') {
      this.mode = 'free';
    }
    this.refit();
    this.syncButtons();
  }

  refit() {
    if (!this.focused || !this.stage.source || this.stage.viewport?.width === 0 || this.stage.viewport?.height === 0) return;
    const rect = this.presets[this.mode]?.();
    if (!rect) return;
    const to = this.stage.focusCamera(rect);
    const target = this.move?.to ?? this.position();
    if (to.zoom !== target.zoom || to.pan.some((n, i) => n !== target.pan[i])) this.animate(to);
  }

  syncButtons() {
    const hasSource = !!this.stage?.source;
    for (const button of this.buttons()) {
      const id = button.dataset?.framing;
      const available = hasSource && (id === 'free' || typeof this.presets[id] === 'function');
      button.disabled = !available;
      const active = this.mode === id;
      button.classList?.toggle?.('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    if (this.fitButton) {
      const isFree = this.mode === 'free';
      this.fitButton.hidden = !isFree;
      this.fitButton.disabled = !hasSource || !isFree;
    }
  }

  get focused() { return this.mode !== 'free'; }
  get moving() { return !!this.move; }

  position() { return { zoom: this.stage.zoom, pan: [...this.stage.pan] }; }

  select(mode) {
    if (!this.stage.source) return;
    if (mode === 'free') {
      this.mode = 'free';
      this.animate({ zoom: FREE_DEFAULT.zoom, pan: [...FREE_DEFAULT.pan] });
      this.syncButtons();
      return;
    }
    const rect = this.presets[mode]?.();
    if (!rect) return;
    this.mode = mode;
    this.animate(this.stage.focusCamera(rect));
    this.syncButtons();
  }

  fit() {
    if (!this.stage.source || this.mode !== 'free') return;
    this.animate({ zoom: FREE_DEFAULT.zoom, pan: [...FREE_DEFAULT.pan] });
    this.syncButtons();
  }

  setPosition({ zoom, pan }) {
    this.stage.zoom = zoom;
    this.stage.pan = pan;
  }

  animate(to) {
    this.move = undefined;
    if (this.reducedMotion.matches) this.setPosition(to);
    else this.move = { from: this.position(), to };
    this.invalidate();
  }

  interrupt(toFree = false) {
    this.move = undefined;
    if (toFree && this.mode !== 'free') {
      this.mode = 'free';
      this.syncButtons();
    }
  }

  tick(now) {
    const move = this.move;
    if (!move) return false;
    move.start ??= now;
    const t = Math.min(1, (now - move.start) / duration);
    if (t === 1 || this.reducedMotion.matches) {
      this.setPosition(move.to);
      this.move = undefined;
    } else {
      const ease = t * t * (3 - 2 * t);
      const lerp = (a, b) => a + (b - a) * ease;
      this.setPosition({
        zoom: Math.exp(lerp(Math.log(move.from.zoom), Math.log(move.to.zoom))),
        pan: move.from.pan.map((value, i) => lerp(value, move.to.pan[i])),
      });
    }
    return true;
  }
}
