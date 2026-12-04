import { constrainHeadPoint, headPointerPosition, headPreviewAngles, headRollInputBlocked } from '../head-motion.js';

const SETTLE_EPSILON = 0.01;
const INITIAL_STEP_MS = 16;
const clamp = (value, { min, max }) => Math.max(min, Math.min(max, value));
const settle = (current, target, ms, lagMs) => lagMs <= 0 || Math.abs(target - current) <= SETTLE_EPSILON
  ? target : current + (target - current) * -Math.expm1(-ms / lagMs);

export function smoothBodyFollow(pose, channels, target, elapsed, zRange) {
  const { primaryLagMs, secondaryLagMs } = target.timing;
  const x = settle(pose.x, target.x, elapsed, primaryLagMs);
  const y = settle(pose.y, target.y, elapsed, primaryLagMs);
  const bodyZPrimary = settle(channels.bodyZPrimary, target.channels.bodyZPrimary, elapsed, primaryLagMs);
  const bodyZSecondary = settle(channels.bodyZSecondary, target.channels.bodyZSecondary, elapsed, secondaryLagMs);
  return {
    body: { x, y, z: clamp(bodyZPrimary + bodyZSecondary, zRange) },
    channels: { inducedHeadZ: target.channels.inducedHeadZ, bodyZPrimary, bodyZSecondary },
    settled: x === target.x && y === target.y && bodyZPrimary === target.channels.bodyZPrimary &&
      bodyZSecondary === target.channels.bodyZSecondary,
  };
}

export class NineAxisFollow {
  constructor({ wake, read, apply, blocked }) {
    Object.assign(this, { wake, read, apply, blocked });
    this.targets = new Map();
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
  }

  configure(workspace, owner, following) {
    if (workspace !== this.workspace || owner !== this.owner || following !== this.following) this.stop();
    Object.assign(this, { workspace, owner, following });
  }

  stop() {
    this.pointer = this.smoothTime = undefined;
    this.targets.clear();
  }

  get pending() { return !!(this.pointer || this.targets.size); }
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

  refreshCoupling() {
    const driver = this.read().find(driver => driver.evaluate);
    if (!driver) return;
    const desired = driver.evaluate();
    if (driver.id === 'body') {
      if (this.following && (driver.pose.x !== desired.x || driver.pose.y !== desired.y)) {
        this.targets.set(driver.id, desired);
      } else this.targets.delete(driver.id);
      this.apply({ head: desired.head, body: { ...driver.pose, z: desired.z }, channels: desired.channels });
    } else {
      const { x, y, z } = desired;
      this.apply({ [driver.id]: { x, y, z } });
    }
    this.wake();
  }

  followBody(driver, pointer, constrained, elapsed) {
    const { id, pose, axes, channels } = driver;
    const previous = this.targets.get(id);
    const headXY = pointer && headPreviewAngles(axes.plane ? constrained : pointer, axes);
    const target = headXY ? driver.evaluate(headXY) : previous;
    if (!target) return;
    const { body, channels: nextChannels, settled } = smoothBodyFollow(pose, channels, target, elapsed, driver.bodyZ);
    if (settled) this.targets.delete(id);
    else this.targets.set(id, target);
    return { head: target.head, body, channels: nextChannels };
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
    const smoothMs = this.smoothTime === undefined ? INITIAL_STEP_MS : Math.min(50, Math.max(0, now - this.smoothTime));
    const drivers = this.read();
    const activeIds = new Set(drivers.map(driver => driver.id));
    for (const id of this.targets.keys()) if (!activeIds.has(id)) this.targets.delete(id);

    const updates = {};
    for (const driver of drivers) {
      if (driver.id === 'body' && driver.evaluate) {
        const coupled = this.followBody(driver, pointer, constrained, smoothMs);
        if (coupled) Object.assign(updates, coupled);
        continue;
      }
      const { id, pose, axes } = driver;
      if (!pointer || !axes) continue;
      const xy = headPreviewAngles(axes.plane ? constrained : pointer, axes);
      const { x, y, z } = driver.evaluate ? driver.evaluate(xy) : { ...xy, z: pose.z };
      if (x !== pose.x || y !== pose.y || z !== pose.z) updates[id] = { x, y, z };
    }
    this.smoothTime = this.targets.size ? now : undefined;
    if (!Object.keys(updates).length) return false;
    this.apply(updates);
    return true;
  }
}
