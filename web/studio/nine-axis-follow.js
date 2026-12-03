import { constrainHeadPoint, headPointerPosition, headPreviewAngles, headRollInputBlocked } from '../head-motion.js';

const lower = event => event.key.toLowerCase();

export class NineAxisFollow {
  constructor({ wake, read, apply, blocked }) {
    Object.assign(this, { wake, read, apply, blocked });
    this.keys = new Set();
    this.stop();
    document.addEventListener('pointermove', event => this.pointerMove(event), { passive: true });
    for (const event of ['pointerdown', 'pointercancel']) {
      document.addEventListener(event, () => this.stop(), { capture: true, passive: true });
    }
    document.documentElement?.addEventListener('mouseleave', () => this.stop(), { passive: true });
    document.addEventListener('focusin', event => {
      if (headRollInputBlocked(event.target)) this.stop();
    });
    window.addEventListener('blur', () => { this.blurred = true; this.stop(); });
    window.addEventListener('focus', () => { this.blurred = false; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(); });
    document.addEventListener('keydown', event => this.keyDown(event));
    document.addEventListener('keyup', event => this.keyUp(event));
  }

  configure(workspace, owner, following) {
    if (workspace !== this.workspace || owner !== this.owner || following !== this.following) this.stop();
    Object.assign(this, { workspace, owner, following });
  }

  stop() {
    this.pointer = this.rollTime = undefined;
    this.keys.clear();
    this.tap = 0;
    this.fast = false;
  }

  get pending() { return !!(this.pointer || this.tap || this.keys.size); }
  inputBlocked(target) { return this.blurred || this.blocked() || headRollInputBlocked(target); }

  pointerMove(event) {
    if (!this.following || event.pointerType === 'touch') return;
    if (event.buttons || this.inputBlocked(event.target)) {
      this.stop();
      return;
    }
    const width = window.innerWidth, height = window.innerHeight;
    if (!width || !height) { this.stop(); return; }
    // Map across the full viewport with an edge inset so sliding along any
    // side smoothly follows the curved boundary instead of stalling at borders.
    this.pointer = headPointerPosition(event.clientX, event.clientY, width, height);
    this.wake();
  }

  keyDown(event) {
    const key = lower(event);
    if (key === 'shift') this.fast = true;
    if ((key !== 'a' && key !== 'd') || !this.owner || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || this.inputBlocked(event.target) ||
        !this.read().some(driver => driver.roll?.min < driver.roll?.max)) return;
    event.preventDefault();
    if (event.repeat) return;
    this.fast = event.shiftKey;
    this.keys.add(key);
    if (this.keys.size === 1) this.tap += (key === 'a' ? -1 : 1) * (this.fast ? 5 : 1);
    this.wake();
  }

  keyUp(event) {
    const key = lower(event);
    if (key === 'shift') this.fast = false;
    this.keys.delete(key);
    if (!this.keys.size) this.rollTime = undefined;
  }

  tick(now) {
    if (!this.pending) return false;
    if (this.inputBlocked(document.activeElement)) {
      this.stop();
      return false;
    }
    const pointer = this.pointer;
    this.pointer = undefined;
    const constrained = pointer && constrainHeadPoint(pointer);
    const elapsed = Math.min(50, now - (this.rollTime ?? now)) / 1000;
    const direction = Number(this.keys.has('d')) - Number(this.keys.has('a'));
    const delta = this.tap + direction * elapsed * (this.fast ? 72 : 36);
    this.rollTime = this.keys.size ? now : undefined;
    this.tap = 0;

    const updates = {};
    for (const { id, pose, axes, roll } of this.read()) {
      const target = pointer && axes ? (axes.plane ? constrained : pointer) : null;
      const xy = target ? headPreviewAngles(target, axes) : pose;
      const z = roll ? Math.min(roll.max, Math.max(roll.min, pose.z + delta)) : pose.z;
      if (xy.x !== pose.x || xy.y !== pose.y || z !== pose.z) updates[id] = { x: xy.x, y: xy.y, z };
    }
    if (!Object.keys(updates).length) return false;
    this.apply(updates);
    return true;
  }
}
