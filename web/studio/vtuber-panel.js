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

// Settings here belong to the preview copy. Keep incomplete number edits out of both mappers.
function routeEditor(setting, onEdit) {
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
    onEdit();
  };
  const reverse = button('反向', () => {
    const a = fields.OutputRangeLower, b = fields.OutputRangeUpper;
    [a.value, b.value] = [b.value, a.value];
    apply();
  });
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

export function vtuberEditor({ signals, inactive }, openSignals, onEdit) {
  const panel = element('section', undefined, 'vtuber-editor');
  if (signals.size) {
    panel.append(element('p', '在「模型参数 → 面捕信号」中调试这些映射。九轴预设和模型参数直绑独立生效。刷新或换快照后还原。', 'muted'));
  }
  for (const [input, settings] of signals) {
    const signal = element('details', undefined, 'rig-category');
    signal.dataset.signal = input;
    signal.open = openSignals.has(input);
    signal.addEventListener('toggle', () => {
      if (!signal.isConnected) return;
      if (signal.open) openSignals.add(input);
      else openSignals.delete(input);
    });
    signal.append(element('summary', `${input}（${settings.length}）`));
    for (const setting of settings) signal.append(routeEditor(setting, () => onEdit(input)));
    panel.append(signal);
  }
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
