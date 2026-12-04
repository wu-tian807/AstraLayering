import { constrainHeadPoint, headPointerPosition, headPreviewAngles, headRollInputBlocked } from '../head-motion.js';

const lower = event => event.key.toLowerCase();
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
    this.keys = new Set();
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
    document.addEventListener('keydown', event => this.keyDown(event));
    document.addEventListener('keyup', event => this.keyUp(event));
  }

  configure(workspace, owner, following) {
    if (workspace !== this.workspace || owner !== this.owner || following !== this.following) this.stop();
    Object.assign(this, { workspace, owner, following });
  }

  stop() {
    this.pointer = this.rollTime = this.smoothTime = undefined;
    this.targets.clear();
    this.keys.clear();
    this.tap = 0;
    this.fast = false;
  }

  get pending() { return !!(this.pointer || this.targets.size || this.tap || this.keys.size); }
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

  refreshCoupling() {
    const driver = this.read().find(driver => driver.evaluate);
    if (!driver) return;
    const previous = this.targets.get(driver.id);
    const desired = driver.evaluate(undefined, 0, previous ?? driver.pose);
    if (driver.id === 'body') {
      if (previous) this.targets.set(driver.id, desired);
      this.apply({ head: desired.head, body: { ...driver.pose, z: desired.z }, channels: desired.channels });
    } else {
      const { x, y, z } = desired;
      this.apply({ [driver.id]: { x, y, z } });
    }
    this.wake();
  }

  followBody(driver, pointer, constrained, delta, elapsed) {
    const { id, pose, axes, channels } = driver;
    const previous = this.targets.get(id);
    const headXY = pointer && headPreviewAngles(axes.plane ? constrained : pointer, axes);
    const target = headXY || delta ? driver.evaluate(headXY, delta, previous ?? pose) : previous;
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
    const elapsed = Math.min(50, now - (this.rollTime ?? now)) / 1000;
    const direction = Number(this.keys.has('d')) - Number(this.keys.has('a'));
    const delta = this.tap + direction * elapsed * (this.fast ? 72 : 36);
    this.rollTime = this.keys.size ? now : undefined;
    this.tap = 0;

    const drivers = this.read();
    const activeIds = new Set(drivers.map(driver => driver.id));
    for (const id of this.targets.keys()) if (!activeIds.has(id)) this.targets.delete(id);

    const updates = {};
    for (const driver of drivers) {
      if (driver.id === 'body' && driver.evaluate) {
        const coupled = this.followBody(driver, pointer, constrained, delta, smoothMs);
        if (coupled) Object.assign(updates, coupled);
        continue;
      }
      const { id, pose, axes, roll } = driver;
      const xy = pointer && axes ? headPreviewAngles(axes.plane ? constrained : pointer, axes) : undefined;
      if (!xy && !delta) continue;
      const { x, y, z } = driver.evaluate ? driver.evaluate(xy, delta) :
        { ...(xy ?? pose), z: roll ? clamp(pose.z + delta, roll) : pose.z };
      if (x !== pose.x || y !== pose.y || z !== pose.z) updates[id] = { x, y, z };
    }
    this.smoothTime = this.targets.size ? now : undefined;
    if (!Object.keys(updates).length) return false;
    this.apply(updates);
    return true;
  }
}
