// Only credentials or routes passed to the language CLI affect native image tools.
// The separate openai_image_* and google_image_* connections may coexist with a login.
export type NativeAuthKind = 'account' | 'api' | 'adc' | 'gateway' | 'unknown';

export function nativeRouteOverride(harness: 'codex' | 'agv', env: NodeJS.ProcessEnv) {
  if (harness === 'agv' && /^(true|1)$/i.test(env.AGY_ADC_AUTH?.trim() ?? '')) {
    return { kind: 'adc' as const, sourceKey: 'AGY_ADC_AUTH' };
  }
  const keys = harness === 'codex' ? ['OPENAI_API_KEY', 'CODEX_API_KEY', 'LAYERING_IMAGE_API_KEY']
    : ['AGY_LLM_GATEWAY_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];
  const urls = harness === 'codex' ? ['OPENAI_BASE_URL', 'CHATGPT_BASE_URL', 'LAYERING_IMAGE_BASE_URL']
    : ['AGY_LLM_GATEWAY_URL', 'GOOGLE_GEMINI_BASE_URL'];
  const key = keys.find(name => env[name]?.trim());
  if (key) return { kind: 'api' as const, sourceKey: key };
  const url = urls.find(name => env[name]?.trim());
  if (url) return { kind: 'gateway' as const, sourceKey: url };
}
