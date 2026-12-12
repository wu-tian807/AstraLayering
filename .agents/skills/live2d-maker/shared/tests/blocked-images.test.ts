import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentCallError, blockedAgentError, retryableAgentError } from '../agents/runtime.ts';
test('内容策略拦截不按临时错误重试；包在断流里也能识别', () => {
  const error = new AgentCallError('stream disconnected before completion: Image processing blocked due to content policy violation.', 'other');
  assert.ok(blockedAgentError(error));
  assert.equal(retryableAgentError(error), false);
  assert.ok(blockedAgentError(new Error('wrapped', { cause: new AgentCallError('content_policy_violation') })));
  assert.equal(blockedAgentError(new AgentCallError('stream disconnected before completion')), false);
});
