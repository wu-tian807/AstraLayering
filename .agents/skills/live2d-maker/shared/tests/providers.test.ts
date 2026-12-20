import { withCodex } from './fake-codex.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { configurationReport } from '../harness/config-report.ts';
import { parseProviderModels, validateProviderModel } from '../agents/providers.ts';
import { parseAgentModel, type Harness } from '../agents/models.ts';
import { preflightAgentSteps } from '../agents/preflight.ts';
import { runCliTask } from '../agents/cli.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { createFunctionToolSession } from '../codex/tool-agent.ts';
import { runAgent } from '../raster/agent.ts';

async function fixture(t: { after(callback: () => Promise<unknown>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'layering-providers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('blank uniform connections preserve native login, cloud routing and code defaults', async t => {
  const root = await fixture(t);
  const shell = { CODEX_HOME: '/existing/codex', ANTHROPIC_AUTH_TOKEN: 'TOKEN_FIXTURE', CLAUDE_CODE_USE_BEDROCK: '1' };
  const template = await readFile(new URL('../../example.env', import.meta.url), 'utf8');
  const variables = parseEnv(template);
  for (const key of ['codex_protocol', 'claude_protocol', 'openai_image_protocol']) assert.ok(!Object.hasOwn(variables, key));
  assert.ok(Object.hasOwn(variables, 'agv_protocol'));
  assert.ok(Object.hasOwn(variables, 'google_image_protocol'));
  await writeFile(join(root, '.env'), template);
  const settings = loadWorkflowEnvironment(shell, root);
  assert.deepEqual(settings.codex.config, {});
  assert.equal(settings.env.CODEX_HOME, shell.CODEX_HOME);
  assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, shell.ANTHROPIC_AUTH_TOKEN);
  assert.equal(settings.env.CLAUDE_CODE_USE_BEDROCK, '1');
  for (const provider of Object.values(settings.providers!)) {
    assert.equal(provider.connection, 'inherited');
    assert.ok(provider.models?.length);
    assert.equal(provider.apiKey, undefined);
  }
  assert.equal(settings.providers!.claude.protocol, undefined);
  assert.equal(settings.providers!.agv.protocol, 'genai');
});

test('uniform fields map to each CLI without modifying the caller or embedding keys in Codex config', async t => {
  const root = await fixture(t);
  const shell = {
    codex_api_key: 'CODEX_SECRET', codex_base_url: 'https://codex.test/v1',
    codex_models: 'gpt-6.1-sol, gpt-6-astra,gpt-6.1-sol',
    claude_api_key: 'CLAUDE_SECRET', claude_base_url: 'https://claude.test',
    claude_models: 'claude-sonnet-5-5,claude-opus-5-5',
    agv_api_key: 'AGV_SECRET', agv_base_url: 'https://agv.test/v1beta',
    agv_models: 'gemini-4-argon,gemini-3-flash-preview', agv_protocol: 'genai',
    ANTHROPIC_AUTH_TOKEN: 'INHERITED_TOKEN',
  };
  const before = { ...shell }, hostToken = process.env.ANTHROPIC_AUTH_TOKEN;
  const settings = loadWorkflowEnvironment(shell, root), env = settings.env;
  assert.deepEqual(settings.providers!.codex.models, ['gpt-*', 'gpt-6.1-sol', 'gpt-6-astra']);
  assert.equal(settings.codex.config!.model_provider, 'custom');
  assert.equal(settings.providers!.codex.protocol, 'responses');
  assert.equal(settings.providers!.claude.protocol, 'anthropic');
  assert.equal((settings.codex.config!.model_providers as any).custom.env_key, 'codex_api_key');
  assert.equal(env.codex_api_key, shell.codex_api_key);
  assert.equal(env.ANTHROPIC_API_KEY, shell.claude_api_key);
  assert.equal(env.ANTHROPIC_BASE_URL, shell.claude_base_url);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(env.AGY_LLM_GATEWAY_API_KEY, shell.agv_api_key);
  assert.equal(env.AGY_LLM_GATEWAY_URL, shell.agv_base_url);
  assert.equal(env.AGY_LLM_GATEWAY_MODELS, shell.agv_models);
  assert.equal(env.AGY_LLM_GATEWAY_WIRE_PROTOCOL, 'genai');
  assert.doesNotMatch(JSON.stringify(settings.codex.config), /SECRET|TOKEN/);
  assert.deepEqual(shell, before);
  assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, hostToken);
  const official = loadWorkflowEnvironment({ codex_api_key: 'fixture', claude_api_key: 'fixture' }, root);
  assert.equal(official.providers!.codex.baseUrl, 'https://api.openai.com/v1');
  assert.equal(official.providers!.claude.baseUrl, 'https://api.anthropic.com');
  assert.equal(official.providers!.claude.protocol, 'anthropic');
});

test('connection precedence is startup unified, startup alias, file unified, file alias', async t => {
  const aliases: Record<Exclude<Harness, 'codex'>, [string, string]> = {
    claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],agv: ['AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL'],
  };
  for (const harness of ['claude', 'agv'] as const) {
    const root=await fixture(t),prefix=`${harness}_`,[aliasKey,aliasUrl]=aliases[harness];
    const source=`${prefix}api_key=FILE_UNIFIED\n${prefix}base_url=https://file-unified.test/v1\n${aliasKey}=FILE_ALIAS\n${aliasUrl}=https://file-alias.test/v1\n`;
    const startup:NodeJS.ProcessEnv={[prefix+'api_key']:'STARTUP_UNIFIED',[prefix+'base_url']:'https://startup.test/v1',[aliasKey]:'STARTUP_ALIAS',[aliasUrl]:'https://startup-alias.test/v1'};
    await writeFile(join(root,'.env'),source);
    const check = (key: string, url: string, sourceKey: string) => {
      const settings = loadWorkflowEnvironment(startup, root), provider = settings.providers![harness];
      assert.equal(provider.apiKey, key);
      assert.equal(provider.baseUrl, url);
      assert.equal(provider.sources.apiKey, sourceKey);
      assert.equal(settings.env[aliasKey], key);
    };
    check('STARTUP_UNIFIED', 'https://startup.test/v1', prefix+'api_key');
    startup[prefix+'api_key']=' '; startup[prefix+'base_url']='';
    check('STARTUP_ALIAS', 'https://startup-alias.test/v1', aliasKey);
    delete startup[aliasKey]; delete startup[aliasUrl];
    check('FILE_UNIFIED', 'https://file-unified.test/v1', prefix+'api_key');
    await writeFile(join(root,'.env'),source.replace('FILE_UNIFIED','').replace('https://file-unified.test/v1',''));
    check('FILE_ALIAS', 'https://file-alias.test/v1', aliasKey);
  }
});

test('retired project keys cannot configure Codex or image generation or enter the CLI environment', async t => {
  const root = await fixture(t);
  const retired = { custom_provider:'true', provider_api_key:'old-chat', provider_base_url:'https://old.test/v1',
    image_api_key:'old-image', image_base_url:'https://old.test/v1', image_model:'gpt-image-2.5-flare' };
  const file = Object.entries(retired).map(([key,value]) => key+'='+value).join('\n');
  await writeFile(join(root,'.env'),file);
  const settings = loadWorkflowEnvironment({},root);
  assert.equal(settings.providers!.codex.connection,'inherited');
  assert.deepEqual(settings.codex.config,{});
  assert.equal(settings.stepImages.part_outline,'codex-native');
  assert.equal(settings.imageApis.openai,undefined);
  for(const key of Object.keys(retired)) assert.equal(settings.env[key],undefined);
  assert.equal(await readFile(join(root,'.env'),'utf8'),file);
  await writeFile(join(root,'.env'),'codex_api_key=new-chat\ncodex_base_url=https://new.test/v1\n');
  const current = loadWorkflowEnvironment(retired,root);
  assert.equal(current.providers!.codex.apiKey,'new-chat');
  assert.equal(current.providers!.codex.baseUrl,'https://new.test/v1');
  assert.equal(current.imageApis.openai,undefined);
  for(const key of Object.keys(retired)) assert.equal(current.env[key],undefined);
});

test('reject unsupported protocols, malformed lists and unusable explicit connections before requests', async t => {
  const root = await fixture(t);
  for (const harness of ['codex', 'claude', 'agv']) {
    const prefix = `${harness}_`;
    const partial = loadWorkflowEnvironment({ [prefix + 'base_url']: 'https://valid.test/v1' }, root);
    assert.throws(() => validateProviderModel(partial.providers, { harness: harness as Harness, model: 'fixture' }), /api_key/);
    for (const url of ['not-a-url', 'file:///tmp/api', 'https://user:secret@test/v1', 'https://test/v1?key=secret', 'https://test/#secret']) {
      assert.throws(() => loadWorkflowEnvironment({ [prefix + 'api_key']: 'fixture', [prefix + 'base_url']: url }, root), Error);
    }
    for (const models of ['a,,b', 'a,', '["a","b"]', 'a b']) {
      assert.throws(() => loadWorkflowEnvironment({ [prefix + 'models']: models }, root), Error);
    }
  }
  assert.throws(() => loadWorkflowEnvironment({ agv_protocol: 'invalid' }, root), Error);
  assert.throws(() => loadWorkflowEnvironment({ google_image_protocol: 'invalid' }, root), Error);
  const image = loadWorkflowEnvironment({ openai_image_base_url: 'https://image.test/v1', openai_image_api_key: 'fixture' }, root);
  assert.equal(image.imageApis.openai!.protocol, 'openai');
  const partial = loadWorkflowEnvironment({ agv_api_key: 'fixture', part_groups_agent_model: 'gemini-4-argon-high' }, root);
  validateProviderModel(partial.providers, partial.stepModels.part_outline);
  await assert.rejects(preflightAgentSteps(partial, ['part_children']), /agv_base_url/);
  assert.deepEqual(parseProviderModels('gemini-4-argon, vendors/model:version,gemini-4-argon', 'models'), ['gemini-4-argon', 'vendors/model:version']);
  for (const protocol of ['genai', 'openai']) assert.equal(loadWorkflowEnvironment({ agv_api_key: 'fixture', agv_base_url: 'https://agv.test/v1', agv_protocol: protocol }, root).env.AGY_LLM_GATEWAY_WIRE_PROTOCOL, protocol);
});

// Captures only fixture credentials inside the disposable request workspace.
// No provider, model or external network is contacted by this executable.
const cliFixture = `#!${process.execPath}
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const args=process.argv.slice(2);
if(args.includes('--version')){console.log('fixture 2.1.280');process.exit(0);}
const claude=args.includes('--settings'),flag=claude?'--resume':'--conversation';
const id=args.includes(flag)?args[args.indexOf(flag)+1]:randomUUID();
let input='';for await(const chunk of process.stdin)input+=chunk;
const env=Object.fromEntries(['ANTHROPIC_API_KEY','ANTHROPIC_BASE_URL','ANTHROPIC_AUTH_TOKEN','AGY_LLM_GATEWAY_API_KEY','AGY_LLM_GATEWAY_URL','AGY_LLM_GATEWAY_MODELS','AGY_LLM_GATEWAY_WIRE_PROTOCOL','CLAUDE_CONFIG_DIR','ANTIGRAVITY_APP_DATA_DIR','AGY_ADC_AUTH','GOOGLE_CLOUD_QUOTA_PROJECT'].map(key=>[key,process.env[key]]));
const settings=claude?JSON.parse(await readFile(args[args.indexOf('--settings')+1],'utf8')):undefined;
const config=claude?args[args.indexOf('--mcp-config')+1]:join(process.env.GEMINI_DIR,'config/mcp_config.json');
const {mcpServers}=JSON.parse(await readFile(config,'utf8'));
const loading=Object.fromEntries(Object.entries(mcpServers).map(([name,{alwaysLoad,tools}])=>[name,{alwaysLoad,tools}]));
await writeFile(join(process.cwd(),'fixture.json'),JSON.stringify({args,input,env,settings,loading}));
console.log(JSON.stringify(claude?{type:'system',subtype:'init',session_id:id}:{event:'init',conversation_id:id}));
console.log(JSON.stringify(claude?{type:'result',session_id:id,result:'done'}:{event:'result',result:{conversation_id:id,status:'SUCCESS',response:'done'}}));
`;

test('only selected steps are validated, and all validation finishes before any capability probe or model call', async t => {
  const root = await fixture(t), cli = join(root, 'fixture-cli');
  await writeFile(cli, cliFixture, { mode: 0o700 });
  const settings = withCodex(loadWorkflowEnvironment({ claude_path: cli,
    part_groups_agent_model: 'claude-sonnet-5-5-high', codex_models: 'gpt-6-astra', claude_models: 'claude-sonnet-5-5' }, root), '/nonexistent/codex');
  settings.providers!.codex.models=['gpt-6-astra'];
  await preflightAgentSteps(settings, ['part_children']);
  assert.throws(() => validateProviderModel(settings.providers, settings.stepModels.part_outline, 'part_outline'), Error);
  await assert.rejects(preflightAgentSteps(settings, ['part_outline', 'part_children']), Error);
  const denied = withCodex(loadWorkflowEnvironment({ claude_path: '/nonexistent/claude',
    codex_models: 'gpt-6.2-astra', part_groups_agent_model: 'claude-sonnet-5-5-high', claude_models: 'claude-opus-5-5',
    part_outline_image_model: 'gpt-image-2.5-flare',
    openai_image_base_url: 'https://fixture.invalid/v1', openai_image_api_key: 'fixture' }, root), '/nonexistent/codex');
  denied.providers!.claude.models=['claude-opus-5-5'];
  // First step passes its model list; second fails before probing the first CLI.
  await assert.rejects(preflightAgentSteps(denied, ['part_outline', 'part_children']), Error);
  const task = { name: 'denied', prompt: 'fixture', cwd: root };
  const agents = new AgentDispatcher({ environment: settings, cwd: root });
  await assert.rejects(agents.run(task), Error);
  const session = agents.createSession();
  try { await assert.rejects(session.run(task), Error); } finally { await session.close(); }
  const functions = createFunctionToolSession({ environment: settings, cwd: root });
  try { await assert.rejects(functions.run(task), Error); } finally { await functions.close(); }
  await assert.rejects(runAgent({ directory: root, prompt: 'fixture', model: 'gpt-6.1-sol', effort: 'medium', environment: settings, onEvent: async () => {} }), Error);
  await assert.rejects(runCliTask(task, parseAgentModel('claude-sonnet-5-5-high', 'fixture'), denied, { cwd: root }, new AbortController().signal), Error);
  assert.deepEqual((await readdir(root)).sort(), ['fixture-cli']);
});

test('Claude private settings apply model lists and explicit credentials, preserving host settings, session data and artifacts', async t => {
  const root = await fixture(t), cwd = join(root, '.run/case/raster-layering'), cli = join(root, 'fixture-cli'), user = join(root, 'user-claude');
  await mkdir(cwd, { recursive: true }); await mkdir(user);
  await writeFile(cli, cliFixture, { mode: 0o700 });
  const hostSettings = JSON.stringify({ apiKeyHelper: 'original-helper', env: { ANTHROPIC_API_KEY: 'OLD_KEY', ANTHROPIC_AUTH_TOKEN: 'OLD_TOKEN' } });
  await writeFile(join(user, 'settings.json'), hostSettings);
  await writeFile(join(user, '.credentials.json'), 'existing-login');
  const env = { CLAUDE_CONFIG_DIR: user, ANTHROPIC_AUTH_TOKEN: 'SHELL_TOKEN', claude_path: cli,
    claude_api_key: 'EXPLICIT_FIXTURE_KEY', claude_base_url: 'https://claude.test', claude_models: 'claude-sonnet-5-5,claude-opus-5-5' };
  const settings = loadWorkflowEnvironment(env, root), options = { cwd, logDirectory: join(cwd, 'agents') }, task = { name: 'fixture', cwd, prompt: 'unchanged prompt' };
  const first = await runCliTask(task, parseAgentModel('claude-sonnet-5-5-xhigh', 'fixture'), settings, options, new AbortController().signal);
  const a = JSON.parse(await readFile(join(cwd, 'workspace', 'fixture.json'), 'utf8'));
  assert.deepEqual(a.loading, { layering: { alwaysLoad: true } });
  assert.equal(a.env.ANTHROPIC_API_KEY, 'EXPLICIT_FIXTURE_KEY');
  assert.equal(a.args[a.args.indexOf('--disallowedTools') + 1], 'ScheduleWakeup,CronCreate,CronDelete,CronList', 'a one-turn run cannot be woken later');
  assert.equal(a.env.ANTHROPIC_BASE_URL, 'https://claude.test');
  assert.equal(a.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(a.settings.apiKeyHelper, undefined);
  assert.equal(a.settings.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.deepEqual(a.settings.modelPicker, { options: [{ model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' }, { model: 'claude-opus-5-5', label: 'claude-opus-5-5' }], replaceBuiltInOptions: false });
  if (process.platform !== 'win32') assert.equal((await stat(join(first.logDirectory!, 'auth-settings.json'))).mode & 0o777, 0o600);
  await writeFile(join(a.env.CLAUDE_CONFIG_DIR, 'session-sentinel'), 'keep');
  await writeFile(join(cwd, 'keep.kra'), 'existing-artifact');
  const changed = loadWorkflowEnvironment({ ...env, claude_api_key: 'NEXT_FIXTURE_KEY', claude_models: 'claude-opus-5-5' }, root);
  const second = await runCliTask(task, parseAgentModel('claude-opus-5-5-high', 'fixture'), changed, options, new AbortController().signal, first.threadId!);
  const b = JSON.parse(await readFile(join(cwd, 'workspace', 'fixture.json'), 'utf8'));
  assert.equal(second.threadId, first.threadId);
  assert.equal(a.env.CLAUDE_CONFIG_DIR, b.env.CLAUDE_CONFIG_DIR);
  assert.equal(b.env.ANTHROPIC_API_KEY, 'NEXT_FIXTURE_KEY');
  assert.equal(b.settings.modelPicker.options.length, 1);
  assert.equal(await readFile(join(b.env.CLAUDE_CONFIG_DIR, 'session-sentinel'), 'utf8'), 'keep');
  assert.equal(await readFile(join(cwd, 'keep.kra'), 'utf8'), 'existing-artifact');
  assert.equal(await readFile(join(user, 'settings.json'), 'utf8'), hostSettings);
  assert.equal(await readFile(join(user, '.credentials.json'), 'utf8'), 'existing-login');
  for (const result of [first, second]) for (const file of ['request.json', 'prompt.md', 'events.jsonl', 'result.json']) {
    try { assert.doesNotMatch(await readFile(join(result.logDirectory!, file), 'utf8'), /FIXTURE_KEY|OLD_KEY|OLD_TOKEN|SHELL_TOKEN/); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
});

test('AGV exposes tools once when a session switches from OpenAI to GenAI to Vertex ADC', async t => {
  const root = await fixture(t), cwd = join(root, '.run/case/part-layering'), cli = join(root, 'fixture-cli');
  await mkdir(cwd, { recursive: true }); await writeFile(cli, cliFixture, { mode: 0o700 });
  const tool = { name: 'fixture_echo', description: 'echo', inputSchema: { type: 'object' },
    async execute() { throw new Error('registration only'); } };
  let previous: string | undefined, data: string | undefined;
  for (const protocol of ['openai', 'genai', 'vertex']) {
    const settings = loadWorkflowEnvironment({ agv_path: cli, agv_api_key: 'AGV_FIXTURE_KEY',
      GOOGLE_CLOUD_PROJECT: 'fixture-project', HOME: root,
      agv_base_url: 'https://agv.test/v1beta', agv_models: 'gemini-4-argon, gemini-3-flash-preview', agv_protocol: protocol }, root);
    const result = await runCliTask({ name: 'agv', cwd, prompt: 'fixture', tools: [tool] }, parseAgentModel('gemini-4-argon-high', 'fixture'), settings,
      { cwd, logDirectory: join(cwd, 'agents') }, new AbortController().signal, previous);
    const meta = JSON.parse(await readFile(join(cwd, 'workspace', 'fixture.json'), 'utf8'));
    assert.ok(meta.env.ANTIGRAVITY_APP_DATA_DIR.startsWith(join(cwd, 'agents')));
    if (previous) {
      assert.equal(result.threadId, previous);
      assert.equal(meta.env.ANTIGRAVITY_APP_DATA_DIR, data);
    }
    assert.deepEqual(meta.loading, protocol === 'genai' ? {} :
      { layering: { tools: { fixture_echo: { eager: true }, video_view: { eager: true }, report_blocker: { eager: true } } } }, protocol);
    if (protocol === 'vertex') {
      assert.equal(meta.env.AGY_ADC_AUTH, 'true');
      assert.equal(meta.env.AGY_LLM_GATEWAY_URL, undefined);
      assert.equal(meta.env.AGY_LLM_GATEWAY_API_KEY, undefined);
      continue;
    }
    assert.equal(meta.env.AGY_LLM_GATEWAY_API_KEY, 'AGV_FIXTURE_KEY');
    assert.equal(meta.env.AGY_LLM_GATEWAY_WIRE_PROTOCOL, protocol);
    assert.equal(meta.env.AGY_LLM_GATEWAY_MODELS, 'gemini-4-argon,gemini-3-flash-preview');
    assert.match(meta.env.AGY_LLM_GATEWAY_URL, /^http:\/\/127\.0\.0\.1:/);
    assert.equal(settings.env.AGY_LLM_GATEWAY_URL, 'https://agv.test/v1beta');
    previous = result.threadId || undefined; data = meta.env.ANTIGRAVITY_APP_DATA_DIR;
  }
});

test('AGV inherits host ADC quota settings with and without explicit Vertex selection', async t => {
  const root = await fixture(t), cwd = join(root, '.run/case/part-layering'), cli = join(root, 'fixture-cli');
  await mkdir(cwd, { recursive: true });
  await writeFile(cli, cliFixture, { mode: 0o700 });
  await writeFile(join(root, '.env'), 'GOOGLE_CLOUD_QUOTA_PROJECT=workflow-quota\n');
  for (const config of [{ AGY_ADC_AUTH: 'true' }, { agv_protocol: 'vertex' }]) {
    const settings = loadWorkflowEnvironment({ agv_path: cli, ANTIGRAVITY_GEMINI_DIR: join(root, 'empty-home'),
      GOOGLE_CLOUD_PROJECT: 'fixture-project', ...config }, root);
    await runCliTask({ name: 'agv', cwd, prompt: 'fixture' }, parseAgentModel('gemini-4-argon-high', 'fixture'), settings,
      { cwd, logDirectory: join(cwd, 'agents') }, new AbortController().signal);
    const { env, loading } = JSON.parse(await readFile(join(cwd, 'workspace', 'fixture.json'), 'utf8'));
    assert.deepEqual(loading, { layering: { tools: { video_view: { eager: true }, report_blocker: { eager: true } } } });
    assert.equal(env.AGY_ADC_AUTH, 'true');
    assert.equal(env.GOOGLE_CLOUD_QUOTA_PROJECT, process.env.GOOGLE_CLOUD_QUOTA_PROJECT);
  }
});

test('explicit Claude Messages connection rejects native cloud routes while inherited routes remain supported', async t => {
  const root = await fixture(t), cwd = join(root, '.run/case/shadow'), cli = join(root, 'fixture-cli');
  await mkdir(cwd, { recursive: true }); await writeFile(cli, cliFixture, { mode: 0o700 });
  for (const mode of ['BEDROCK', 'VERTEX', 'FOUNDRY']) {
    const inherited = loadWorkflowEnvironment({ claude_path: cli, [`CLAUDE_CODE_USE_${mode}`]: '1' }, root);
    const task = { name: mode, cwd, prompt: 'fixture' }, model = parseAgentModel('claude-sonnet-5-5-high', 'fixture'), options = { cwd };
    assert.equal((await runCliTask(task, model, inherited, options, new AbortController().signal)).text, 'done');
    const explicit = loadWorkflowEnvironment({ claude_path: cli, [`CLAUDE_CODE_USE_${mode}`]: '1', claude_api_key: 'fixture' }, root);
    await assert.rejects(runCliTask(task, model, explicit, options, new AbortController().signal), Error);
  }
});

test('configuration report shows unified sources, model lists and credential presence without key values', async t => {
  const root = await fixture(t);
  const report = configurationReport({ codex_api_key: 'CODEX_SECRET', codex_models: 'gpt-6.1-sol',
    claude_api_key: 'CLAUDE_SECRET', agv_api_key: 'AGV_SECRET', agv_base_url: 'https://agv.test/v1beta',
    agv_models: 'gemini-4-argon', ANTHROPIC_AUTH_TOKEN: 'TOKEN_SECRET' }, root);
  assert.equal(report.providers.codex.credentialsConfigured, true);
  assert.equal(report.providers.codex.sources.apiKey, 'codex_api_key');
  assert.deepEqual(report.providers.codex.models, ['gpt-*','gpt-6.1-sol']);
  assert.equal(report.providers.agv.protocol, 'genai');
  assert.equal(report.providers.agv.baseUrl, 'https://agv.test/v1beta');
  assert.doesNotMatch(JSON.stringify(report), /CODEX_SECRET|CLAUDE_SECRET|AGV_SECRET|TOKEN_SECRET/);
});
