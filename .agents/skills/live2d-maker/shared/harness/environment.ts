import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { CodexOptions, ThreadOptions } from '@openai/codex-sdk';
import { workflowsDirectory } from '../paths.ts';
import { readDefaultConfiguration } from '../default-configuration.ts';
import { kritaLimit, kritaLimitKey } from '../krita/section-krita.ts';
import { withNodePath } from '../process-environment.ts';
import { imageBudget, type ImageBudget } from '../../patches/shared/visual-context.ts';
import { configurationSources } from '../configuration-sources.ts';
import { resolveModelDefaults, modelSlotKey, defaultImageModelKey, imageModelKey, resolveImageDefaults, stepModelSlots, imageSteps, imageProvider, imageModelRules, type ImageModelRules, parseAgentModel, type ModelSlot, type AgentModel, type AgentStep, type Harness, type ImageModel, type ImageApi, type ApiKeyImageApi } from '../agents/models.ts';
import { resolveHarnessProviders, validateApiUrl, type HarnessProviders } from '../agents/providers.ts';
import { defaultAdcCredentialsFile, googleAdc, type GoogleAdc } from '../agents/google-adc.ts';
import { configuredVideoApi, type VideoApi } from '../video.ts';
import { ensureOfficialCodex } from '../codex/runtime.ts';
export type { VideoApi } from '../video.ts';
export { validateApiUrl } from '../agents/providers.ts';

export type ModelSelection = { model: string; effort: NonNullable<ThreadOptions['modelReasoningEffort']> };

export type WorkflowEnvironment = {
  env: Record<string, string>;
  unscopedModel: AgentModel;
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
  const runtimeDefaults=Object.fromEntries(Object.entries(defaults).filter(([key])=>!key.endsWith('_agent_model')&&!key.endsWith('_image_model')));
  const sources = configurationSources(parseEnv(source), shell, runtimeDefaults);
  const effective = Object.fromEntries(Object.entries(sources.effective).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete effective.codex_path;
  delete effective.layering_codex_path;
  delete effective.agv_patch;
  delete effective.agv_unlimited_response_header_timeout;
  const get = (name: string) => effective[name]?.trim();
  const redirects = get('agv_slow_response_redirect');
  if (redirects && !['true', 'false'].includes(redirects)) throw new Error('agv_slow_response_redirect 只能为 true 或 false。');
  if (redirects) effective.agv_slow_response_redirect = redirects;
  // Normalized here so a bad value fails before any section starts.
  effective[kritaLimitKey] = String(kritaLimit(effective, defaults));
  const config: NonNullable<CodexOptions['config']> = {};
  const providers = resolveHarnessProviders(sources, effective);
  let agvAdc: GoogleAdc | undefined;
  if (providers.agv.connection === 'vertex-adc') {
    try { agvAdc = googleAdc(effective, directory); }
    catch (error) { providers.agv.issue = (error as Error).message; }
  }
  if (!providers.codex.issue && providers.codex.connection === 'unified') {
    config.model_provider = 'custom';
    config.model_providers = { custom: {
      name: 'Custom provider', base_url: providers.codex.baseUrl!, env_key: 'codex_api_key',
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
    slotModels[slot] = parseAgentModel(sources.select([key])?.value ?? fallback, key, providers);
  }
  const stepModels = Object.fromEntries(Object.entries(stepModelSlots)
    .map(([step, slot]) => [step, { ...slotModels[slot] }])) as WorkflowEnvironment['stepModels'];
  const imageRules=imageModelRules(defaults,sources.effective);
  const imageApis: WorkflowEnvironment['imageApis'] = {};
  const imageApiIssues: NonNullable<WorkflowEnvironment['imageApiIssues']> = {};
  for (const provider of ['openai', 'google'] as const) {
    const baseUrl = get(`${provider}_image_base_url`);
    const apiKey = get(`${provider}_image_api_key`);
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
  const defaultImage = sources.select([defaultImageModelKey])?.value;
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
    // Standalone tool calls have no workflow role. Use the template without a step override.
    unscopedModel: parseAgentModel(roleDefaults.part_draw, modelSlotKey('part_draw'), providers),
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
