const duration = 260;
const FREE_DEFAULT = { zoom: 1, pan: [0, 0] };

export function computeAlphaBounds(rgba, width, height, alphaThreshold = 16) {
  if (!rgba || !width || !height) return null;
  const step = Math.max(1, Math.floor(Math.max(width, height) / 256));
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y += step) {
    const row = y * width;
    for (let x = 0; x < width; x += step) {
      if (rgba[(row + x) * 4 + 3] >= alphaThreshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const right = Math.min(width, x1 + step);
  const bottom = Math.min(height, y1 + step);
  return { x: x0, y: y0, width: Math.max(1, right - x0), height: Math.max(1, bottom - y0) };
}

export function computeCameraFocus(viewport, source, { x, y, width, height, anchorBottom = false, margin = 1.15 }) {
  const aspect = viewport.width / viewport.height;
  const { w, h } = source;
  const fit = Math.max(1.1, 1.1 * w / h / aspect);
  const zoom = Math.min(40, fit * h / (margin * Math.max(height, width / aspect)));
  const visibleH = fit * h / zoom;
  const cx = x + width / 2;
  const cy = anchorBottom ? (y + height) - visibleH / 2 : y + height / 2;
  return {
    zoom,
    pan: [(cx - w / 2) * 2 / h, (h / 2 - cy) * 2 / h],
  };
}

export function artworkFullBodyRect(source) {
  const bounds = source.contentBounds;
  if (!bounds) return { x: 0, y: 0, width: source.w, height: source.h, anchorBottom: false, margin: 1.04 };
  const padX = bounds.width * 0.06;
  const padY = bounds.height * 0.03;
  const x = Math.max(0, bounds.x - padX);
  const y = Math.max(0, bounds.y - padY);
  const right = Math.min(source.w, bounds.x + bounds.width + padX);
  const bottom = Math.min(source.h, bounds.y + bounds.height + padY);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), anchorBottom: false, margin: 1.04 };
}

export function artworkHalfBodyRect(source, { headBounds = null, rig = null, guides = null } = {}) {
  const content = source.contentBounds ?? { x: 0, y: 0, width: source.w, height: source.h };
  const artTop = content.y;
  const artBottom = content.y + content.height;
  const torsoSpan = rig ? Math.max(40, rig.pelvis[1] - rig.neckBase[1]) : null;
  let halfBottom;
  if (rig && torsoSpan) {
    halfBottom = Math.min(artBottom, rig.pelvis[1] + torsoSpan * 0.16);
  } else if (guides?.waistY) {
    halfBottom = Math.min(artBottom, guides.waistY + Math.max(20, (guides.waistY - artTop) * 0.14));
  } else {
    const isBustPortrait = content.height / Math.max(1, content.width) < 1.55;
    halfBottom = Math.min(artBottom, artTop + content.height * (isBustPortrait ? 0.85 : 0.5));
  }
  const halfSpan = Math.max(1, halfBottom - artTop);
  const headroom = halfSpan * 0.18;
  const top = artTop - headroom;
  const height = Math.max(1, halfBottom - top);
  const cx = rig?.pelvis[0] ?? guides?.axis ?? (headBounds ? headBounds.x + headBounds.width / 2 : content.x + content.width / 2);
  const frameW = Math.max(1, Math.min(content.width * 0.98, halfSpan * 0.68));
  return { x: cx - frameW / 2, y: top, width: frameW, height, anchorBottom: true, margin: 1 };
}

export class CameraFocus {
  constructor(stage, container, fitButton, invalidate, reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')) {
    Object.assign(this, { stage, container, fitButton, invalidate, reducedMotion, mode: 'free', presets: {} });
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
    this.syncButtons();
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
