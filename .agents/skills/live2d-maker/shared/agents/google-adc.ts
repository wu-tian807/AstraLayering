import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GoogleAuth } from 'google-auth-library';

export type GoogleAdc = { project: string; location: string; credentialsFile?: string; quotaProject?: string };
const projectId = /^[a-zA-Z0-9][a-zA-Z0-9.:-]*$/;

export function googleAdc(env: NodeJS.ProcessEnv, directory: string): GoogleAdc {
  const location = env.GOOGLE_CLOUD_LOCATION?.trim() || 'global';
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(location)) throw new Error('GOOGLE_CLOUD_LOCATION 无效。');
  const home = homedir();
  const sdkDir = env.CLOUDSDK_CONFIG?.trim() || (process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'gcloud') : join(home, '.config', 'gcloud'));
  const local = resolve(directory, sdkDir, 'application_default_credentials.json');
  const selected = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  const credentialsFile = selected ? resolve(directory, selected) : existsSync(local) ? local : undefined;
  if (selected && credentialsFile && !existsSync(credentialsFile)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS 指向的文件不存在。');
  const quotaProject = env.GOOGLE_CLOUD_QUOTA_PROJECT?.trim() || undefined;
  if (quotaProject && !projectId.test(quotaProject)) throw new Error('GOOGLE_CLOUD_QUOTA_PROJECT 无效。');
  let project = env.GOOGLE_CLOUD_PROJECT?.trim() || quotaProject;
  if (!project && credentialsFile) {
    try {
      const credentials = JSON.parse(readFileSync(credentialsFile, 'utf8'));
      project = (credentials.project_id || credentials.quota_project_id)?.trim();
    } catch {
      throw new Error('无法读取本机 ADC 的项目，请检查凭据文件或设置 GOOGLE_CLOUD_PROJECT。');
    }
  }
  if (!project || !projectId.test(project)) {
    throw new Error('使用 Vertex ADC 时，请填写有效的 GOOGLE_CLOUD_PROJECT。');
  }
  return { project, location, credentialsFile, quotaProject };
}

export function applyAgvAdc(env: NodeJS.ProcessEnv, adc: GoogleAdc) {
  for (const key of ['AGY_LLM_GATEWAY_URL', 'AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_MODELS', 'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
    'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GEMINI_BASE_URL']) delete env[key];
  env.AGY_ADC_AUTH = 'true';
  env.GOOGLE_CLOUD_PROJECT = adc.project;
  env.GOOGLE_CLOUD_LOCATION = adc.location;
  if (adc.quotaProject) env.GOOGLE_CLOUD_QUOTA_PROJECT = adc.quotaProject;
  // The worker isolates the CLI's HOME. Resolve the host's credentials before launch.
  if (adc.credentialsFile) env.GOOGLE_APPLICATION_CREDENTIALS = adc.credentialsFile;
}

export function vertexModelUrl(adc: GoogleAdc, model: string): string {
  const host = adc.location === 'global' ? 'aiplatform.googleapis.com' : `${adc.location}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${encodeURIComponent(adc.project)}/locations/${adc.location}/publishers/google/models/${encodeURIComponent(model)}`;
}

const clients = new WeakMap<GoogleAdc, Promise<GoogleAuth>>();
export async function vertexAdcHeaders(adc: GoogleAdc, url: string): Promise<Headers> {
  let client = clients.get(adc);
  if (!client) {
    client = import('google-auth-library').then(({ GoogleAuth }) => new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
      ...(adc.credentialsFile ? { keyFilename: adc.credentialsFile } : {}),
    }));
    clients.set(adc, client);
  }
  const headers = new Headers(await (await client).getRequestHeaders(url));
  if (adc.quotaProject) headers.set('x-goog-user-project', adc.quotaProject);
  return headers;
}
