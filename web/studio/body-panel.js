import { evaluateVTubeMapping } from './deformer/index.js';

const $ = id => document.getElementById(id);
const axes = [
  ['ParamBodyAngleX', 'X 转身'], ['ParamBodyAngleY', 'Y 起落'], ['ParamBodyAngleZ', 'Z 侧倾'],
];
const roll = 'FaceAngleZ';
const distance = 'ParamBodyDistance';
const distanceInput = 'ParamBodyDistanceInput';

export class BodyPanel {
  constructor(rig, setFollow) {
    this.rig = rig;
    this.setFollow = setFollow;
    this.sliders = new Map();
    this.flips = new Set();
    $('body-static').onclick = () => this.setDynamic(false);
    $('body-follow').onclick = () => this.setDynamic(true);
    $('body-reset').onclick = () => this.reset();
  }

  configure(parameters, vtube) {
    this.sliders.clear();
    this.flips.clear();
    this.roll = 0;
    this.active = this.dynamic = false;
    const specs = new Map(parameters?.parameters.map(p => [p.id, p]));
    const bound = new Set(parameters?.bindings.flatMap(b => b.axes.map(a => a.parameterId)));
    this.available = axes.some(([id]) => bound.has(id));
    $('body-empty').hidden = this.available;
    $('body-controls').hidden = $('body-reset').disabled = !this.available;
    $('body-switches').replaceChildren();
    $('body-axes').replaceChildren();
    if (!this.available) return;
    this.defaults = Object.fromEntries([...specs.values()].filter(p =>
      /^(Param(Body)?Angle|Param(Head|Body)Input)[XYZ]$/.test(p.id) || p.id === distance || p.id === distanceInput).map(p => [p.id, p.default]));
    const settings = vtube?.ParameterSettings ?? [];
    this.rollMapping = { ParameterSettings: settings.filter(m => m.Input === roll) };
    this.hasDrives = ['X', 'Y', 'Z'].every(axis => settings.some(m =>
      m.Input === 'FaceAngle' + axis && m.OutputLive2D === 'ParamBodyInput' + axis));
    this.hasDistanceDrive = specs.has(distanceInput);
    for (const [id, label] of axes) if (bound.has(id)) this.addSlider(id, label, specs.get(id));
    if (this.hasDrives) {
      this.addSlider(roll, 'Z 歪头', { min: -30, max: 30, default: 0 });
      for (const axis of ['X', 'Z']) {
        const id = 'ParamBodyInput' + axis;
        const setting = settings.find(m => m.OutputLive2D === id);
        const reverse = setting.OutputRangeLower > setting.OutputRangeUpper;
        const button = document.createElement('button');
        const update = () => {
          const reversed = reverse !== this.flips.has(id);
          button.textContent = axis + (reversed ? ' 反绑' : ' 正绑');
          button.setAttribute('aria-pressed', String(reversed));
        };
        button.id = 'body-binding-' + axis;
        button.onclick = () => {
          if (this.flips.has(id)) this.flips.delete(id);
          else this.flips.add(id);
          update();
          this.rig.syncControlValues();
          this.rig.requestDraw();
        };
        update();
        $('body-switches').append(button);
      }
    }
    if (bound.has(distance)) this.addSlider(distance, '前后倾', specs.get(distance));
  }

  addSlider(id, label, { min, max, default: rest }) {
    const row = document.createElement('label');
    const input = document.createElement('input'), output = document.createElement('output');
    row.className = 'body-row';
    Object.assign(input, { type: 'range', id: 'body-' + id, min, max, step: (max - min) / 200 });
    const set = value => {
      if (id === roll) {
        this.roll = value;
        this.rig.setManualParams(evaluateVTubeMapping(this.rollMapping, { [roll]: value }), true);
      } else if (id === distance && this.dynamic && this.hasDistanceDrive) {
        this.rig.setManualParams({ [distanceInput]: value }, true);
      } else this.rig.setManualParams({ [id]: value }, this.dynamic);
    };
    input.oninput = () => set(input.valueAsNumber);
    input.ondblclick = () => set(rest);
    row.append(label, input, output);
    $('body-axes').append(row);
    this.sliders.set(id, { row, input, output });
  }

  present(visible, following, ready) {
    this.active = visible && this.available;
    const canFollow = this.hasDrives && ready && this.rig.physics.runnable;
    this.dynamic = !!(this.active && following && canFollow);
    if (!this.active) return;
    $('body-static').setAttribute('aria-pressed', String(!this.dynamic));
    $('body-follow').setAttribute('aria-pressed', String(this.dynamic));
    $('body-follow').disabled = !canFollow;
    $('body-switches').hidden = !this.dynamic;
    $('body-guide').textContent = this.dynamic ? '鼠标左右转头，上下抬头或低头。正反绑只影响预览。' :
      canFollow ? '已关闭跟随和物理。双击滑杆可单独归零。' : '可单独查看已完成的姿势。头身物理就绪后可跟随预览。';
    for (const [id, { row }] of this.sliders) row.hidden = id !== distance && (id === roll) !== this.dynamic;
  }

  setDynamic(next) {
    if (next === this.dynamic) return;
    this.setFollow(next);
    this.reset();
  }

  reset() {
    this.roll = 0;
    this.rig.setManualParams(this.defaults);
    if (this.dynamic) this.rig.physics.reset();
  }

  apply(values) {
    if (!this.dynamic) return;
    for (const id of this.flips) values[id] = -values[id];
  }

  sync(pose) {
    if (!this.active) return;
    for (const [id, { input, output }] of this.sliders) {
      const value = id === roll ? this.roll
        : id === distance && this.dynamic && this.hasDistanceDrive ? pose[distanceInput]
          : pose[id];
      if (!Number.isFinite(value)) continue;
      input.value = String(value);
      output.value = String(Math.round(value * 100) / 100);
      input.style.setProperty('--fill', ((value - input.min) / (input.max - input.min)) * 100 + '%');
    }
  }
}
