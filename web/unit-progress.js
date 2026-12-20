import { reportInline } from './report-markdown.js';

const verdicts = { pass: '通过', revise: '需修复', blocked: '已阻断' };
const labels = { main: '制作', initial: '制作', draw: '绘制', painting: '绘制', review: '审阅', repair: '修复', author: '制作' };

// Plans describe the remaining work only. Preserve the recorded order, including
// repeated ids in different executions, when a plan changes or a loop branches.
function rowsFor(step, section, units, review) {
  const plan = step.rounds ?? section.unitPlans?.[step.id] ?? [];
  const names = new Map((review ? step.children : plan).map(row => [row.id, row]));
  const rows = units.map(unit => {
    const item = names.get(unit.id);
    let status = unit.state === 'completed' ? 'done' : unit.state;
    if (status === 'running' && ['failed', 'blocked', 'interrupted', 'throttled'].includes(step.status))
      status = step.status;
    const title = item?.title ?? (unit.targets?.length ? unit.targets.join(' · ') :
      Object.hasOwn(labels, unit.id) ? labels[unit.id] : unit.id);
    return { id: unit.id, title, status, unit };
  });
  if (['done', 'saving', 'skipped'].includes(step.status)) return rows;
  if (review) {
    // Later reviews and repairs are conditional. Show them once dispatched.
    for (const item of step.children.slice(0, 2)) {
      if (rows.some(row => row.id === item.id)) continue;
      if (item.id === 'draw' && rows.length) continue;
      rows.push(item);
    }
  } else if (rows.every((row, i) => row.id === plan[i]?.id)) {
    for (const item of plan.slice(rows.length)) rows.push({ status: 'pending', ...item });
  }
  return rows;
}

export function unitProgress(step, { index, section = {}, esc, icon, statusMark, statusLabel, evidence }) {
  if (step.status === 'unrecorded') return '';
  const units = section.units?.[step.id];
  if (units?.length === 0 && step.status === 'done')
    return '<p class="unit-archive" title="已保存交付结果，未记录本步的 Agent 轮次">仅有交付记录</p>';
  const review = step.id === 'step01' && step.children?.some(child => child.id === 'draw');
  const rows = rowsFor(step, section, units ?? [], review);
  if (!rows.length) return '';
  const replies = section.replies?.[step.id] ?? [];
  const lastReply = rows.findLast(row => row.unit?.reply !== undefined);
  const fixed = !!(step.rounds?.length || section.unitPlans?.[step.id]?.length);
  const count = rows.filter(row => row.status === 'done').length;
  const agents = new Set(rows.map(row => row.unit?.agentNo).filter(Boolean));
  const shared = rows.length > 1 && agents.size === 1 && !rows.some(row => row.unit?.occurrence);
  const agentTag = no => 'Agent #' + String(no).padStart(3, '0');
  const heading = rows.length === 1 ? '' : `<div class="unit-heading"><strong>${review ? '绘制与复核' : fixed ? '分轮制作' : '执行记录'}</strong>${shared ? `<small>${esc(agentTag([...agents][0]))}</small>` : ''}
    <span>${fixed ? `${count} / ${rows.length}` : `已完成 ${count} 项`}</span></div>`;
  const contents = rows.map(row => {
    const { unit, status, id, title } = row;
    const reply = replies[unit?.reply];
    const agent = unit?.agentNo && !shared ? agentTag(unit.agentNo) : '';
    const occurrence = unit?.occurrence?.replace(/^depth0*(\d+)$/, '第 $1 层');
    const message = section.messages?.[id];
    const meta = [occurrence, agent, unit?.repairsUsed ? `返修 ${unit.repairsUsed} 次` : ''].filter(Boolean).join(' · ');
    const label = verdicts[unit?.verdict] ?? (status === 'skipped' ? '无需执行' : statusLabel(status));
    const text = `${statusMark(status)}<span class="nine-task-title" title="${esc(title)}">${esc(title)}${meta ? `<small>${esc(meta)}</small>` : ''}</span>
      <span class="nine-task-status" data-verdict="${esc(unit?.verdict ?? '')}">${esc(label)}</span>`;
    const attr = step.id === 'step02_angles' ? 'data-angle-round' : step.id === 'step03_hair' ? 'data-hair-round' : 'data-unit';
    const attrs = `class="nine-task ${esc(status)}" ${attr}="${esc(id)}"`;
    const notice = unit?.error || (message !== section.messages?.[step.id] ? message : '');
    const body = (reply ? `<p class="review-feedback agent-reply">${reportInline(reply.text)}</p>${evidence?.(reply.evidence) ?? ''}` : '')
      + (notice ? `<p class="unit-notice">${esc(notice)}</p>` : '');
    if (!body) return `<div ${attrs}><div class="nine-task-heading">${text}</div></div>`;
    const key = `unit:${index}:${step.id}:${unit?.executionId ?? ''}:${id}`;
    return `<details ${attrs} data-details="${esc(key)}"${row === lastReply || notice ? ' open' : ''}>
      <summary class="nine-task-heading">${text}${icon('down')}</summary><div class="nine-task-body">${body}</div></details>`;
  }).join('');
  const notice = step.roundNotice ? `<p class="step-activity">${esc(step.roundNotice)}</p>` : '';
  return `<div class="nine-task-group unit-progress">${heading}${contents}${notice}</div>`;
}
