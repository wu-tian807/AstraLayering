import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { CodexOptions, ThreadOptions } from '@openai/codex-sdk';
import { workflowsDirectory } from '../paths.ts';
import { readDefaultConfiguration } from '../default-configuration.ts';
import { kritaLimit, kritaLimitKey } from '../krita/section-krita.ts';
import { withNodePath } from '../process-environment.ts';
import { imageBudget, type ImageBudget } from '../../patches/shared/visual-context.ts';
import { configurationSources, type ConfigurationSources } from '../configuration-sources.ts';
import { resolveModelDefaults, modelSlotKey, defaultImageModelKey, imageModelKey, resolveImageDefaults, stepModelSlots, imageSteps, imageProvider, imageModelRules, type ImageModelRules, parseAgentModel, type ModelSlot, type AgentModel, type AgentStep, type Harness, type ImageModel, type ImageApi, type ApiKeyImageApi } from '../agents/models.ts';
import { resolveHarnessProviders, validateApiUrl, type HarnessProviders } from '../agents/providers.ts';
import { defaultAdcCredentialsFile, googleAdc, type GoogleAdc } from '../agents/google-adc.ts';
import { configuredVideoApi, type VideoApi } from '../video.ts';
import { ensureOfficialCodex } from '../codex/runtime.ts';
export type { VideoApi } from '../video.ts';
export { validateApiUrl } from '../agents/providers.ts';

export type ModelTier = 'medium' | 'high';
export type ModelSelection = { model: string; effort: NonNullable<ThreadOptions['modelReasoningEffort']> };
function tierDefaults(roles: ReturnType<typeof resolveModelDefaults>): Record<ModelTier, ModelSelection> {
  const selection = (value: string): ModelSelection => {
    const index=value.lastIndexOf('-');
    return {model:value.slice(0,index),effort:value.slice(index+1) as ModelSelection['effort']};
  };
  return { medium: selection(roles.part_draw), high: selection(roles.raster_step01) };
}

// Legacy tier overrides retain their historical roles when the default model changes.
const legacyHighModelSlots: readonly ModelSlot[] = ['raster_step01', 'raster_step02', 'raster_step01_review'];

export function configuredModel(sources: ConfigurationSources, slot: ModelSlot) {
  return sources.select([modelSlotKey(slot)]) ?? sources.select([legacyHighModelSlots.includes(slot) ? 'high_model' : 'medium_model']);
}

export function openAIImageConnection(sources: ConfigurationSources) {
  return {
    baseUrl: sources.select(['openai_image_base_url', 'image_base_url']),
    apiKey: sources.select(['openai_image_api_key', 'image_api_key']),
  };
}

export function configuredDefaultImage(sources: ConfigurationSources, legacy: string) {
  const global = sources.select([defaultImageModelKey]);
  const connection = openAIImageConnection(sources);
  if (global || (connection.baseUrl?.key !== 'image_base_url' && connection.apiKey?.key !== 'image_api_key')) return global;
  return sources.select(['image_model']) ?? { key: 'image_model', value: legacy };
}

export type WorkflowEnvironment = {
  env: Record<string, string>;
  models: Record<ModelTier, ModelSelection>;
  stepModels: Record<AgentStep, AgentModel>;
  stepImages: Partial<Record<AgentStep, ImageModel>>;
  imageApis: { openai?: ApiKeyImageApi; google?: ImageApi };
  imageApiIssues?: Partial<Record<'openai' | 'google', string>>;
  vertexImageApi?: ImageApi;
  imageRules?: ImageModelRules;
  // Existing MP4s can be reused without a video service.
  videoApi?: VideoApi;
  cliPaths: Partial<Record<Harness, string>>;
  codex: CodexOptions;
  imageCompactThreshold?: number;
  imageBudgets?: Record<Harness, ImageBudget>;
  providers?: HarnessProviders;
  agvAdc?: GoogleAdc;
};


export function parseModel(value: string | undefined, fallback: ModelSelection, name: string): ModelSelection {
  if (!value?.trim()) return { ...fallback };
  const match = value.trim().match(/^(.+)-(none|minimal|low|medium|high|xhigh)$/);
  if (!match || /\s/.test(match[1])) throw new Error(`${name} 必须为 <模型 ID>-<思考力度>，例如 gpt-6.2-sol-medium。`);
  return { model: match[1], effort: match[2] as ModelSelection['effort'] };
}

// Never change process.env or ~/.codex. The captured environment belongs to this invocation.
// Relative paths are based on live2d-maker. The local .env is optional.
export function loadWorkflowEnvironment(env: NodeJS.ProcessEnv = process.env, directory = workflowsDirectory): WorkflowEnvironment {
  let source = '';
  try { source = readFileSync(join(directory, '.env'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取 live2d-maker/.env', { cause: error }); }
  return parseWorkflowEnvironment(source, env, directory);
}

// The workbench validates drafts with exactly the same resolver as new workers.
export function parseWorkflowEnvironment(source: string, shell: NodeJS.ProcessEnv = process.env,
  directory = workflowsDirectory): WorkflowEnvironment {
  const defaults = readDefaultConfiguration(directory);
  const roleDefaults = resolveModelDefaults(defaults), imageDefaults = resolveImageDefaults(defaults);
  const tiers = tierDefaults(roleDefaults);
  const runtimeDefaults=Object.fromEntries(Object.entries(defaults).filter(([key])=>!key.endsWith('_agent_model')&&!key.endsWith('_image_model')&&key!=='image_model'));
  const sources = configurationSources(parseEnv(source), shell, runtimeDefaults);
  const effective = Object.fromEntries(Object.entries(sources.effective).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete effective.codex_path;
  delete effective.layering_codex_path;
  delete effective.agv_patch;
  delete effective.agv_unlimited_response_header_timeout;
  const get = (name: string) => effective[name]?.trim();
  const flag = get('custom_provider');
  if (flag && !['true', 'false', '1', '0'].includes(flag)) throw new Error('custom_provider 只能为 true 或 false。');
  const redirects = get('agv_slow_response_redirect');
  if (redirects && !['true', 'false'].includes(redirects)) throw new Error('agv_slow_response_redirect 只能为 true 或 false。');
  if (redirects) effective.agv_slow_response_redirect = redirects;
  // Normalized here so a bad value fails before any section starts.
  effective[kritaLimitKey] = String(kritaLimit(effective, defaults));
  const config: NonNullable<CodexOptions['config']> = {};
  const providers = resolveHarnessProviders(sources, effective, flag === 'true' || flag === '1');
  let agvAdc: GoogleAdc | undefined;
  if (providers.agv.connection === 'vertex-adc') {
    try { agvAdc = googleAdc(effective, directory); }
    catch (error) { providers.agv.issue = (error as Error).message; }
  }
  const unifiedCodex = providers.codex.connection === 'unified';
  if (!providers.codex.issue && (unifiedCodex || flag === 'true' || flag === '1')) {
    config.model_provider = 'custom';
    config.model_providers = { custom: {
      name: 'Custom provider', base_url: providers.codex.baseUrl!, env_key: unifiedCodex ? 'codex_api_key' : 'provider_api_key',
      wire_api: 'responses', requires_openai_auth: false,
    } };
  }
  const path = (value: string) => isAbsolute(value) ? value : resolve(directory, value);
  const home = sources.select(['codex_home', 'CODEX_HOME']);
  if (home?.key === 'codex_home') effective.CODEX_HOME = path(home.value);
  const repairSse = get('codex_repair_sse');
  if (repairSse && !['true', 'false'].includes(repairSse)) throw new Error('codex_repair_sse 只能为 true 或 false。');
  if (repairSse) effective.codex_repair_sse = repairSse;
  // Never pass legacy Rust extension settings to the official CLI.
  for (const key of ['LAYERING_IMAGE_BASE_URL', 'LAYERING_IMAGE_API_KEY', 'LAYERING_IMAGE_MODEL', 'LAYERING_IMAGE_OUTPUT_DIR',
    'LAYERING_IMAGE_COMPACT_THRESHOLD', 'LAYERING_REQUEST_COMPACT_BYTES']) delete effective[key];
  const imageBudgets = Object.fromEntries((['codex', 'claude', 'agv'] as const).map(harness => [harness, imageBudget(effective, harness)])) as Record<Harness, ImageBudget>;
  const threshold = imageBudgets.codex.images;
  const slotModels = {} as Record<ModelSlot, AgentModel>;
  for (const [slot, fallback] of Object.entries(roleDefaults) as [ModelSlot, string][]) {
    const key = modelSlotKey(slot);
    slotModels[slot] = parseAgentModel(configuredModel(sources, slot)?.value ?? fallback, key, providers);
  }
  const stepModels = Object.fromEntries(Object.entries(stepModelSlots)
    .map(([step, slot]) => [step, { ...slotModels[slot] }])) as WorkflowEnvironment['stepModels'];
  const imageRules=imageModelRules(defaults,sources.effective);
  const imageApis: WorkflowEnvironment['imageApis'] = {};
  const imageApiIssues: NonNullable<WorkflowEnvironment['imageApiIssues']> = {};
  const openai = openAIImageConnection(sources);
  if ((openai.baseUrl?.key === 'image_base_url' || openai.apiKey?.key === 'image_api_key') &&
      (!get('image_base_url') || !get('image_api_key'))) {
    imageApiIssues.openai = '自定义生图需要同时填写 image_base_url 和 image_api_key。';
  }
  for (const provider of ['openai', 'google'] as const) {
    const baseUrl = provider === 'openai' ? openai.baseUrl?.value : get('google_image_base_url');
    const apiKey = provider === 'openai' ? openai.apiKey?.value : get('google_image_api_key');
    const protocol = provider === 'google' ? get('google_image_protocol') : 'openai';
    if (!protocol) {
      imageApiIssues[provider] = '请填写 google_image_protocol。';
      continue;
    }
    if (provider === 'google' && protocol === 'vertex') {
      try { imageApis.google = { provider, protocol: 'vertex', adc: agvAdc ?? googleAdc(effective, directory) }; }
      catch (error) { imageApiIssues.google = (error as Error).message; }
      continue;
    }
    if (protocol !== 'openai' && protocol !== 'gemini') throw new Error('google_image_protocol 无效。');
    if (baseUrl) validateApiUrl(baseUrl, `${provider}_image_base_url`);
    // validateImageSelection requires credentials only for the selected image service.
    if (baseUrl && apiKey && !imageApiIssues[provider]) imageApis[provider] = { baseUrl, apiKey, provider, protocol };
  }
  const videoApi = configuredVideoApi(effective);
  const stepImages: WorkflowEnvironment['stepImages'] = {};
  const defaultImage = configuredDefaultImage(sources, imageDefaults.legacy)?.value;
  for (const step of imageSteps()) {
    const key = imageModelKey(step);
    const configured = sources.select([key])?.value;
    const value = configured || defaultImage || imageDefaults.steps[step];
    if (!value) continue;
    imageProvider(value,imageRules);
    stepImages[step] = value as ImageModel;
  }
  const usesVertexImage = !imageApis.google && !get('google_image_base_url') && !get('google_image_api_key') &&
    [stepImages.part_outline, stepImages.clothing_outline, stepImages.nine_axis_head].includes('gemini-nano-banana-3');
  let vertexImageApi: ImageApi | undefined;
  if (usesVertexImage && !imageApiIssues.google) {
    try {
      if (agvAdc || effective.GOOGLE_CLOUD_PROJECT || defaultAdcCredentialsFile(effective, directory)) {
        vertexImageApi = { provider: 'google', protocol: 'vertex', adc: agvAdc ?? googleAdc(effective, directory) };
      }
    } catch (error) { imageApiIssues.google = (error as Error).message; }
  }
  const cliPaths: WorkflowEnvironment['cliPaths'] = {};
  for (const harness of ['claude', 'agv'] as const) {
    const value = get(`${harness}_path`);
    if (value) cliPaths[harness] = path(value);
  }
  return {
    env: effective,
    imageApiIssues,
    stepModels, stepImages, imageApis, vertexImageApi, imageRules, cliPaths, imageBudgets, providers, ...(agvAdc ? { agvAdc } : {}), ...(videoApi ? { videoApi } : {}),
    models: {
      medium: parseModel(get('medium_model'), tiers.medium, 'medium_model'),
      high: parseModel(get('high_model'), tiers.high, 'high_model'),
    },
    codex: { config },
    ...(threshold === undefined ? {} : { imageCompactThreshold: threshold }),
  };
}

export function mergeEnvironment(...layers: Array<Record<string, string | undefined> | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      if (/^path$/i.test(key)) {
        for (const existing of Object.keys(result)) {
          if (/^path$/i.test(existing) && existing !== key) delete result[existing];
        }
      }
      result[key] = value;
    }
  }
  return result;
}

export async function prepareCodexRuntime(settings: WorkflowEnvironment, options = settings.codex,
  progress?: (message: string) => void, prepare = ensureOfficialCodex): Promise<void> {
  const executable = options.codexPathOverride ?? settings.codex.codexPathOverride ?? await prepare(progress);
  options.codexPathOverride = executable;
  settings.codex.codexPathOverride = executable;
}

export function workflowCodexOptions(settings: WorkflowEnvironment, overrides: CodexOptions = {}): CodexOptions {
  return { ...settings.codex, ...overrides,
    env: withNodePath(mergeEnvironment(settings.env, settings.codex.env, overrides.env)),
    config: { ...settings.codex.config, ...overrides.config },
  };
}
