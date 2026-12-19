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
    $('#projection-count').textContent = shadows.length ? `${shadows.length} 项` : '';
    const missing = shadows.filter(s => !s.layer).length;
    $('#projection-status').textContent = !shadows.length ? '未发现投影关系；从已完成蒙版制作的项目加载'
      : missing ? `${missing} 项未找到对应图层，请更新项目` : !panel.editable ? '当前画面只读' : !this.canEditProjections() ? '阴影显示已关闭' : '开关与图层同步';
    const rows = shadows.map(s => {
      const row = document.createElement('div'); row.className = 'projection-row';
      const id = s.id ?? s.shadowLayerUuid;
      row.dataset.shadow = id;
      row.classList.toggle('selected', !!s.layer && panel.selected === s.layer.id);
      const toggle = document.createElement('input'); toggle.type = 'checkbox';
      toggle.checked = !!s.layer?.visible; toggle.disabled = !this.canEditProjections() || !panel.canToggleEye(s.layer);
      toggle.setAttribute('aria-label', `显示投影 ${s.layer?.name || id}`);
      toggle.onchange = () => { panel.setVisible(s.layer.id, toggle.checked); this.render(); };
      const select = document.createElement('button'); select.className = 'projection-select';
      select.disabled = !s.layer; select.title = s.notes || id;
      const label = document.createElement('b'); label.textContent = short(s.layer?.name) || id;
      const relation = document.createElement('small'); relation.textContent =
        `${s.casters.map(l => short(l.name)).join('、') || short(s.casterPartId)} → ${s.receivers.map(l => short(l.name)).join('、') || (s.receiverPartIds ?? [s.receiverPartId]).map(short).join('、')}`;
      select.append(label, relation);
      select.onclick = () => { panel.select(s.layer.id); this.render(); };
      row.append(toggle, select); return row;
    });
    $('#projection-list').replaceChildren(...rows);
  }
}
