import type { Harness } from './models.ts';
import type { ConfigurationSources } from '../configuration-sources.ts';
import { parseModelPatterns, modelPatternMatches } from './model-patterns.ts';

export type HarnessProvider = {
  connection: 'unified' | 'legacy' | 'inherited' | 'vertex-adc';
  issue?: string;
  apiKey?: string;
  baseUrl?: string;
  models?: string[];
  protocol?: 'responses' | 'anthropic' | 'genai' | 'openai' | 'vertex';
  sources: Partial<Record<'apiKey' | 'baseUrl' | 'models' | 'protocol', string>>;
};
export type HarnessProviders = Record<Harness, HarnessProvider>;

const agvProtocols = ['genai', 'openai'] as const;
const aliases = {
  codex: { api_key: ['provider_api_key'], base_url: ['provider_base_url'], models: [], protocol: [] },
  claude: { api_key: ['ANTHROPIC_API_KEY'], base_url: ['ANTHROPIC_BASE_URL'], models: [], protocol: [] },
  agv: { api_key: ['AGY_LLM_GATEWAY_API_KEY'], base_url: ['AGY_LLM_GATEWAY_URL'],
    models: ['AGY_LLM_GATEWAY_MODELS'], protocol: ['AGY_LLM_GATEWAY_WIRE_PROTOCOL'] },
} as const;

export function validateApiUrl(value: string, name: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${name} 必须为完整的 HTTP(S) API 地址。`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw new Error(`${name} 必须为不含凭据、查询参数或片段的 HTTP(S) API 地址。`);
  }
}

export function parseProviderModels(value: string, name: string): string[] {
  return parseModelPatterns(value,name);
}

export function resolveHarnessProviders({ select, defaults }: ConfigurationSources,
  effective: Record<string, string>, legacyCodex: boolean): HarnessProviders {
  const providers = {} as HarnessProviders;
  for (const harness of ['codex', 'claude', 'agv'] as const) {
    const prefix = `${harness}_`;
    const protocol = harness === 'agv' ? select(['agv_protocol', ...aliases.agv.protocol]) : undefined;
    const useAdc = protocol?.key === 'agv_protocol' && protocol.value === 'vertex';
    const keyName = `${prefix}api_key`, urlName = `${prefix}base_url`;
    // A template URL on its own must not turn a subscription into a custom connection.
    const explicitUrl = select([urlName]);
    const unifiedConnection = !useAdc && (!!select([keyName]) ||
      (!!explicitUrl && explicitUrl.value !== defaults[urlName]?.trim()));
    const old = harness === 'codex' && !legacyCodex && !unifiedConnection ? undefined : aliases[harness];
    const key = useAdc ? undefined : select([keyName, ...(old?.api_key ?? [])]);
    const url = key || unifiedConnection ? select([urlName, ...(old?.base_url ?? [])]) : undefined;
    const models = select([`${prefix}models`, ...aliases[harness].models]);
    const modelRules=[...new Set([...parseProviderModels(defaults[`${prefix}models`]||'',`${prefix}models`),...parseProviderModels(models?.value||'',models?.key||`${prefix}models`)])];
    if (url) validateApiUrl(url.value, url.key);
    if (protocol && !useAdc && !(agvProtocols as readonly string[]).includes(protocol.value)) {
      const choices = protocol.key === 'agv_protocol' ? [...agvProtocols, 'vertex'] : agvProtocols;
      throw new Error(`${protocol.key} 仅支持 ${choices.join(' / ')}。`);
    }
    // Keep incomplete connections distinct from inherited login. Reject them
    // when a selected step uses the harness, before any CLI request.
    const legacy = harness === 'codex' && legacyCodex && !unifiedConnection;
    let issue: string | undefined;
    if (legacy && (!key || !url)) issue = '启用自定义 provider 需要填写 provider_base_url 和 provider_api_key。';
    if (unifiedConnection) {
      const missing = [!key && keyName, !url && urlName, harness === 'agv' && !protocol && 'agv_protocol'].filter(Boolean);
      if (missing.length) issue = `${harness} 自定义网关缺少 ${missing.join('、')}。请补齐连接配置或清空连接字段以复用已有登录。`;
    }
    const baseUrl = url?.value;
    const selectedProtocol = harness === 'agv' ? protocol?.value
      : harness === 'codex' ? 'responses' : unifiedConnection ? 'anthropic' : undefined;
    const provider: HarnessProvider = {
      connection: useAdc ? 'vertex-adc' : unifiedConnection ? 'unified' : harness === 'codex' && legacyCodex ? 'legacy' : 'inherited',
      ...(issue ? { issue } : {}),
      ...(key ? { apiKey: key.value } : {}), ...(baseUrl ? { baseUrl } : {}),
      ...(modelRules.length ? { models:modelRules } : {}),
      ...(selectedProtocol ? { protocol: selectedProtocol as HarnessProvider['protocol'] } : {}),
      sources: { ...(key ? { apiKey: key.key } : {}), ...(url ? { baseUrl: url.key } : {}),
        ...(models ? { models: models.key } : {}), ...(protocol ? { protocol: protocol.key } : {}) },
    };
    providers[harness] = provider;
    if (harness === 'codex') {
      if (key) effective.codex_api_key = key.value;
    } else {
      const nativeKey = harness === 'claude' ? 'ANTHROPIC_API_KEY' : 'AGY_LLM_GATEWAY_API_KEY';
      const nativeUrl = harness === 'claude' ? 'ANTHROPIC_BASE_URL' : 'AGY_LLM_GATEWAY_URL';
      if (key) effective[nativeKey] = key.value;
      if (baseUrl) effective[nativeUrl] = baseUrl;
      if (harness === 'claude' && unifiedConnection && key) delete effective.ANTHROPIC_AUTH_TOKEN;
      if (harness === 'agv' && !useAdc) {
        // An explicit gateway wins. Otherwise preserve the native CLI's existing authentication settings.
        if (key || effective[nativeUrl]?.trim()) delete effective.AGY_ADC_AUTH;
        if (provider.models) effective.AGY_LLM_GATEWAY_MODELS = provider.models.filter(model=>!model.includes('*')).join(',');
        if (provider.protocol) effective.AGY_LLM_GATEWAY_WIRE_PROTOCOL = provider.protocol;
      }
    }
  }
  return providers;
}

export function validateProviderModel(providers: HarnessProviders | undefined,
  model: { model: string; harness: Harness }, step?: string): void {
  const provider = providers?.[model.harness];
  if (provider?.issue) throw new Error(provider.issue);
  const allowed = provider?.models;
  if (allowed && !allowed.some(pattern=>modelPatternMatches(model.model,pattern))) {
    throw new Error(`${step ? `${step}：` : ''}模型 ${model.model} 不在 ${model.harness}_models 的可用列表中；请调整该步骤模型或模型列表。`);
  }
}

export function claudeProviderSettings(provider?: HarnessProvider, selected?:string) {
  return provider?.models ? { modelPicker: {
    options: [...new Set([...provider.models.filter(model=>!model.includes('*')), ...selected?[selected]:[]])].map(model => ({ model, label: model })), replaceBuiltInOptions: false,
  } } : {};
}
