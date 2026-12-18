import { unitProgress } from './unit-progress.js';
import { flowStepHeading } from './flow-step-ui.js';

// Branches have recovery targets. Round rows report progress within their step.
export function nineAxisStepCard(step, { index = 6, esc, icon, statusMark, statusLabel, content, collapsed, selected, activity }) {
  const key = `${index}:${step.id}`, closed = collapsed.has(key);
  const outputs = content(step);
  const row = (task, title = task.title) => {
    const body = content(task);
    const heading = `${statusMark(task.status)}<span class="nine-task-title">${esc(title)}</span><span class="nine-task-status">${esc(statusLabel(task.status))}</span>`;
    const attrs = `class="nine-task ${task.status}" data-node="${index}:${task.id}"`;
    return body ? `<details ${attrs} data-details="nine-output:${esc(task.id)}"><summary class="nine-task-heading">${heading}${icon('down')}</summary><div class="nine-task-body">${body}</div></details>`
      : `<div ${attrs}><div class="nine-task-heading">${heading}</div></div>`;
  };
  const children = step.children || [];
  let branches = '';
  if (children.length) {
    branches = `<div class="nine-task-group"><div class="nine-group-heading"><h4>单轴制作</h4><span>${children.length===2?'双方向并行':`${children.length} 方向并行`} · 完成后合并</span></div>${children.map(task => row(task)).join('')}</div>`;
  }
  return `<section class="step-node nine-axis-step ${children.length ? 'nine-axis-branches' : ''} ${closed ? 'node-collapsed' : ''} ${step.status} ${selected === step.id ? 'selected' : ''}" data-node="${key}">
    ${flowStepHeading(step, { index, closed, esc, icon, statusMark, statusLabel })}
    ${!closed ? `<div class="step-content nine-step-content">${step.note ? `<p class="step-summary" title="${esc(step.note)}">${esc(step.note)}</p>` : ''}${branches}${activity ? activity(index, step) : unitProgress(step, { index, esc, icon, statusMark, statusLabel })}${outputs ? `<div class="nine-step-outputs">${outputs}</div>` : ''}</div>` : ''}
  </section>`;
}
