const duration = 260;

export class CameraFocus {
  constructor(stage, button, invalidate, reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')) {
    Object.assign(this, { stage, button, invalidate, reducedMotion });
  }

  configure(scene, focusRect) {
    if (this.scene !== scene) {
      this.scene = scene;
      this.home = this.move = undefined;
    }
    this.focusRect = focusRect;
    if (!focusRect && this.home) this.restore();
    this.button.textContent = this.home ? '退出聚焦' : focusRect ? '聚焦头部' : '适应';
    if (focusRect) this.button.setAttribute('aria-pressed', String(!!this.home));
    else this.button.removeAttribute('aria-pressed');
  }

  get focused() { return !!this.home; }
  get moving() { return !!this.move; }

  position() { return { zoom: this.stage.zoom, pan: [...this.stage.pan] }; }

  toggle() {
    if (!this.stage.source) return;
    const rect = this.focusRect?.();
    if (this.home) this.restore();
    else if (rect) {
      this.home = this.move?.to ?? this.position();
      this.animate(this.stage.focusCamera(rect));
    } else {
      this.interrupt();
      this.setPosition({ zoom: 1, pan: [0, 0] });
      this.invalidate();
    }
    this.configure(this.scene, rect ? this.focusRect : null);
  }

  restore() {
    const home = this.home;
    this.home = undefined;
    this.animate(home);
  }

  setPosition({ zoom, pan }) {
    this.stage.zoom = zoom;
    this.stage.pan = pan;
  }

  animate(to) {
    this.interrupt();
    if (this.reducedMotion.matches) this.setPosition(to);
    else this.move = { from: this.position(), to };
    this.invalidate();
  }

  interrupt() { this.move = undefined; }

  tick(now) {
    const move = this.move;
    if (!move) return false;
    move.start ??= now;
    const t = Math.min(1, (now - move.start) / duration);
    if (t === 1 || this.reducedMotion.matches) {
      this.setPosition(move.to);
      this.interrupt();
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
