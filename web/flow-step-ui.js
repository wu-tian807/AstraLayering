import { t, tHtml } from './i18n.js';
// Stage cards and their overview use the same execution tree. A planned step
// is visible before it has saved any products.
export function flowStepHeading(step, { index, status = step.status, closed, esc, icon, statusMark, statusLabel }) {
  const key = `${index}:${step.id}`;
  return `<div class="step-heading"><button class="step-node-heading" data-step="${key}">${statusMark(status)}<h3>${esc(step.title)}</h3><small class="step-state" title="${esc(step.id)}">${esc(statusLabel(status))}</small></button><button class="icon-button" data-step-toggle="${key}" aria-label="${closed ? tHtml('layerPanel.expand') : tHtml('layerPanel.collapse')} ${esc(step.title)}" aria-expanded="${!closed}">${icon(closed ? 'chevron' : 'down')}</button></div>`;
}

export function flowStepList(steps, { index, esc, icon, statusMark, statusLabel }) {
  const list = (nodes, nested = false) => `<ol class="flow-step-list ${nested ? 'flow-step-children' : ''}">${nodes.map((step, order) => {
    const children = step.children || [];
    const ordinal = step.id.match(/^step([0-9]+)_/)?.[1] ?? String(order + 1).padStart(2, '0');
    const label = step.status === 'skipped' ? t('workbench.skip') : statusLabel(step.status);
    const mark = step.status === 'skipped' ? `<span class="phase-mark" aria-label="${tHtml('workbench.skip')}">${icon('arrow')}</span>` : statusMark(step.status);
    return `<li><button class="flow-plan-step" data-step="${index}:${step.id}" title="${esc(label)}">${nested ? '' : `<span class="step-ordinal">${ordinal}</span>`}<span class="flow-plan-title">${esc(step.title)}</span>${mark}</button>${children.length ? list(children, true) : ''}</li>`;
  }).join('')}</ol>`;
  return list(steps);
}
