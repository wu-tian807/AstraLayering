const duration = 260;
const FREE_DEFAULT = { zoom: 1, pan: [0, 0] };

export function computeCameraFocus(viewport, source, { x, y, width, height, anchorBottom = false, margin = 1.15 }) {
  const aspect = viewport.width / viewport.height;
  const { w, h } = source;
  const fit = Math.max(1.1, 1.1 * w / h / aspect);
  const zoom = Math.min(40, fit * h / (margin * Math.max(height, width / aspect)));
  const visibleH = fit * h / zoom;
  const cx = x + width / 2;
  const minTop = Math.min(y, Math.max(0, h - visibleH));
  const cy = anchorBottom
    ? Math.max(minTop + visibleH / 2, (y + height) - visibleH / 2)
    : y + height / 2;
  return {
    zoom,
    pan: [(cx - w / 2) * 2 / h, (h / 2 - cy) * 2 / h],
  };
}

export function headHalfBodyRect(bounds, sourceHeight) {
  const top = Math.max(0, bounds.y - bounds.height * 0.12);
  const bottom = Math.min(sourceHeight, Math.max(0, bounds.y) + bounds.height * 1.42);
  const frameW = Math.max(bounds.width * 1.05, (bottom - top) * 0.56);
  return { x: bounds.x + bounds.width / 2 - frameW / 2, y: top, width: frameW, height: Math.max(1, bottom - top), anchorBottom: true, margin: 1 };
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
