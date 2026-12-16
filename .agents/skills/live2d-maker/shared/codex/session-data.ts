import { chmod, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { credentialRevision, syncCredential } from '../agents/session-data.ts';
import { nativeRouteOverride, type NativeAuthKind } from '../agents/native-auth.ts';

// These are runtime defaults, not user-profile imports. Apply the same values
// at process startup as at thread/start: hooks can run before the first turn.
export const productionCodexConfig = {
  project_doc_max_bytes: 0,
  project_root_markers: ['.astra-layering-workspace-root'],
  'skills.include_instructions': false,
  'skills.bundled.enabled': false,
  // Video reading is available independently of the workflow's dynamic tools.
  'features.apps': true,
  'apps._default.enabled': false,
  'apps.connector_openai_video_tool.enabled': true,
  // With Code Mode off, show the two allowed tools before the first turn.
  'apps.connector_openai_video_tool.omit_tools_from': ['deferred'],
  'apps.connector_openai_video_tool.default_tools_enabled': false,
  'apps.connector_openai_video_tool.tools.get_metadata.enabled': true,
  'apps.connector_openai_video_tool.tools.video_view.enabled': true,
  'features.plugins': false,
  'features.hooks': false,
  'features.codex_hooks': false,
  'features.memories': false,
  'features.goals': false,
};

// Exclude explicit app grants from caller overrides as well as profile imports.
export function isAppSetting(key: string) {
  return /^(?:apps(?:\.|$)|features\.apps$)/.test(key.replace(/['"\s]/g, ''));
}

export async function prepareCodexWorkspace(workspace: string): Promise<void> {
  // Stop native project-config discovery at the production workspace instead
  // of walking into the checkout that happens to contain a .run directory.
  try { await writeFile(join(workspace, productionCodexConfig.project_root_markers[0]), '', { flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
}

export async function selectedProviderConfig(home: string): Promise<string> {
  let profile: unknown;
  try { profile = parseToml(await readFile(join(home, 'config.toml'), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw new Error('Codex profile 的 config.toml 无法解析；请先检查该 profile 配置。');
  }
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return '';
  const settings = profile as Record<string, unknown>;
  const selected = settings.model_provider;
  const providers = settings.model_providers;
  if (typeof selected !== 'string' || !providers || typeof providers !== 'object' || Array.isArray(providers)) return '';
  const provider = (providers as Record<string, unknown>)[selected];
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) return '';

  // Carry only the currently selected route and its authentication settings.
  // User instructions, model defaults, history, hooks, plugins and other
  // provider profiles stay in the native Codex home.
  return stringifyToml({ model_provider: selected, model_providers: { [selected]: provider } });
}

// The app server caches authentication and provider config in memory. A changed
// source therefore requires a new process, resumed on the same native thread.
export async function codexAuthenticationSource(source: NodeJS.ProcessEnv): Promise<{ revision: string; dynamic: boolean }> {
  const home = source.CODEX_HOME || join(homedir(), '.codex');
  const provider = await selectedProviderConfig(home);
  const config = provider ? parseToml(provider) as Record<string, any> : {};
  const selected = typeof config.model_provider === 'string' ? config.model_providers?.[config.model_provider] : undefined;
  return { revision: JSON.stringify([home, await credentialRevision(join(home, 'auth.json')), provider]),
    dynamic: typeof selected?.auth?.command === 'string' };
}

// A local profile can rule out subscription routing. Only account/read can confirm the live login.
export async function codexProfileAuthentication(home: string): Promise<NativeAuthKind> {
  try {
    const settings = parseToml(await readFile(join(home, 'config.toml'), 'utf8'));
    if (settings.model_provider !== undefined && settings.model_provider !== 'openai' ||
        settings.model_providers && typeof settings.model_providers === 'object' && 'openai' in settings.model_providers ||
        settings.openai_base_url || settings.chatgpt_base_url || settings.image_generation_provider ||
        settings.image_generation && typeof settings.image_generation === 'object' && 'provider' in settings.image_generation) {
      return 'gateway';
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取 Codex profile 的 config.toml。');
  }
  const path = join(home, 'auth.json');
  try {
    if ((await lstat(path)).size > 256 * 1024) return 'unknown';
    const auth = JSON.parse(await readFile(path, 'utf8'));
    const present = (value: unknown) => typeof value === 'string' && !!value.trim();
    if (auth?.auth_mode === 'apikey') return 'api';
    if (present(auth?.tokens?.access_token) || present(auth?.tokens?.refresh_token)) return 'account';
    if (present(auth?.OPENAI_API_KEY)) return 'api';
  } catch { /* Login may be managed by the CLI's credential store. */ }
  return 'unknown';
}

export async function verifyCodexSubscriptionProvider(
  env: NodeJS.ProcessEnv, profile: NodeJS.ProcessEnv, config: Record<string, unknown>, overrides: readonly string[] = [],
): Promise<void> {
  const fail = () => { throw new Error('codex-native 需要有效的 ChatGPT 订阅路线；不得使用 API Key、网关或 provider 覆盖。'); };
  if (nativeRouteOverride('codex', env)) fail();
  const blocked = (key: string, value: unknown) => {
    key = key.replace(/['"]/g, '').trim();
    if (key === 'model_provider') return value !== 'openai';
    return ['openai_base_url', 'chatgpt_base_url', 'image_generation_provider', 'image_generation'].includes(key)
      || key === 'model_providers' || key === 'model_providers.openai' || key.startsWith('model_providers.openai.')
      || key.startsWith('model_providers[openai]')
      || key.startsWith('image_generation.provider');
  };
  if (Object.entries(config).some(([key, value]) => blocked(key, value))) fail();
  for (const arg of overrides) {
    const index = arg.indexOf('=');
    const key = index === -1 ? arg : arg.slice(0, index);
    if (blocked(key, arg.slice(index + 1).trim().replace(/^['"]|['"]$/g, ''))) fail();
  }
  // The child runs with an isolated, copied profile. Guard the host profile too
  // so a built-in alternate provider cannot be lost during that copy.
  const homes = new Set([env.CODEX_HOME, profile.CODEX_HOME || join(homedir(), '.codex')]);
  for (const home of homes) {
    if (!home) continue;
    const route = await codexProfileAuthentication(home);
    if (route === 'gateway' || route === 'api') fail();
  }
}

export async function codexSessionEnvironment(data: string, source: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const directory = join(data, 'codex');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (relative(await realpath(data), await realpath(directory)) !== 'codex') throw Error('Codex 配置目录不能指向会话数据目录外的路径');
  for (const name of ['auth.json', 'config.toml']) try {
    if (!(await lstat(join(directory, name))).isFile()) throw Error('Codex 配置和认证必须是会话内的普通文件');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const sourceHome = source.CODEX_HOME || join(homedir(), '.codex');
  await syncCredential(data, join(sourceHome, 'auth.json'), join(directory, 'auth.json'));
  const providerConfig = await selectedProviderConfig(sourceHome);
  // Preserve the selected native login/provider route, including auth.command,
  // while keeping the agent's instructions, model defaults, history, hooks,
  // plugins and unrelated provider profiles out of this private CODEX_HOME.
  const config = join(directory, 'config.toml');
  await writeFile(config,
    'cli_auth_credentials_store = "file"\n' + Object.entries(productionCodexConfig).map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`).join('') +
      (providerConfig ? `\n${providerConfig}` : ''), { mode: 0o600 });
  await chmod(config, 0o600);
  return { ...source, CODEX_HOME: directory };
}
