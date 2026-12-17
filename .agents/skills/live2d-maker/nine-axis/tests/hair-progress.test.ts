import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeExecution, type Execution } from '../../workflow/executions.ts';
import { completedRounds } from '../../shared/agents/model-turn.ts';
import { hairRounds } from '../hair-progress.ts';

test('仅按本次执行已完成的连续头发轮次续跑，拒绝跳轮', () => {
  const execution: Execution = { executionId: 'hair', dir: 'nine-axis/step04_hair', step: 'nine-axis/step04_hair',
    state: 'interrupted', units: [], baseCommit: 'b'.repeat(40) };
  activeExecution.run({ root: 'task', execution }, () => {
    for (const id of hairRounds) {
      const prefix = hairRounds.slice(0, hairRounds.indexOf(id));
      execution.units.push({ id, state: 'interrupted' });
      assert.deepEqual(completedRounds(hairRounds), prefix);
      execution.units.at(-1)!.state = 'completed';
      assert.deepEqual(completedRounds(hairRounds), [...prefix, id]);
    }
    execution.units[1].state = 'failed';
    assert.throws(() => completedRounds(hairRounds), /轮次/);
  });
});
