import { followElapsedMs, headPointerPosition, headRollInputBlocked } from '../head-motion.js';

const mouseRoll = (x, y) => x * y * -15;

// Hovering a key before selecting it should leave other axes in place.
export function isTrackingPointer(event) {
  return event.pointerType !== 'touch' && !event.target?.closest?.('#rig-params-list [data-key]');
}

// Both the preset and an explicit X/Y binding use these signal units.
const pointerChannels = new Map([
  ['MousePositionX', ['x', 1]], ['MousePositionY', ['y', 1]],
  ['FaceAngleX', ['x', 30]], ['FaceAngleY', ['y', 30]],
  ['FacePositionX', ['x', 10]], ['FacePositionY', ['y', 10]],
  ['EyeLeftX', ['x', 1]], ['EyeRightX', ['x', 1]],
  ['EyeLeftY', ['y', 1]], ['EyeRightY', ['y', 1]],
  ['Horizontal', ['x', 1]], ['Vertical', ['y', 1]],
]);

export function presetMouseAxis(input) {
  return pointerChannels.get(input)?.[0];
}

export function pointerSignal(settings, axis, point, reverse = false) {
  const input = settings[0].Input;
  const sign = reverse ? -1 : 1;
  const channel = pointerChannels.get(input);
  if (channel) return point[axis] * channel[1] * sign;
  // Z has no implicit mouse axis. A user may assign one explicitly.
  if (input === 'FaceAngleZ') return point[axis] * 30 * sign;
  if (input === 'FacePositionZ') return point[axis] * 10 * sign;
  const endpoints = settings.flatMap(s => [s.InputRangeLower, s.InputRangeUpper]);
  const min = Math.min(...endpoints), max = Math.max(...endpoints);
  return min + (point[axis] * sign + 1) * 0.5 * (max - min);
}

export function defaultTrackingInputs(nx, ny, timeSec, independentRoll = false) {
  const raw = { x: nx, y: ny };
  const inputs = {};
  for (const [input, [axis, scale]] of pointerChannels) {
    inputs[input] = raw[axis] * scale;
  }
  if (!independentRoll) inputs.FaceAngleZ = mouseRoll(nx, ny);
  inputs.Breath = (Math.sin(timeSec * 1.8) + 1) * 0.5;
  return inputs;
}

/**
 * Independent pointer/tracking input state machine backed by standard .vtube.json.
 * Strictly sits outside evaluateRig() so manual slider input and outer tracking never collide.
 */
export class NineAxisFollow {
  constructor({ wake, apply, clearRoll, blocked, createVTubeMapper }) {
    Object.assign(this, { wake, apply, clearRoll, blocked, createVTubeMapper });
    this.following = false;
    this.rollPreview = false;
    this.rollMapper = null;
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
    this.rollMapper = null;
    this.abortController.abort();
    this.owner = null;
    this.vtubeDoc = null;
    this.mapper = null;
  }

  setVTube(doc, parametersDoc = null) {
    this.mapper = doc ? this.createVTubeMapper(doc, { parameterDoc: parametersDoc ?? undefined }) : null;
    this.setRollPreview(false);
    this.lastMapped = null;
    this.vtubeDoc = doc ?? null;
    this.independentRoll = !!parametersDoc?.bindings?.some(binding => binding.id === 'headZ') ||
      !!doc?.ParameterSettings.some(m => m.OutputLive2D === 'ParamHeadInputZ');
    // Scope the temporary input to head Z even if another output also uses FaceAngleZ.
    const roll = this.independentRoll && doc?.ParameterSettings.find(
      setting => setting.Input === 'FaceAngleZ' && setting.OutputLive2D === 'ParamAngleZ');
    this.rollMapper = roll ? this.createVTubeMapper({ ParameterSettings: [roll] }, { parameterDoc: parametersDoc }) : null;
    const start = this.lastPointer ?? { x: 0, y: 0 };
    this.mapper?.map(defaultTrackingInputs(start.x, start.y, 0, this.independentRoll));
  }

  setRollPreview(enabled) {
    const next = !!this.rollMapper && enabled;
    if (this.rollPreview === next) return;
    this.rollPreview = next;
    this.rollMapper?.reset();
    this.lastMapped = null;
    // A checkbox click interrupts pointer tracking. Drop the preview value
    // immediately, even when no new pointer frame will arrive.
    if (!next) this.clearRoll?.();
  }

  configure(owner, following) {
    if (owner !== this.owner || following !== this.following) {
      this.stop();
      this.mapper?.reset();
      this.mapper?.map(defaultTrackingInputs(0, 0, 0, this.independentRoll));
      this.rollMapper?.reset();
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
    if (!this.following || !this.mapper || !isTrackingPointer(event)) return;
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

    const inputs = defaultTrackingInputs(pointer.x, pointer.y, now / 1000, this.independentRoll);
    const options = { dt: dtMs / 1000 };
    const params = this.mapper.map(inputs, options);
    if (this.rollPreview) {
      const roll = this.rollMapper.map({ FaceAngleZ: mouseRoll(pointer.x, pointer.y) }, options);
      params.ParamAngleZ = roll.ParamAngleZ;
    }
    // Keep sampling a held target only while a filter or a clock input moves.
    if (this.lastMapped &&
        Object.keys(params).every(id => Math.abs(params[id] - this.lastMapped[id]) < 1e-6)) {
      if (!this.vtubeDoc.ParameterSettings.some(setting => setting.Input === 'Breath')) this.lastPointer = null;
      return false;
    }
    this.lastMapped = params;
    this.apply(params, inputs);
    return true;
  }
}
