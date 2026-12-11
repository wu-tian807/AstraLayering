import { constrainHeadPoint, followElapsedMs, headPointerPosition, headRollInputBlocked } from '../head-motion.js';

export function defaultTrackingInputs(nx, ny, timeSec) {
  const head = constrainHeadPoint({ x: nx, y: ny });
  return {
    MousePositionX: nx,
    MousePositionY: ny,
    FaceAngleX: head.x * 30,
    FaceAngleY: ny * 30,
    FaceAngleZ: head.x * ny * -15,
    FacePositionX: nx * 10,
    FacePositionY: ny * 10,
    Horizontal: nx,
    Vertical: ny,
    Breath: (Math.sin(timeSec * 1.8) + 1) * 0.5,
  };
}

/**
 * Independent pointer/tracking input state machine backed by standard .vtube.json.
 * Strictly sits outside evaluateRig() so manual slider input and outer tracking never collide.
 */
export class NineAxisFollow {
  constructor({ wake, apply, blocked, createVTubeMapper }) {
    Object.assign(this, { wake, apply, blocked, createVTubeMapper });
    this.following = false;
    this.owner = null;
    this.vtubeDoc = null;
    this.mapper = null;
    this.pointer = null;
    this.lastPointer = null;
    this.lastTime = undefined;
    this.blurred = false;
    this.abortController = new AbortController();
    const { signal } = this.abortController;

    document.addEventListener('pointermove', event => this.pointerMove(event), { passive: true, signal });
    for (const event of ['pointerdown', 'pointercancel']) {
      document.addEventListener(event, () => this.stop(), { capture: true, passive: true, signal });
    }
    document.documentElement?.addEventListener('mouseleave', () => this.stop(), { passive: true, signal });
    document.addEventListener('focusin', event => {
      if (headRollInputBlocked(event.target)) this.stop();
    }, { signal });
    window.addEventListener('blur', () => { this.blurred = true; this.stop(); }, { signal });
    window.addEventListener('focus', () => { this.blurred = false; }, { signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(); }, { signal });
  }

  dispose() {
    this.stop();
    this.abortController.abort();
    this.owner = null;
    this.vtubeDoc = null;
    this.mapper = null;
  }

  setVTube(doc, parametersDoc = null) {
    this.mapper = doc ? this.createVTubeMapper(doc, { parameterDoc: parametersDoc ?? undefined }) : null;
    this.lastMapped = null;
    this.vtubeDoc = doc ?? null;
    const start = this.lastPointer ?? { x: 0, y: 0 };
    this.mapper?.map(defaultTrackingInputs(start.x, start.y, 0));
  }

  configure(owner, following) {
    if (owner !== this.owner || following !== this.following) {
      this.stop();
      this.mapper?.reset();
      this.mapper?.map(defaultTrackingInputs(0, 0, 0));
    }
    this.owner = owner;
    this.following = !!following;
    if (this.following && this.mapper) this.wake();
  }

  stop() {
    this.pointer = null;
    this.lastTime = undefined;
    this.lastPointer = null;
    this.lastMapped = null;
  }

  get pending() {
    return !!(this.following && this.mapper && (this.pointer || this.lastPointer));
  }

  inputBlocked(target) {
    return this.blurred || this.blocked() || headRollInputBlocked(target);
  }

  pointerMove(event) {
    if (!this.following || !this.mapper || event.pointerType === 'touch') return;
    if (event.buttons || this.inputBlocked(event.target)) {
      this.stop();
      return;
    }
    const width = window.innerWidth, height = window.innerHeight;
    if (!width || !height) { this.stop(); return; }
    this.pointer = headPointerPosition(event.clientX, event.clientY, width, height);
    this.lastPointer = this.pointer;
    this.wake();
  }

  tick(now) {
    if (!this.following || !this.pending) return false;
    if (this.inputBlocked(document.activeElement)) {
      this.stop();
      return false;
    }
    const dtMs = followElapsedMs(now, this.lastTime);
    if (dtMs <= 0) return false;
    this.lastTime = now;
    const pointer = this.pointer ?? this.lastPointer;
    this.pointer = null;
    if (!pointer) return false;

    const params = this.mapper.map(defaultTrackingInputs(pointer.x, pointer.y, now / 1000), { dt: dtMs / 1000 });
    // Keep sampling a held target only while a filter or a clock input moves.
    if (this.lastMapped &&
        Object.keys(params).every(id => Math.abs(params[id] - this.lastMapped[id]) < 1e-6)) {
      if (!this.vtubeDoc.ParameterSettings.some(setting => setting.Input === 'Breath')) this.lastPointer = null;
      return false;
    }
    this.lastMapped = params;
    this.apply(params);
    return true;
  }
}
