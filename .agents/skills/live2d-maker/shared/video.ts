import { validateApiUrl } from './agents/providers.ts';
import { videoFields } from './configuration-sources.ts';
import type { WorkflowEnvironment } from './harness/environment.ts';
export const videoProviders = ['volcengine','openrouter','minimax','openai'] as const;
export type VideoProvider = typeof videoProviders[number];
export type VideoApi = {provider:VideoProvider;baseUrl:string;apiKey:string;model:string};
export const videoModels = ['doubao-seedance-2-5-260628','doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-fast-260128','doubao-seedance-2-0-mini-260615',
  'MiniMax-H3','minimax/hailuo-3','minimax/hailuo-3-max'] as const;
export function videoProvider(value:string):VideoProvider {
  if(!(videoProviders as readonly string[]).includes(value))throw new Error(`video_provider 仅支持 ${videoProviders.join(' / ')}。`);
  return value as VideoProvider;
}
export function videoModel(value:string):string {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value))throw new Error('nine_axis_view_video_model 需要填写服务支持的模型 ID。');
  return value;
}
// Validate supplied values, but only require a complete connection when a video needs the service.
export function configuredVideoApi(env: NodeJS.ProcessEnv): VideoApi | undefined {
  const provider = env.video_provider?.trim(), model = env.nine_axis_view_video_model?.trim();
  const baseUrl = env.video_base_url?.trim(), apiKey = env.video_api_key?.trim();
  const selected = provider && videoProvider(provider);
  if (model) videoModel(model);
  if (baseUrl) validateApiUrl(baseUrl, 'video_base_url');
  if (selected && baseUrl && apiKey && model) return { provider: selected, baseUrl, apiKey, model };
}

export function missingVideoFields(env?: NodeJS.ProcessEnv) {
  return videoFields.filter(key => !env?.[key]?.trim());
}

export function requireVideoApi(environment: Pick<WorkflowEnvironment, 'videoApi'> & Partial<Pick<WorkflowEnvironment, 'env'>>): VideoApi {
  if (!environment.videoApi) {
    const missing = missingVideoFields(environment.env);
    throw new Error(`头部九轴 step01_video 需要生视频接口，请填写 ${missing.join('、')}。`);
  }
  videoProvider(environment.videoApi.provider);videoModel(environment.videoApi.model);
  return environment.videoApi;
}
