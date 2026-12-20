import { reportInline } from './report-markdown.js';

const verdicts = { pass: '通过', revise: '需修复', blocked: '已阻断' };
const labels = { main: '制作', initial: '制作', draw: '绘制', painting: '绘制', review: '审阅', repair: '修复', author: '制作' };

// Only extend an exact prefix. A different order or a shorter, already
// published run belongs to another plan and must retain its recorded names.
function rowsFor(status, units, plan) {
  const closed = ['done', 'saving', 'skipped'].includes(status);
  const review = plan?.kind === 'review';
  const fixed = plan?.kind === 'fixed' && (!closed || units.length === plan.rounds.length)
    && units.every((unit, i) => unit.id === plan.rounds[i]?.id);
  const rounds = fixed || review ? plan.rounds : [];
  const names = new Map(rounds.map(row => [row.id, row.title]));
  const rows = units.map(unit => {
    let state = unit.state === 'completed' ? 'done' : unit.state;
    if (state === 'running' && ['failed', 'blocked', 'interrupted', 'throttled'].includes(status))
      state = status;
    const title = names.get(unit.id) ?? (unit.targets?.length ? unit.targets.join(' · ') : unit.name)
      ?? (Object.hasOwn(labels, unit.id) ? labels[unit.id] : unit.id);
    return { id: unit.id, title, status: state, unit };
  });
  if (!closed) {
    for (const item of rounds.slice(rows.length)) {
      if (!item.conditional && !rows.some(row => row.id === item.id)) rows.push({ ...item, status: 'pending' });
    }
  }
  const firstOpen = rows.find(row => row.status !== 'done');
  const next = fixed && status === 'interrupted' && rows[0]?.status === 'done' && firstOpen?.status === 'pending'
    ? firstOpen : undefined;
  return { rows, fixed, review, next };
}

export function unitProgress(step, { index, section = {}, esc, icon, statusMark, statusLabel, evidence }) {
  if (step.status === 'unrecorded') return '';
  const units = section.units?.[step.id];
  if (units?.length === 0 && step.status === 'done')
    return '<p class="unit-archive" title="已保存交付结果，未记录本步的 Agent 轮次">仅有交付记录</p>';
  const { rows, fixed, review, next } = rowsFor(step.status, units ?? [], section.unitPlans?.[step.id]);
  if (!rows.length) return '';
  const replies = section.replies?.[step.id] ?? [];
  const lastReply = rows.findLast(row => row.unit?.reply !== undefined);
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
    const attrs = `class="nine-task ${esc(status)}" data-unit="${esc(id)}"`;
    const notice = unit?.error || (message !== section.messages?.[step.id] ? message : '');
    const body = (reply ? `<p class="review-feedback agent-reply">${reportInline(reply.text)}</p>${evidence?.(reply.evidence) ?? ''}` : '')
      + (notice ? `<p class="unit-notice">${esc(notice)}</p>` : '');
    if (!body) return `<div ${attrs}><div class="nine-task-heading">${text}</div></div>`;
    const key = `unit:${index}:${step.id}:${unit?.executionId ?? ''}:${id}`;
    return `<details ${attrs} data-details="${esc(key)}"${row === lastReply || notice ? ' open' : ''}>
      <summary class="nine-task-heading">${text}${icon('down')}</summary><div class="nine-task-body">${body}</div></details>`;
  }).join('');
  const notice = next ? `<p class="step-activity">继续后制作${esc(next.title)}</p>` : '';
  return `<div class="nine-task-group unit-progress">${heading}${contents}${notice}</div>`;
}
