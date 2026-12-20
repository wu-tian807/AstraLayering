import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { workflowsDirectory } from '../paths.ts';
import { stepModelSlots, type AgentStep } from '../agents/models.ts';
import { loadWorkflowEnvironment } from './environment.ts';
import { configurationSources } from '../configuration-sources.ts';
import { readDefaultConfiguration } from '../default-configuration.ts';
import { missingVideoFields } from '../video.ts';

// Read the same configuration as a worker, but never start a model or expose credentials.
export function configurationReport(env: NodeJS.ProcessEnv = process.env, directory = workflowsDirectory) {
  const settings = loadWorkflowEnvironment(env, directory);
  let file: NodeJS.ProcessEnv = {};
  const path = join(directory, '.env');
  try { file = parseEnv(readFileSync(path, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const sources = configurationSources(file, env);
  const keys = new Set([...Object.keys(readDefaultConfiguration(directory)), ...Object.keys(file)]);
  const fromEnvironment = [...keys].filter(key => sources.select([key])?.source === 'environment').sort();
  return {
    verification: 'configuration-only',
    skill: directory,
    configuration: path,
    environmentOverrides: fromEnvironment.filter(key => sources.file[key]),
    environmentFallbacks: fromEnvironment.filter(key => !sources.file[key]),
    codex: {
      executable: 'official Codex (pinned SDK)',
      repairSse: settings.env.codex_repair_sse === 'true',
      home: settings.env.CODEX_HOME ?? '~/.codex',
      provider: settings.codex.config?.model_provider ?? 'inherited',
      imageCompaction: {
        enabled: !!(settings.imageCompactThreshold || settings.imageBudgets?.codex.bytes),
        threshold: settings.imageCompactThreshold ?? null,
        bytes: settings.imageBudgets?.codex.bytes ?? null,
      },
    },
    models: Object.fromEntries(Object.entries(stepModelSlots).map(([step, slot]) => [slot, settings.stepModels[step as AgentStep]])),
    imageModels: settings.stepImages,
    videoApi: {
      configured: !!settings.videoApi,
      provider: settings.env.video_provider?.trim() || null,
      model: settings.env.nine_axis_view_video_model?.trim() || null,
      missing: missingVideoFields(settings.env),
    },
    imageApis: Object.fromEntries(['openai', 'google'].map(provider => {
      const api = settings.imageApis[provider as 'openai' | 'google'];
      return [provider, { configured: !!api, protocol: api?.protocol ?? null }];
    })),
    cliPaths: settings.cliPaths,
    providers: Object.fromEntries(Object.entries(settings.providers ?? {}).map(([harness, provider]) => [harness, {
      connection: provider.connection, issue: provider.issue, credentialsConfigured: !!provider.apiKey || !!(provider.connection === 'vertex-adc' && settings.agvAdc),
      baseUrl: provider.baseUrl ?? null, protocol: provider.protocol ?? null,
      models: provider.models ?? null, sources: provider.sources,
    }])),
    imageBudgets: Object.fromEntries(Object.entries(settings.imageBudgets ?? {}).map(([harness, budget]) => [harness, {
      enabled: budget.images !== undefined || budget.bytes !== undefined || budget.deduplicate === true,
      images: budget.images ?? null, requestBytes: budget.bytes ?? null, deduplicate: budget.deduplicate === true,
      implementation: harness === 'codex' ? 'native-patch' : 'message-transport',
    }])),
  };
}
