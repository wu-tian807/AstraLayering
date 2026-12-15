import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowGraph } from '../../shared/paths.ts';
import { sections } from '../sections.ts';

test('表情差分作为可选终点接入统一 section 入口，但不进入默认调度', () => {
  assert.equal(typeof sections['expressions'].run, 'function');
  const node = workflowGraph.find(item => item.id === 'expressions');
  assert.equal(node?.orchestrated, false);
  assert.deepEqual(node?.dependsOn, [{ id: 'facial-rig' }]);
});
