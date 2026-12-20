import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nineAxisStepCard } from '../nine-axis-flow.js';
import { angleRounds, angleRoundLabel } from '../../.agents/skills/live2d-maker/nine-axis/angle-progress.ts';
import { hairRounds, hairRoundLabel } from '../../.agents/skills/live2d-maker/nine-axis/hair-progress.ts';
import { sectionSteps, statusLabel } from '../progress.js';

const [angles, hair] = ['step02_angles', 'step03_hair'].map(id => sectionSteps[6].find(step => step.id === id)!);

const context = (products = new Set<string>(), collapsed = new Set<string>()) => ({
  esc: (value: unknown) => String(value).replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  icon: (name: string) => `<i data-icon="${name}"></i>`,
  statusMark: (status: string) => `<i data-status="${status}"></i>`, statusLabel,
  content: (step: { id: string }) => products.has(step.id) ? `<button data-test-artifact></button>` : '', collapsed,
});

test('the nine-axis plan retains real step IDs in flat rows with no nested cards or repeated preview links', () => {
  for (const step of [angles, hair]) {
    const before = JSON.stringify(step), html = nineAxisStepCard(step, context());
    assert.equal((html.match(/class="step-node /g) || []).length, 1);
    assert.equal((html.match(/data-node=/g) || []).length, 1);
    assert.equal((html.match(/class="step-content /g) || []).length, 1);
    assert.doesNotMatch(html, /href=|step-code|<details/);
    assert.doesNotMatch(html.replace(/<[^>]*>/g, ''), /step\d|deformers\.json/);
    assert.equal(JSON.stringify(step), before, 'presentation preserves the execution tree');
  }
});

test('Head angle model shows its four rounds and outputs directly with one workflow entry', () => {
  const step = structuredClone(angles);
  step.status = 'throttled';
  const section = {
    unitPlans: { [step.id]: { kind: 'fixed' as const, rounds: angleRounds.map(id => ({ id, title: angleRoundLabel(id) })) } },
    units: { [step.id]: [{ id: 'left', state: 'completed' as const, executionId: 'a' }, { id: 'up', state: 'running' as const, executionId: 'a' }] },
  };
  const html = nineAxisStepCard(step, { ...context(new Set([step.id])), section });
  assert.equal((html.match(/data-test-artifact/g) || []).length, 1);
  assert.equal((html.match(/data-node=/g) || []).length, 1);
  assert.equal((html.match(/data-step=/g) || []).length, 1);
  assert.deepEqual([...html.matchAll(/data-unit="([^"]+)"/g)].map(match => match[1]), ['left', 'up', 'down', 'xy']);
  assert.match(html, /class="nine-task done" data-unit="left"/);
  assert.match(html, /class="nine-task throttled" data-unit="up"/);
  assert.doesNotMatch(html, /<details|step02_angles\/(model|video)/);
});

test('hair rounds use sequential display rows, one cumulative output and the parent recovery controls', () => {
  const step = structuredClone(hair);
  step.status = 'interrupted';
  const section = {
    unitPlans: { [step.id]: { kind: 'fixed' as const, rounds: hairRounds.map(id => ({ id, title: hairRoundLabel(id) })) } },
    units: { [step.id]: [{ id: 'front', state: 'completed' as const, executionId: 'a' }] },
  };
  const html = nineAxisStepCard(step, { ...context(new Set([step.id])), section });
  assert.deepEqual([...html.matchAll(/data-unit="([^"]+)"/g)].map(match => match[1]), ['front', 'side', 'back', 'remaining', 'up', 'down', 'xy']);
  assert.equal((html.match(/data-test-artifact/g) || []).length, 1);
  assert.equal((html.match(/data-node=/g) || []).length, 1);
  assert.equal((html.match(/data-step=/g) || []).length, 1);

  assert.match(html, /class="nine-task done" data-unit="front"/);
  assert.match(html, /class="nine-task pending" data-unit="side"/);
  assert.doesNotMatch(html, /<details|step03_hair\//);
  assert.match(html, /继续后制作侧发/);
  const closed = nineAxisStepCard(step, { ...context(new Set([step.id]), new Set([`6:${step.id}`])), section });
  assert.doesNotMatch(closed, /data-unit/);
});
