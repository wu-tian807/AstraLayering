import { flowStepHeading } from './flow-step-ui.js';

// Branches have their own recovery target. Rounds display progress within one branch.
export function nineAxisStepCard(step, { index = 6, esc, icon, statusMark, statusLabel, content, collapsed, selected }) {
  const key = `${index}:${step.id}`, closed = collapsed.has(key);
  const outputs = content(step);
  const row = (task, title = task.title) => {
    const body = content(task);
    const heading = `${statusMark(task.status)}<span class="nine-task-title">${esc(title)}</span><span class="nine-task-status">${esc(statusLabel(task.status))}</span>`;
    const attrs = `class="nine-task ${task.status}" data-node="${index}:${task.id}"`;
    return body ? `<details ${attrs} data-details="nine-output:${esc(task.id)}"><summary class="nine-task-heading">${heading}${icon('down')}</summary><div class="nine-task-body">${body}</div></details>`
      : `<div ${attrs}><div class="nine-task-heading">${heading}</div></div>`;
  };
  const roundRows = (task, attribute) => (task.rounds ?? []).map(round =>
    `<div class="nine-task ${round.status}" ${attribute}="${esc(round.id)}"><div class="nine-task-heading">${statusMark(round.status)}<span class="nine-task-title">${esc(round.title)}</span><span class="nine-task-status">${esc(statusLabel(round.status))}</span></div></div>`).join('')
    + (task.roundNotice ? `<p class="step-activity">${esc(task.roundNotice)}</p>` : '');
  const children = step.children || [];
  const model = children.find(child => child.id === 'step03_angles/model');
  let branches = '';
  if (model) {
    branches = `<div class="nine-task-group">${row(model)}${roundRows(model, 'data-angle-round')}</div>
      <div class="nine-task-group">${children.filter(child => child !== model).map(task => row(task)).join('')}</div>`;
  } else if (children.length) {
    branches = `<div class="nine-task-group"><div class="nine-group-heading"><h4>单轴制作</h4><span>${children.length===2?'双方向并行':`${children.length} 方向并行`} · 完成后合并</span></div>${children.map(task => row(task)).join('')}</div>`;
  }
  if (step.rounds?.length) {
    const roundAttribute = index === 7 ? 'data-body-round' : 'data-hair-round';
    branches += `<div class="nine-task-group"><div class="nine-group-heading"><h4>分轮制作</h4><span>依次执行</span></div>${roundRows(step, roundAttribute)}</div>`;
  }
  return `<section class="step-node nine-axis-step ${children.length ? 'nine-axis-branches' : ''} ${closed ? 'node-collapsed' : ''} ${step.status} ${selected === step.id ? 'selected' : ''}" data-node="${key}">
    ${flowStepHeading(step, { index, closed, esc, icon, statusMark, statusLabel })}
    ${!closed ? `<div class="step-content nine-step-content">${step.note ? `<p class="step-summary" title="${esc(step.note)}">${esc(step.note)}</p>` : ''}${branches}${outputs ? `<div class="nine-step-outputs">${outputs}</div>` : ''}</div>` : ''}
  </section>`;
}
