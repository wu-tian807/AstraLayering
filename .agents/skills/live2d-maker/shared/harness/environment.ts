import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import type { CodexOptions, ThreadOptions } from '@openai/codex-sdk';
import { workflowsDirectory } from '../paths.ts';
import { readDefaultConfiguration } from '../default-configuration.ts';
import { kritaLimit, kritaLimitKey } from '../krita/section-krita.ts';
import { withNodePath } from '../process-environment.ts';
import { imageBudget, type ImageBudget } from '../../patches/shared/visual-context.ts';
import { configurationSources } from '../configuration-sources.ts';
import { resolveModelDefaults, modelSlotKey, defaultImageModelKey, imageModelKey, resolveImageDefaults, stepModelSlots, imageSteps, imageProvider, imageModelRules, reasoningEfforts, type ImageModelRules, parseAgentModel, type ModelSlot, type AgentModel, type AgentStep, type Harness, type ImageModel, type ImageApi, type ApiKeyImageApi } from '../agents/models.ts';
import { resolveHarnessProviders, validateApiUrl, type HarnessProviders } from '../agents/providers.ts';
import { googleAdc, type GoogleAdc } from '../agents/google-adc.ts';
import { videoModel, videoProvider, type VideoApi } from '../video.ts';
import type { ReportPreparation } from '../preparation-progress.ts';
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

export type WorkflowEnvironment = {
  env: Record<string, string>;
  models: Record<ModelTier, ModelSelection>;
  stepModels: Record<AgentStep, AgentModel>;
  stepImages: Partial<Record<AgentStep, ImageModel>>;
  imageApis: { openai?: ApiKeyImageApi; google?: ImageApi };
  partSvgImageApi?: ImageApi;
  imageRules?: ImageModelRules;
  // The video API of the nine-axis turn; without it that step cannot run.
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
// Nonempty .env values override the startup environment; relative paths are based on live2d-maker.
export function loadWorkflowEnvironment(env: NodeJS.ProcessEnv = process.env, directory = workflowsDirectory): WorkflowEnvironment {
  let source = '';
  try { source = readFileSync(join(directory, '.env'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取 live2d-maker/.env', { cause: error }); }
  return parseWorkflowEnvironment(source, env, directory);
}

// The workbench validates drafts with exactly the same resolver as new workers.
export function parseWorkflowEnvironment(source: string, shell: NodeJS.ProcessEnv = process.env,
  directory = workflowsDirectory): WorkflowEnvironment {
  const sources = configurationSources(parseEnv(source),shell),env=sources.environment;
  const defaults = readDefaultConfiguration(directory);
  const roleDefaults = resolveModelDefaults(defaults), imageDefaults = resolveImageDefaults(defaults);
  const tiers = tierDefaults(roleDefaults);
  const file = sources.file;
  const runtimeDefaults=Object.fromEntries(Object.entries(defaults).filter(([key])=>!key.endsWith('_agent_model')&&!key.endsWith('_image_model')&&key!=='image_model'));
  const effective = Object.fromEntries(Object.entries(configurationSources(file,env,runtimeDefaults).effective).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete effective.codex_path;
  delete effective.layering_codex_path;
  delete effective.agv_patch;
  delete effective.agv_unlimited_response_header_timeout;
  const get = (name: string) => effective[name]?.trim();
  const selected=(name:string)=>sources.effective[name]?.trim();
  const flag = get('custom_provider');
  if (flag && !['true', 'false', '1', '0'].includes(flag)) throw new Error('custom_provider 只能为 true 或 false。');
  const redirects = get('agv_slow_response_redirect');
  if (redirects && !['true', 'false'].includes(redirects)) throw new Error('agv_slow_response_redirect 只能为 true 或 false。');
  if (redirects) effective.agv_slow_response_redirect = redirects;
  // Normalized here so a bad value fails before any section starts.
  effective[kritaLimitKey] = String(kritaLimit(effective, defaults));
  const config: NonNullable<CodexOptions['config']> = {};
  const providers = resolveHarnessProviders(file, env, effective, flag === 'true' || flag === '1', runtimeDefaults);
  const agvAdc = providers.agv.connection === 'vertex-adc' ? googleAdc(effective, directory) : undefined;
  const unifiedCodex = providers.codex.connection === 'unified';
  if (unifiedCodex || flag === 'true' || flag === '1') {
    config.model_provider = 'custom';
    config.model_providers = { custom: {
      name: 'Custom provider', base_url: providers.codex.baseUrl!, env_key: unifiedCodex ? 'codex_api_key' : 'provider_api_key',
      wire_api: 'responses', requires_openai_auth: false,
    } };
  }
  const path = (value: string) => isAbsolute(value) ? value : resolve(directory, value);
  const home = get('codex_home');
  if (home) effective.CODEX_HOME = path(home);
  const imageUrl = get('image_base_url'), imageKey = get('image_api_key');
  const imageModel = get('image_model') || imageDefaults.legacy;
  if (imageUrl || imageKey) {
    if (!imageUrl || !imageKey) throw new Error('自定义生图需要同时填写 image_base_url 和 image_api_key。');
    validateApiUrl(imageUrl, 'image_base_url');
  }
  // The old image keys feed the same per-step API settings below. Only the
  // request's native route may set extension variables in a Codex child.
  for (const key of ['LAYERING_IMAGE_BASE_URL', 'LAYERING_IMAGE_API_KEY', 'LAYERING_IMAGE_MODEL', 'LAYERING_IMAGE_OUTPUT_DIR']) delete effective[key];
  const imageBudgets = Object.fromEntries((['codex', 'claude', 'agv'] as const).map(harness => [harness, imageBudget(effective, harness)])) as Record<Harness, ImageBudget>;
  const threshold = imageBudgets.codex.images;
  if (threshold !== undefined) effective.LAYERING_IMAGE_COMPACT_THRESHOLD = String(threshold);
  else delete effective.LAYERING_IMAGE_COMPACT_THRESHOLD;
  if (imageBudgets.codex.bytes) effective.LAYERING_REQUEST_COMPACT_BYTES = String(imageBudgets.codex.bytes);
  else delete effective.LAYERING_REQUEST_COMPACT_BYTES;
  const slotModels = {} as Record<ModelSlot, AgentModel>;
  for (const [slot, fallback] of Object.entries(roleDefaults) as [ModelSlot, string][]) {
    const key = modelSlotKey(slot);
    const selection = sources.select([key])?.value;
    const tier = slot === 'part_completion_boundary_review' ? undefined : selected(legacyHighModelSlots.includes(slot) ? 'high_model' : 'medium_model');
    slotModels[slot] = parseAgentModel(selection || tier || fallback, key,providers);
  }
  const stepModels = Object.fromEntries(Object.entries(stepModelSlots)
    .map(([step, slot]) => [step, { ...slotModels[slot] }])) as WorkflowEnvironment['stepModels'];
  const draw = slotModels.part_draw, completion = slotModels.part_completion;
  stepModels.part_svg_layer = { ...(reasoningEfforts.indexOf(draw.effort) > reasoningEfforts.indexOf(completion.effort) ? draw : completion) };
  const imageRules=imageModelRules(defaults,sources.effective);
  const imageApis: WorkflowEnvironment['imageApis'] = {};
  for (const provider of ['openai', 'google'] as const) {
    const baseUrl = get(`${provider}_image_base_url`) || (provider === 'openai' ? imageUrl : undefined);
    const apiKey = get(`${provider}_image_api_key`) || (provider === 'openai' ? imageKey : undefined);
    const protocol = provider === 'google' ? get('google_image_protocol') || defaults.google_image_protocol : 'openai';
    if (provider === 'google' && protocol === 'vertex') {
      imageApis.google = { provider, protocol: 'vertex', adc: agvAdc ?? googleAdc(effective, directory) };
      continue;
    }
    if (protocol !== 'openai' && protocol !== 'gemini') throw new Error('google_image_protocol 无效。');
    if (baseUrl || apiKey) {
      if (!baseUrl || !apiKey) throw new Error(`${provider} 生图需要同时填写 ${provider}_image_base_url 和 ${provider}_image_api_key。`);
      validateApiUrl(baseUrl, `${provider}_image_base_url`);
      imageApis[provider] = { baseUrl, apiKey, provider, protocol };
    }
  }
  // The video service has its own keys; the image services are never used for it.
  const selectedVideoProvider=videoProvider(get('video_provider')!), selectedVideoModel=videoModel(get('nine_axis_view_video_model')!);
  const videoUrl = get('video_base_url'), videoKey = get('video_api_key');
  let videoApi: VideoApi | undefined;
  if (videoUrl || videoKey) {
    if (!videoUrl || !videoKey) throw new Error('生视频需要同时填写 video_base_url 和 video_api_key。');
    validateApiUrl(videoUrl, 'video_base_url');
    videoApi = { provider:selectedVideoProvider,baseUrl: videoUrl, apiKey: videoKey, model:selectedVideoModel };
  }
  const stepImages: WorkflowEnvironment['stepImages'] = {};
  const defaultImage = sources.select([defaultImageModelKey])?.value;
  const fallbackImage = defaultImage || (imageUrl ? imageModel : imageDefaults.model);
  for (const step of imageSteps()) {
    const key = imageModelKey(step);
    if (step === 'part_svg_layer' && !sources.select([key])?.value) continue;
    // Empty values allow fallback. A configured global model overrides template step defaults.
    const value = sources.select([key])?.value || (defaultImage || imageUrl
      ? fallbackImage : imageDefaults.steps[step]);
    imageProvider(value,imageRules);
    stepImages[step] = value as ImageModel;
  }
  const partSvgImageApi = stepImages.part_svg_layer === 'gemini-nano-banana-3' && !imageApis.google
    ? { provider: 'google' as const, protocol: 'vertex' as const, adc: agvAdc ?? googleAdc(effective, directory) } : undefined;
  const cliPaths: WorkflowEnvironment['cliPaths'] = {};
  for (const harness of ['claude', 'agv'] as const) {
    const value = get(`${harness}_path`);
    if (value) cliPaths[harness] = path(value);
  }
  return {
    env: effective,
    stepModels, stepImages, imageApis, partSvgImageApi, imageRules, cliPaths, imageBudgets, providers, ...(agvAdc ? { agvAdc } : {}), ...(videoApi ? { videoApi } : {}),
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

const checkedCapabilities = new Map<string, Promise<void>>();
export async function checkCodexCapabilities(settings: WorkflowEnvironment, options = settings.codex,
  needs: { image?: boolean; progress?: (message: string) => void; building?: () => void; report?: ReportPreparation } = {},
  prepare?: () => Promise<string>): Promise<void> {
  const env = mergeEnvironment(settings.env, settings.codex.env, options === settings.codex ? undefined : options.env);
  const ensure = prepare ?? (async () => (await import('../../patches/codex/build.ts')).ensurePatchedCodex({ env, progress: needs.progress, building: needs.building, report: needs.report }));
  const needsBytes = settings.imageBudgets?.codex.bytes !== undefined;
  // Every Codex run needs the patched build: it reads the failure detail LiteLLM
  // sends after an empty response.failed, so blocked input is reported, not retried.
  const executable = options.codexPathOverride ?? settings.codex.codexPathOverride ?? await ensure();
  const needsVisualCompaction = settings.imageCompactThreshold !== undefined || needsBytes;
  const cacheKey = `${executable}\0${needs.image ? 'image-provider-v2' : ''}\0${needsVisualCompaction ? 'visual-compaction-v2' : ''}\0${needsBytes ? 'request-compaction-v1' : ''}`;
  let check = checkedCapabilities.get(cacheKey);
  if (!check) {
    check = (async () => {
      try {
        const { stdout } = await promisify(execFile)(executable, ['debug', 'layering-capabilities'],
          { env, timeout: 10_000, maxBuffer: 64 * 1024 });
        const value = JSON.parse(stdout);
        if (value.version !== 1 || value.failed_error_event_version !== 1) throw new Error('unsupported');
        if (needs.image && (value.image_provider !== true || value.image_provider_version !== 2)) throw new Error('native image provider v2 required');
        if (needsVisualCompaction && (value.image_compaction !== true || value.image_compaction_version !== 2)) {
          throw new Error('visual compaction v2 required');
        }
        if (needsBytes && value.request_compaction_version !== 1) throw new Error('request compaction v1 required');
      } catch { throw new Error('管线 Codex 未通过 Layering 补丁能力检查，请检查补丁构建日志。'); }
    })();
    checkedCapabilities.set(cacheKey, check);
    void check.catch(() => checkedCapabilities.delete(cacheKey));
  }
  await check;
  options.codexPathOverride = executable;
  settings.codex.codexPathOverride = executable;
}

export function workflowCodexOptions(settings: WorkflowEnvironment, overrides: CodexOptions = {}): CodexOptions {
  return { ...settings.codex, ...overrides,
    env: withNodePath(mergeEnvironment(settings.env, settings.codex.env, overrides.env)),
    config: { ...settings.codex.config, ...overrides.config },
  };
}
