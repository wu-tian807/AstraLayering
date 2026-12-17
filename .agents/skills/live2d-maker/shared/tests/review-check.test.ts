import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { CheckFailure } from '../harness/checked-turn.ts';
import { runAgent, type AgentRequest } from '../raster/agent.ts';

import { rasterAppServer } from './raster-app-server.ts';

test('a failed report check is repaired in the reviewer thread that wrote it', async (t: TestContext) => {
  const server = await rasterAppServer(t, JSON.stringify({ status: 'completed', summary: '完成' }));
  const request: AgentRequest = { prompt: '写检查报告', directory: server.directory, model: 'gpt-6.1-sol', effort: 'xhigh',
    onEvent: async () => {}, environment: server.environment };
  let verifies = 0;
  const result = await runAgent({ ...request, verify: async () => {
    if (++verifies === 1) throw new CheckFailure('invalid-output', '报告缺少有效结论', { detail: '报告缺少有效结论' });
  } });
  assert.equal(result.status, 'completed');
  assert.equal(verifies, 2);
  const protocol = await server.protocol();
  assert.equal(protocol.filter(message => message.method === 'thread/start').length, 1);
  const prompts = protocol.filter(message => message.method === 'turn/start').map(message => message.params.input[0].text);
  assert.equal(prompts.length, 2);
});
