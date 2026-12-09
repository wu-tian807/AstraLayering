import { followElapsedMs, headPointerPosition, headRollInputBlocked } from '../head-motion.js';

function defaultTrackingInputs(nx, ny, timeSec) {
  return {
    FaceAngleX: nx * 30,
    FaceAngleY: ny * 30,
    FaceAngleZ: nx * ny * -10,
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
  constructor({ wake, readParameters, apply, blocked, createVTubeMapper, validateVTube }) {
    Object.assign(this, { wake, readParameters, apply, blocked, createVTubeMapper, validateVTube });
    this.following = false;
    this.owner = null;
    this.vtubeDoc = null;
    this.mapper = null;
    this.pointer = null;
    this.lastPointer = { x: 0, y: 0 };
    this.lastTime = undefined;
    this.blurred = false;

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

  setVTube(doc, parametersDoc = null) {
    if (!doc || !this.createVTubeMapper) {
      this.vtubeDoc = null;
      this.mapper = null;
      return;
    }
    const valid = this.validateVTube
      ? this.validateVTube(doc, parametersDoc ?? undefined)
      : doc;
    this.vtubeDoc = valid;
    this.mapper = this.createVTubeMapper(valid, parametersDoc ? { parameterDoc: parametersDoc } : undefined);
  }

  configure(owner, following) {
    if (owner !== this.owner || following !== this.following) this.stop();
    this.owner = owner;
    this.following = !!following;
    if (this.following && this.mapper) this.wake();
  }

  stop() {
    this.pointer = null;
    this.lastTime = undefined;
    this.mapper?.reset();
  }

  get pending() {
    if (!this.following) return false;
    return !!(this.pointer || this.mapper);
  }

  inputBlocked(target) {
    return this.blurred || this.blocked() || headRollInputBlocked(target);
  }

  pointerMove(event) {
    if (!this.following || event.pointerType === 'touch') return;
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

  fallbackMap(pointer) {
    const specs = this.readParameters?.() ?? [];
    const byId = new Map(specs.map(p => [p.id, p]));
    const params = {};
    const mapAxis = (id, norm) => {
      const spec = byId.get(id);
      if (!spec) return false;
      params[id] = spec.min + ((norm + 1) / 2) * (spec.max - spec.min);
      return true;
    };
    const hasHead = mapAxis('ParamAngleX', pointer.x) | mapAxis('ParamAngleY', pointer.y);
    if (!hasHead) {
      mapAxis('ParamBodyAngleX', pointer.x);
      mapAxis('ParamBodyAngleY', pointer.y);
    }
    return params;
  }

  tick(now) {
    if (!this.following || !this.pending) return false;
    if (this.inputBlocked(document.activeElement)) {
      this.stop();
      return false;
    }
    const dtMs = followElapsedMs(now, this.lastTime);
    this.lastTime = now;
    const pointer = this.pointer ?? this.lastPointer;
    this.pointer = null;
    if (!pointer) return false;

    const params = this.mapper
      ? this.mapper.map(defaultTrackingInputs(pointer.x, pointer.y, now / 1000), { dt: dtMs / 1000 })
      : this.fallbackMap(pointer);
    this.apply(params);
    return true;
  }
}
