import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { partKnowledge } from '../../shared/part/group-prompts.ts';
import { readRoleSession } from '../../shared/tests/isolated.ts';
import { managedTask } from '../../shared/tests/managed-task.ts';
import { clothingPreparationStep } from '../../shared/step-paths.js';
import { staticPromptPrefix } from '../../shared/tests/prompt-prefix.ts';
import { runClothingPartLayering } from '../run.ts';
import { fixture } from './layering-fixture.ts';
import { fixtureEnvironment, layerInputs, mockAgents, workingTurn } from '../../part-layering/tests/layering-fixture.ts';
import { seedPreparedReferences } from '../../part-layering/tests/preparation-fixture.ts';

test('服装正常入口运行首次分组、两层角色回合、合并及深度发布', async t => {
  const f = await fixture(t), task = dirname(f.directory);
  const runName = basename(task), dir = dirname(task);
  await seedPreparedReferences(runName, dir);
  const manager = await managedTask(task);
  await manager.seed('clothing-part-layering', ['clothing.png'], clothingPreparationStep);
  const events: AgentTask[] = [];
  const agents = mockAgents(workingTurn(f.directory, { events, roots: [{ id: 'coat' }],
    children: { coat: [{ id: 'coat/sleeve', kind: 'group' }, { id: 'coat/collar', kind: 'part' }] } }));
  const { layering } = await manager.run(() => runClothingPartLayering({ reference: { runName, dir }, groups: null },
    { agents }, { environment: fixtureEnvironment(f.directory) }));
  assert.equal(layering?.status, 'completed');
  assert.deepEqual(events.map(task => task.step), ['clothing_initial_groups', 'clothing_outline', 'clothing_children',
    'clothing_outline', 'clothing_children', 'clothing_occlusion']);
  assert.equal(layerInputs(events[1]).reference, f.references.baseSubject);
  for (const [stage, first, next] of [['outline', events[1], events[3]], ['children', events[2], events[4]]] as const) {
    const knowledge = partKnowledge(f.profile, stage);
    const [initial, then] = knowledge.rounds('main');
    const prefix = async (round: typeof initial) => staticPromptPrefix(await readFile(knowledge.files('main', undefined, round)[0], 'utf8'));
    assert.equal(first.resumeContext, undefined);
    assert.ok(first.prompt.startsWith(await prefix(initial)));
    assert.equal(next.resumeContext, undefined);
    assert.ok(next.prompt.startsWith(await prefix(initial)));
    assert.notEqual(first.assignment?.sessionId, next.assignment?.sessionId);
    assert.equal(layerInputs(next).depth, 1);
  }
  assert.equal(new Set([
    (await readRoleSession(f.directory, 'initial'))?.threadId,
    (await readRoleSession(f.directory, 'draw'))?.threadId,
    (await readRoleSession(f.directory, 'draw', 'depth02'))?.threadId,
    (await readRoleSession(f.directory, 'groups'))?.threadId,
    (await readRoleSession(f.directory, 'occlusion'))?.threadId,
  ]).size, 5);
  assert.match(await readFile(layering!.output!, 'utf8'), /data-preview-color/);
  assert.match(await readFile(join(task, 'clothing-occlusion.svg'), 'utf8'), /data-depth-preview/);
});
