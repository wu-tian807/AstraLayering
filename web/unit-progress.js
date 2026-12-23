import { t, tHtml } from './i18n.js';
import { reportInline } from './report-markdown.js';

const verdicts = { pass: 'unitProgress.pass', revise: 'unitProgress.revise', blocked: 'unitProgress.blocked' };
const labels = { main: 'unitProgress.main', initial: 'unitProgress.main', draw: 'unitProgress.draw', painting: 'unitProgress.draw', review: 'unitProgress.review', repair: 'unitProgress.repair', author: 'unitProgress.main' };

// Only extend an exact prefix. A different order or a shorter, already
// published run belongs to another plan and must retain its recorded names.
function rowsFor(status, units, plan) {
  const closed = ['done', 'saving', 'skipped'].includes(status);
  const review = plan?.kind === 'review';
  const fixed = plan?.kind === 'fixed' && (!closed || units.length === plan.rounds.length)
    && units.every((unit, i) => unit.id === plan.rounds[i]?.id);
  const rounds = review ? plan.rounds.map(row => {
    const match = /^(review|repair)-(\d+)$/.exec(row.id);
    const title = row.id === 'draw' ? t('common.draw')
      : match ? t('common.' + match[1], { round: Number(match[2]) }) : row.title;
    return { ...row, title };
  }) : fixed ? plan.rounds : [];
  const names = new Map(rounds.map(row => [row.id, row.title]));
  const rows = units.map(unit => {
    let state = unit.state === 'completed' ? 'done' : unit.state;
    if (state === 'running' && ['failed', 'blocked', 'interrupted', 'throttled'].includes(status))
      state = status;
    const title = names.get(unit.id) ?? (unit.targets?.length ? unit.targets.join(' · ') : unit.name)
      ?? (Object.hasOwn(labels, unit.id) ? t(labels[unit.id]) : unit.id);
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
    return `<p class="unit-archive" title="${tHtml('unitProgress.saved')}">${tHtml('unitProgress.archive')}</p>`;
  const { rows, fixed, review, next } = rowsFor(step.status, units ?? [], section.unitPlans?.[step.id]);
  if (!rows.length) return '';
  const replies = section.replies?.[step.id] ?? [];
  const lastReply = rows.findLast(row => row.unit?.reply !== undefined);
  const count = rows.filter(row => row.status === 'done').length;
  const agents = new Set(rows.map(row => row.unit?.agentNo).filter(Boolean));
  const shared = rows.length > 1 && agents.size === 1 && !rows.some(row => row.unit?.occurrence);
  const agentTag = no => 'Agent #' + String(no).padStart(3, '0');
  const heading = rows.length === 1 ? '' : `<div class="unit-heading"><strong>${review ? tHtml('unitProgress.check') : fixed ? tHtml('unitProgress.rounds') : tHtml('unitProgress.record')}</strong>${shared ? `<small>${esc(agentTag([...agents][0]))}</small>` : ''}
    <span>${fixed ? `${count} / ${rows.length}` : tHtml('unitProgress.done', { value: count })}</span></div>`;
  const contents = rows.map(row => {
    const { unit, status, id, title } = row;
    const reply = replies[unit?.reply];
    const agent = unit?.agentNo && !shared ? agentTag(unit.agentNo) : '';
    const occurrence = unit?.occurrence?.replace(/^depth0*(\d+)$/, t('unitProgress.layer'));
    const message = section.messages?.[id];
    const meta = [occurrence, agent, unit?.repairsUsed ? t('unitProgress.repairs', { repairsUsed: unit.repairsUsed }) : ''].filter(Boolean).join(' · ');
    const label = Object.hasOwn(verdicts, unit?.verdict) ? t(verdicts[unit.verdict]) : (status === 'skipped' ? t('workbench.skip') : statusLabel(status));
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
  const notice = next ? `<p class="step-activity">${tHtml('unitProgress.next', { title: next.title })}</p>` : '';
  return `<div class="nine-task-group unit-progress">${heading}${contents}${notice}</div>`;
}
