import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import type { CodexOptions } from '@openai/codex-sdk';
import { selectedProviderConfig } from './session-data.ts';
import { flattenConfig } from './catalog.ts';
import { modelGateway } from '../../patches/shared/gateway.ts';
import { VisualContext, type VisualContextEvent } from '../../patches/shared/visual-context.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import { agentCallError } from '../harness/diagnostics.ts';

export async function codexGatewayPlan(settings: WorkflowEnvironment, options: CodexOptions, profile: NodeJS.ProcessEnv) {
  const budget = settings.imageBudgets?.codex ?? {};
  const repair = settings.env.codex_repair_sse === 'true';
  if (!repair && !budget.images && !budget.bytes) return;
  const config = flattenConfig(options.config ?? {});
  const inherited = config.model_provider ? {} : flattenConfig(parse(
    await selectedProviderConfig(profile.CODEX_HOME || join(homedir(), '.codex'))));
  const selected = { ...inherited, ...config };
  const id = selected.model_provider;
  // A custom route's compatibility preference can remain saved after switching back to a subscription.
  const prefix = `model_providers.${id}.`;
  if ((!id || id === 'openai' || selected[prefix + 'requires_openai_auth'] === true) && !budget.images && !budget.bytes) return;
  const upstream = selected[prefix + 'base_url'];
  const protocol = selected[prefix + 'wire_api'];
  if (typeof id !== 'string' || id === 'openai' || !/^[\w-]+$/.test(id) || typeof upstream !== 'string'
      || !/^https?:\/\//i.test(upstream) || selected[prefix + 'requires_openai_auth'] === true
      || (protocol && protocol !== 'responses')) {
    throw agentCallError('Codex SSE 兼容和图片预算仅适用于自定义 HTTP Responses 接口。订阅直连请清空 Codex 图片及字节预算。', 'Codex 接口不匹配', 'localError');
  }
  return { prefix, upstream, budget, repair };
}

export async function connectCodexGateway(plan: NonNullable<Awaited<ReturnType<typeof codexGatewayPlan>>>,
  directory: string, env: NodeJS.ProcessEnv, signal: AbortSignal, observe: (event: VisualContextEvent) => Promise<void>) {
  const visual = new VisualContext({ directory: join(directory, 'visual-context'), protocol: 'responses', budget: plan.budget, observe });
  const secrets = [env.codex_api_key, env.provider_api_key, env.OPENAI_API_KEY].filter((v): v is string => !!v);
  const route = await modelGateway(plan.upstream, visual, signal,
    text => secrets.reduce((msg, secret) => msg.replaceAll(secret, '[redacted]'), text), plan.repair);
  return { route, config: { [plan.prefix + 'base_url']: route.url, [plan.prefix + 'supports_websockets']: false } };
}
