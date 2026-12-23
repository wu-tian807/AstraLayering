import { POSE_AXES } from '../parameter-catalog.js';
import { validateVTube } from './deformer/index.js';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function reversedMapping(setting) {
  return !!setting && (setting.InputRangeLower > setting.InputRangeUpper) !== (setting.OutputRangeLower > setting.OutputRangeUpper);
}

// Settings here belong to the preview copy. Keep incomplete number edits out of both mappers.
function routeEditor(setting, onEdit, shortcuts, byId) {
  const row = element('div', undefined, 'vtuber-route');
  const target = setting.OutputLive2D;
  row.dataset.target = target;
  const fields = {};
  const error = element('span', '', 'vtuber-error');
  error.setAttribute('role', 'status');
  const field = (key, label, type = 'number') => {
    const input = element('input');
    input.dataset.field = key;
    input.type = type;
    input.setAttribute('aria-label', `${target} ${label}`);
    if (type === 'checkbox') input.checked = !!setting[key];
    else {
      input.step = 'any';
      input.value = String(setting[key] ?? 0);
      if (key === 'Smoothing') input.min = '0';
    }
    fields[key] = input;
    return input;
  };
  const apply = () => {
    const candidate = { ...setting };
    for (const [key, input] of Object.entries(fields)) {
      candidate[key] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
    }
    try {
      validateVTube({ ParameterSettings: [candidate] });
    } catch {
      error.textContent = '请填有效数值，输入端点需不同，平滑度需非负。';
      return;
    }
    error.textContent = '';
    Object.assign(setting, candidate);
    syncDirection();
    onEdit();
  };
  const reverseOutput = () => {
    const a = fields.OutputRangeLower, b = fields.OutputRangeUpper;
    [a.value, b.value] = [b.value, a.value];
    apply();
  };
  const reverse = button('反向', reverseOutput);
  const axis = ['X', 'Z'].find(key => {
    if (setting.Input !== 'FaceAngle' + key) return false;
    const id = POSE_AXES.body[key].id;
    return target === id || target === byId?.get(id)?.driver;
  });
  const shortcut = axis && button('', reverseOutput);
  function syncDirection() {
    if (!shortcut) return;
    const reversed = reversedMapping(setting);
    shortcut.disabled = setting.OutputRangeLower === setting.OutputRangeUpper;
    shortcut.textContent = '身体 ' + axis + (shortcut.disabled ? ' 固定' : reversed ? ' 反绑' : ' 正绑');
    shortcut.setAttribute('aria-pressed', String(reversed));
  }
  if (shortcut) {
    shortcut.id = 'rig-body-' + axis.toLowerCase() + '-flip';
    shortcut.title = setting.Input + ' → ' + target + '，点击交换输出端点';
    shortcuts.append(shortcut);
    syncDirection();
  }
  reverse.title = '交换输出区间的两个端点';
  const heading = element('div', undefined, 'panel-heading');
  heading.append(element('strong', target), reverse);
  row.append(heading);
  for (const [prefix, title] of [['Input', '输入'], ['Output', '输出']]) {
    const line = element('div', undefined, 'vtuber-values');
    line.append(element('span', title), field(prefix + 'RangeLower', title + '起点'), field(prefix + 'RangeUpper', title + '终点'));
    row.append(line);
  }
  const smoothing = element('label', '平滑', 'vtuber-values');
  smoothing.append(field('Smoothing', '平滑度'));
  const flags = element('div', undefined, 'vtuber-flags');
  for (const [key, label] of [['ClampInput', '输入限幅'], ['ClampOutput', '输出限幅']]) {
    const flag = element('label', label, 'toggle');
    flag.prepend(field(key, label, 'checkbox'));
    flags.append(flag);
  }
  row.append(smoothing, flags, error);
  row.addEventListener('input', apply);
  return row;
}

function positionMovementEditor(positionMovement, vtubeDoc, openSignals, onPositionEdit) {
  const section = element('details', undefined, 'rig-category');
  section.dataset.signal = 'ModelPositionMovement';
  section.open = openSignals.has('ModelPositionMovement');
  section.addEventListener('toggle', () => {
    if (!section.isConnected) return;
    if (section.open) openSignals.add('ModelPositionMovement');
    else openSignals.delete('ModelPositionMovement');
  });
  section.append(element('summary', '宿主位置移动（ModelPositionMovement）'));
  const row = element('div', undefined, 'vtuber-route');
  row.dataset.target = 'ModelPositionMovement';
  const fields = {};
  const error = element('span', '', 'vtuber-error');
  error.setAttribute('role', 'status');
  const field = (key, label, type = 'number') => {
    const input = element('input');
    input.dataset.field = key;
    input.type = type;
    input.setAttribute('aria-label', `宿主位置移动 ${label}`);
    if (type === 'checkbox') input.checked = !!positionMovement[key];
    else {
      input.step = 'any';
      input.value = String(positionMovement[key] ?? 0);
      if (key.startsWith('Smoothing')) input.min = '0';
    }
    fields[key] = input;
    return input;
  };
  const apply = () => {
    const candidate = { ...positionMovement };
    for (const [key, input] of Object.entries(fields)) {
      candidate[key] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
    }
    const invalidNum = ['X', 'Y', 'Z'].some(k => !Number.isFinite(candidate[k]));
    const invalidSmooth = ['SmoothingX', 'SmoothingY', 'SmoothingZ'].some(k => !Number.isFinite(candidate[k]) || candidate[k] < 0);
    if (invalidNum || invalidSmooth) {
      error.textContent = '请填有效数值，平滑度需非负。';
      return;
    }
    error.textContent = '';
    vtubeDoc.ModelPositionMovement = candidate;
    onPositionEdit();
  };
  const enable = element('label', '启用整模位置移动', 'toggle');
  enable.prepend(field('Use', '启用', 'checkbox'));
  const flags = element('div', undefined, 'vtuber-flags');
  flags.append(enable);
  row.append(flags);
  for (const axis of ['X', 'Y', 'Z']) {
    const line = element('div', undefined, 'vtuber-values');
    line.append(element('span', axis), field(axis, `${axis} 灵敏度`), field('Smoothing' + axis, `${axis} 平滑`));
    row.append(line);
  }
  row.append(error);
  row.addEventListener('input', apply);
  section.append(row);
  return section;
}

export function vtuberEditor({ byId, signals, inactive, positionMovement }, openSignals, onEdit, vtubeDoc = null, onPositionEdit = null) {
  const panel = element('section', undefined, 'vtuber-editor');
  if (signals.size || positionMovement?.Use) {
    panel.append(element('p', '在「模型参数 → 面捕信号」中调试这些映射。九轴预设和模型参数直绑独立生效。刷新或换快照后还原。', 'muted'));
  }
  const shortcuts = element('div', undefined, 'rig-mouse-actions');
  shortcuts.id = 'rig-body-flips';
  for (const [input, settings] of signals) {
    if (!settings.length) continue;
    const signal = element('details', undefined, 'rig-category');
    signal.dataset.signal = input;
    signal.open = openSignals.has(input);
    signal.addEventListener('toggle', () => {
      if (!signal.isConnected) return;
      if (signal.open) openSignals.add(input);
      else openSignals.delete(input);
    });
    signal.append(element('summary', `${input}（${settings.length}）`));
    for (const setting of settings) signal.append(routeEditor(setting, () => onEdit(input), shortcuts, byId));
    panel.append(signal);
  }
  if (vtubeDoc && onPositionEdit && (signals.size || positionMovement?.Use)) {
    panel.append(positionMovementEditor(positionMovement, vtubeDoc, openSignals, onPositionEdit));
  }
  if (shortcuts.childElementCount) panel.prepend(shortcuts);
  if (inactive.length) {
    const list = element('details', undefined, 'rig-category');
    list.append(element('summary', `失效映射（${inactive.length}）`));
    for (const { input, target, reason } of inactive) {
      list.append(element('div', `${input} → ${target}（${reason}）`, 'rig-mapping inactive'));
    }
    panel.append(list);
  }
  return panel;
}
