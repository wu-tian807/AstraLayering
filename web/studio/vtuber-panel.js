import { t, bindLabel, setText, parameterName } from '../i18n.js';
import { POSE_AXES } from '../parameter-catalog.js';
import { validateVTube } from './deformer/index.js';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (typeof text === 'function') {
    // Keep the text node separate from any input nested in this label.
    const caption = document.createTextNode('');
    node.append(caption);
    bindLabel(node, () => { caption.data = text(); });
  } else if (text !== undefined) node.textContent = text;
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
    bindLabel(input, () => input.setAttribute('aria-label', `${target} ${label()}`));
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
      setText(error, 'vtuberPanel.invalid');
      return;
    }
    setText(error, null);
    Object.assign(setting, candidate);
    syncDirection();
    onEdit();
  };
  const reverseOutput = () => {
    const a = fields.OutputRangeLower, b = fields.OutputRangeUpper;
    [a.value, b.value] = [b.value, a.value];
    apply();
  };
  const reverse = button(() => t('vtuberPanel.reverse'), reverseOutput);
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
    shortcut.textContent = t('vtuberPanel.body') + axis + (shortcut.disabled ? t('vtuberPanel.fixed') : reversed ? t('vtuberPanel.reversed') : t('vtuberPanel.direct'));
    shortcut.setAttribute('aria-pressed', String(reversed));
  }
  if (shortcut) {
    shortcut.id = 'rig-body-' + axis.toLowerCase() + '-flip';
    bindLabel(shortcut, () => {
      shortcut.title = setting.Input + ' → ' + target + t('vtuberPanel.swapHint');
      syncDirection();
    });
    shortcuts.append(shortcut);
  }
  reverse.dataset.i18nTitle = 'vtuberPanel.swap';
  reverse.title = t(reverse.dataset.i18nTitle);
  const heading = element('div', undefined, 'panel-heading');
  const name = element('strong', () => parameterName(byId.get(target)?.spec ?? { id: target }));
  name.title = target;
  heading.append(name, reverse);
  row.append(heading);
  for (const [prefix, title] of [['Input', () => t('vtuberPanel.input')], ['Output', () => t('vtuberPanel.output')]]) {
    const line = element('div', undefined, 'vtuber-values');
    line.append(element('span', title), field(prefix + 'RangeLower', () => title() + t('vtuberPanel.start')), field(prefix + 'RangeUpper', () => title() + t('vtuberPanel.end')));
    row.append(line);
  }
  const smoothing = element('label', () => t('vtuberPanel.smooth'), 'vtuber-values');
  smoothing.append(field('Smoothing', () => t('vtuberPanel.smoothing')));
  const flags = element('div', undefined, 'vtuber-flags');
  for (const [key, label] of [['ClampInput', () => t('vtuberPanel.clampInput')], ['ClampOutput', () => t('vtuberPanel.clampOutput')]]) {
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
  section.append(element('summary', () => t('vtuberPanel.movement')));
  const row = element('div', undefined, 'vtuber-route');
  row.dataset.target = 'ModelPositionMovement';
  const fields = {};
  const error = element('span', '', 'vtuber-error');
  error.setAttribute('role', 'status');
  const field = (key, label, type = 'number') => {
    const input = element('input');
    input.dataset.field = key;
    input.type = type;
    bindLabel(input, () => input.setAttribute('aria-label', t('vtuberPanel.movementLabel', { label: label() })));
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
      setText(error, 'vtuberPanel.numbers');
      return;
    }
    setText(error, null);
    vtubeDoc.ModelPositionMovement = candidate;
    onPositionEdit();
  };
  const enable = element('label', () => t('vtuberPanel.enable'), 'toggle');
  enable.prepend(field('Use', () => t('vtuberPanel.on'), 'checkbox'));
  const flags = element('div', undefined, 'vtuber-flags');
  flags.append(enable);
  row.append(flags);
  for (const axis of ['X', 'Y', 'Z']) {
    const line = element('div', undefined, 'vtuber-values');
    line.append(element('span', axis), field(axis, () => t('vtuberPanel.sensitivity', { axis })), field('Smoothing' + axis, () => t('vtuberPanel.axisSmooth', { axis })));
    row.append(line);
  }
  row.append(error);
  row.addEventListener('input', apply);
  section.append(row);
  return section;
}

export function vtuberEditor({ byId, outputs, signals, inactive, positionMovement }, openSignals, onEdit, vtubeDoc = null, onPositionEdit = null) {
  const panel = element('section', undefined, 'vtuber-editor');
  if (signals.size || positionMovement?.Use) {
    panel.append(element('p', () => t('vtuberPanel.hint'), 'muted'));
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
    signal.append(element('summary', () => t('catalog.group', { label: input, size: settings.length })));
    for (const setting of settings) signal.append(routeEditor(setting, () => onEdit(input), shortcuts, byId));
    panel.append(signal);
  }
  if (vtubeDoc && onPositionEdit && (signals.size || positionMovement?.Use)) {
    panel.append(positionMovementEditor(positionMovement, vtubeDoc, openSignals, onPositionEdit));
  }
  if (shortcuts.childElementCount) panel.prepend(shortcuts);
  if (inactive.length) {
    const list = element('details', undefined, 'rig-category');
    list.append(element('summary', () => t('vtuberPanel.inactive', { inactive: inactive.length })));
    for (const { input, target } of inactive) {
      const reason = !byId.has(target) ? 'missing' : outputs.has(target) ? 'outputs' : 'locked';
      list.append(element('div', () => `${input} → ${target} (${t('catalog.' + reason)})`, 'rig-mapping inactive'));
    }
    panel.append(list);
  }
  return panel;
}
