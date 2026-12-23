import { t } from '../i18n.js';
import { projectionLayers } from './projection-model.js';
const $ = s => document.querySelector(s);
const short = name => String(name || '').split('/').at(-1);
export class ProjectionPanel {
  constructor(layers, source, canEditProjections) {
    this.layers = layers; this.source = source; this.canEditProjections = canEditProjections;
  }
  render() {
    const bindings = this.source()?.shadowBindings, panel = this.layers;
    const shadows = projectionLayers(bindings, panel.displayedLayers);
    const key = JSON.stringify([bindings, panel.session, panel.selected, panel.isLivePreview, this.canEditProjections(),
      shadows.map(s => [s.layer?.id, s.layer?.visible, s.layer?.opacity, panel.canToggleEye(s.layer)])]);
    if (key === this.key) return; this.key = key;
    $('#projection-count').textContent = shadows.length ? t('projectionPanel.count', { shadows: shadows.length }) : '';
    const missing = shadows.filter(s => !s.layer).length;
    $('#projection-status').textContent = !shadows.length ? t('projectionPanel.missing')
      : missing ? t('projectionPanel.unmatched', { missing }) : !panel.editable ? t('projectionPanel.readonly') : !this.canEditProjections() ? t('projectionPanel.disabled') : t('projectionPanel.synced');
    const rows = shadows.map(s => {
      const row = document.createElement('div'); row.className = 'projection-row';
      const id = s.id ?? s.shadowLayerUuid;
      row.dataset.shadow = id;
      row.classList.toggle('selected', !!s.layer && panel.selected === s.layer.id);
      const toggle = document.createElement('input'); toggle.type = 'checkbox';
      toggle.checked = !!s.layer?.visible; toggle.disabled = !this.canEditProjections() || !panel.canToggleEye(s.layer);
      toggle.setAttribute('aria-label', t('projectionPanel.show', { value: s.layer?.name || id }));
      toggle.onchange = () => { panel.setVisible(s.layer.id, toggle.checked); this.render(); };
      const select = document.createElement('button'); select.className = 'projection-select';
      select.disabled = !s.layer; select.title = s.notes || id;
      const label = document.createElement('b'); label.textContent = short(s.layer?.name) || id;
      const relation = document.createElement('small'); relation.textContent =
        `${s.casters.map(l => short(l.name)).join(t('common.separator')) || short(s.casterPartId)} → ${s.receivers.map(l => short(l.name)).join(t('common.separator')) || (s.receiverPartIds ?? [s.receiverPartId]).map(short).join(t('common.separator'))}`;
      select.append(label, relation);
      select.onclick = () => { panel.select(s.layer.id); this.render(); };
      row.append(toggle, select); return row;
    });
    $('#projection-list').replaceChildren(...rows);
  }
}
