import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { AgentSlotPool, ipcAgentSlots } from '../agent-slots.ts';
import { AgentRuntime, shareAgentSlots } from '../../shared/agents/runtime.ts';
import { fixture, layerInputs, runFixture, seedGeometry, seedInitialGroups, workingTurn } from '../../part-layering/tests/layering-fixture.ts';
import { saveSvgChildren } from '../../shared/part/svg-layer-agents.ts';

// A connected pair standing in for the scheduler's child and the worker's process.
function channel() {
  const child = new EventEmitter() as EventEmitter & { connected: boolean; send(message: unknown): boolean };
  const port = new EventEmitter() as EventEmitter & { send(message: unknown): boolean };
  child.connected = true;
  child.send = message => { queueMicrotask(() => port.emit('message', message)); return true; };
  port.send = message => { queueMicrotask(() => child.emit('message', message)); return true; };
  return { child: child as unknown as ChildProcess, slots: ipcAgentSlots(port as unknown as NodeJS.Process), close: () => child.emit('close') };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('concurrent root draws share the task limit with another section and join before splitting', { timeout: 15_000 }, async t => {
  const f = await fixture(t), roots = ['face', 'hair', 'arms', 'legs'];
  await seedInitialGroups(f.directory, roots.map(id => ({ id })));
  for (const id of roots) {
    await seedGeometry(f.directory, id);
    await saveSvgChildren(f.directory, id, [{ id: id + '/item', kind: 'group' }], 'split');
  }
  const pool = new AgentSlotPool(3), person = channel(), clothing = channel();
  pool.attach(person.child); pool.attach(clothing.child);
  const releaseClothing = await clothing.slots();
  shareAgentSlots(person.slots);
  t.after(() => { shareAgentSlots(undefined); releaseClothing(); person.close(); clothing.close(); });
  const runtime = new AgentRuntime(3), turn = workingTurn(f.directory);
  const together = Promise.withResolvers<void>();
  let active = 0, peak = 0, finished = 0, splits = 0;
  await runFixture(f, (task, signal) => runtime.run(async () => {
    if (task.step === 'part_children') {
      assert.equal(finished, roots.length);
      assert.equal(active, 0);
      assert.equal(layerInputs(task).groups.length, roots.length);
      splits++;
      return turn(task, signal);
    }
    assert.equal(task.step, 'part_outline');
    peak = Math.max(peak, ++active);
    if (active === 2) together.resolve();
    await together.promise;
    assert.ok(active <= 2);
    const result = await turn(task, signal);
    active--; finished++;
    return result;
  }, { signal }), { range: { from: 9, to: 12 }, maxRecursiveCounts: 0, agentConcurrency: 3 });
  assert.deepEqual({ peak, finished, splits, occupied: pool.active }, { peak: 2, finished: 4, splits: 1, occupied: 1 });
});

test('agent slot pool: workers share the limit, cancelled and closed holders free their slots', async () => {
  const pool = new AgentSlotPool(1), a = channel(), b = channel();
  pool.attach(a.child); pool.attach(b.child);
  const release = await a.slots();
  let granted = false;
  const waiting = b.slots().then(done => { granted = true; return done; });
  await settle();
  assert.equal(granted, false);
  release(); release(); // A second release is a no-op.
  const second = await waiting;
  assert.equal(pool.active, 1);
  second();
  await settle();
  assert.equal(pool.active, 0);

  // A cancelled request never holds a slot.
  const held = await a.slots(), abort = new AbortController();
  const cancelled = b.slots(abort.signal);
  abort.abort(new Error('stop'));
  await assert.rejects(cancelled, Error);
  held();
  await settle();
  assert.equal(pool.active, 0);

  // A worker that exits gives back what it held.
  await a.slots();
  a.close();
  const after = await b.slots();
  assert.equal(pool.active, 1);
  after();
  assert.throws(() => new AgentSlotPool(0), Error);
});
