import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nineAxisStepCard } from '../nine-axis-flow.js';
import { sectionSteps, statusLabel } from '../progress.js';

const [angles, hair, pitch] = ['step03_angles', 'step07_hair', 'step09_head-pitch'].map(id => sectionSteps[6].find(step => step.id === id)!);

const context = (products = new Set<string>(), collapsed = new Set<string>()) => ({
  esc: (value: unknown) => String(value).replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  icon: (name: string) => `<i data-icon="${name}"></i>`,
  statusMark: (status: string) => `<i data-status="${status}"></i>`, statusLabel,
  content: (step: { id: string }) => products.has(step.id) ? `<button data-test-artifact></button>` : '', collapsed,
});

test('the nine-axis plan retains real step IDs in flat rows with no nested cards or repeated preview links', () => {
  for (const step of [angles, pitch]) {
    const before = JSON.stringify(step), html = nineAxisStepCard(step, context());
    assert.equal((html.match(/class="step-node /g) || []).length, 1);
    const children = step.children.flatMap(child => [child, ...child.children]);
    for (const child of children) assert.equal(html.split(`data-node="6:${child.id}"`).length - 1, 1, child.id);
    assert.equal((html.match(/class="step-content /g) || []).length, 1);
    assert.doesNotMatch(html, /href=|step-code|<details/);
    assert.doesNotMatch(html.replace(/<[^>]*>/g, ''), /step\d|deformers\.json/);
    assert.equal(JSON.stringify(step), before, 'presentation preserves the execution tree');
  }
});

test('Step03 shows its four rounds and outputs directly with one workflow entry', () => {
  const step = structuredClone(angles);
  step.status = 'running';
  step.rounds![0].status = 'done'; step.rounds![1].status = 'throttled';
  const html = nineAxisStepCard(step, context(new Set([step.id])));
  assert.equal((html.match(/data-test-artifact/g) || []).length, 1);
  assert.equal((html.match(/data-node=/g) || []).length, 1);
  assert.equal((html.match(/data-step=/g) || []).length, 1);
  assert.deepEqual([...html.matchAll(/data-angle-round="([^"]+)"/g)].map(match => match[1]), ['left', 'up', 'down', 'xy']);
  assert.match(html, /class="nine-task done" data-angle-round="left"/);
  assert.match(html, /class="nine-task throttled" data-angle-round="up"/);
  assert.doesNotMatch(html, /<details|step03_angles\/(model|video)/);
});

test('hair rounds use sequential display rows, one cumulative output and the parent recovery controls', () => {
  const step = structuredClone(hair);
  step.status = 'interrupted'; step.rounds![0].status = 'done'; step.roundNotice = '继续后制作侧发';
  const html = nineAxisStepCard(step, context(new Set([step.id])));
  assert.deepEqual([...html.matchAll(/data-hair-round="([^"]+)"/g)].map(match => match[1]), ['front', 'side', 'back', 'remaining']);
  assert.equal((html.match(/data-test-artifact/g) || []).length, 1);
  assert.equal((html.match(/data-node=/g) || []).length, 1);
  assert.equal((html.match(/data-step=/g) || []).length, 1);

  assert.match(html, /class="nine-task done" data-hair-round="front"/);
  assert.match(html, /class="nine-task pending" data-hair-round="side"/);
  assert.doesNotMatch(html, /<details|step07_hair\//);
  const closed = nineAxisStepCard(step, context(new Set([step.id]), new Set([`6:${step.id}`])));
  assert.doesNotMatch(closed, /data-hair-round/);
});
