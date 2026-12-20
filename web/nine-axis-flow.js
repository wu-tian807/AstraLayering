import { unitProgress } from './unit-progress.js';
import { flowStepHeading } from './flow-step-ui.js';

// Recovery targets the whole step. Its rounds are display rows only.
export function nineAxisStepCard(step, { index = 6, esc, icon, statusMark, statusLabel, content, collapsed, selected, activity, section }) {
  const key = `${index}:${step.id}`, closed = collapsed.has(key);
  const outputs = content(step);
  return `<section class="step-node nine-axis-step ${closed ? 'node-collapsed' : ''} ${step.status} ${selected === step.id ? 'selected' : ''}" data-node="${key}">
    ${flowStepHeading(step, { index, closed, esc, icon, statusMark, statusLabel })}
    ${!closed ? `<div class="step-content nine-step-content">${step.note ? `<p class="step-summary" title="${esc(step.note)}">${esc(step.note)}</p>` : ''}${activity ? activity(index, step) : unitProgress(step, { index, section, esc, icon, statusMark, statusLabel })}${outputs ? `<div class="nine-step-outputs">${outputs}</div>` : ''}</div>` : ''}
  </section>`;
}
