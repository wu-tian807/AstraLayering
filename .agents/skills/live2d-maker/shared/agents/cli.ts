import { createVideoViewTool } from '../tools/video_view/index.ts';
import { systemTurn, AgentBlocked } from './system-tools.ts';
import { knowledgeDirectory } from '../knowledge.ts';
import { agentImageGeneration } from '../agent-knowledge.ts';
import { freshPrompt } from '../harness/fresh-prompt.ts';
import { access, lstat, mkdir, readFile, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, delimiter } from 'node:path';
import spawn from 'cross-spawn';
import { stopCliProcess } from './process.ts';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { genaiGateway } from './agv-gateway.ts';
import { agyChatImages } from './agv-openai.ts';
import { applyAgvAdc, defaultAdcCredentialsFile } from './google-adc.ts';
import { modelGateway } from '../../patches/shared/gateway.ts';
import { VisualContext, imageBudget } from '../../patches/shared/visual-context.ts';
import { validateImageSelection } from './images.ts';
import { agyImageDelivery } from './agy-images.ts';
import { AgvTurn } from './agv-turn.ts';
import { createMcpBridge } from './mcp.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import { validateModelReasoningEffort, type AgentModel, type Harness } from './models.ts';
import type { AgentTask, AgentResult, AgentOptions, GeneratedImage } from './dispatcher.ts';
import { AgentCallError } from './runtime.ts';
import { agentCallError } from '../harness/diagnostics.ts';
import { errorDetails, errorMessage } from './errors.ts';
import { followNativeLog } from '../harness/native-log.ts';
import { AgentLog } from '../harness/agent-log.ts';
import { withNodePath } from '../process-environment.ts';
import { agentShellEnvironment } from './shell-environment.ts';
import { claudeProviderSettings, validateProviderModel } from './providers.ts';
import { prepareWorkspace, workspacePrompt, workspaceTools } from './workspace.ts';
import { toTaskPath } from '../task-paths.ts';
import { sessionStore, resolveSession, syncCredential } from './session-data.ts';

// AGV reports its Go transport timeouts only as text; these two exact forms are tagged where the CLI ends.
const agvTransportTimeout = /net\/http: timeout awaiting response headers|stream idle timeout \(\w+\): context deadline exceeded/;

// Agent CLIs run in their own process groups, so a signal to the worker's group misses them; a worker
// stopping on a signal exits before each call's abort can follow up, and ends them here instead.
const agentGroups = new Map<number, import('node:child_process').ChildProcess>();
export function signalAgentProcesses(signal: NodeJS.Signals) {
  for (const child of agentGroups.values()) stopCliProcess(child, signal === 'SIGKILL');
}

export async function cliExecutable(settings: Pick<WorkflowEnvironment, 'cliPaths' | 'env'>, harness: Harness): Promise<string> {
  const explicit = settings.cliPaths[harness];
  const name = harness === 'agv' ? 'agy' : harness;
  const candidates = explicit ? [explicit] : (settings.env.PATH ?? process.env.PATH ?? '').split(delimiter).filter(Boolean)
    .flatMap(directory => process.platform === 'win32' ? [join(directory, name + '.exe'), join(directory, name + '.cmd')] : [join(directory, name)]);
  for (const path of candidates) {
    let executable;
    try { await access(path, constants.X_OK); if (!(await stat(path)).isFile()) continue; executable = await realpath(path); }
    catch { continue; }
    if (harness === 'agv' && /(?:^|[\\/])\.runtime[\\/]agv[\\/]/i.test(executable)) {
      throw new Error('此路径指向旧的 AGV 补丁副本。请将 agv_path 指向已安装的原版 agy，或留空从 PATH 查找。');
    }
    return executable;
  }
  throw new Error(`所选步骤需要 ${harness} CLI，但没有可用的全局入口${explicit ? `：${explicit}` : ''}。工作流不会自动安装；请安装并登录，或设置 ${harness}_path / 改用已有模型。`);
}

// On macOS, agy reads subscription OAuth tokens from the user's Login Keychain via $HOME/Library/Keychains.
// Expose only Library/Keychains (not ~/Library) inside the isolated HOME when AGV uses inherited subscription login,
// and remove the symlink if the same session switches to Vertex ADC or an explicit gateway.
async function syncMacKeychains(targetHome: string, sourceHome?: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  const target = join(targetHome, 'Library', 'Keychains');
  const removeIfSymlink = async () => {
    try { if ((await lstat(target)).isSymbolicLink()) await rm(target, { force: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  };
  if (!sourceHome) { await removeIfSymlink(); return; }
  const source = resolve(sourceHome, 'Library', 'Keychains');
  let sourceIsDir = false;
  try { sourceIsDir = (await stat(source)).isDirectory(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (!sourceIsDir) { await removeIfSymlink(); return; }
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink()) {
      if (await readlink(target) === source) return;
      await rm(target, { force: true });
    } else return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await symlink(source, target, 'dir');
}

export async function verifyAgySubscriptionLogin(executable: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  signal.throwIfAborted();
  const check = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const child = spawn(executable, ['login', '--status'], { cwd, env, stdio: 'ignore', detached: process.platform !== 'win32' });
  const abort = () => stopCliProcess(child, true);
  check.addEventListener('abort', abort, { once: true });
  try {
    if (check.aborted) abort();
    const signedIn = await new Promise<boolean>(resolve => {
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
    });
    signal.throwIfAborted();
    if (!signedIn || check.aborted) throw agentCallError('当前 AGY 环境没有可验证的账号登录；请用原版 agy 登录。', '原生生图未启动', 'invalidOutput');
  } finally { check.removeEventListener('abort', abort); }
}

export async function runCliTask(task: AgentTask, model: AgentModel, settings: WorkflowEnvironment, options: AgentOptions,
  signal: AbortSignal, resumed?: string): Promise<AgentResult> {
  validateModelReasoningEffort(model, task.step ?? task.name);
  validateProviderModel(settings.providers, model, task.step ?? task.name);
  const agyNative = task.step && (!task.onlyTools || task.onlyTools.includes('imagegen')) &&
    agentImageGeneration(task.step) && settings.stepImages[task.step] === 'agy-native';
  if (agyNative && task.step) validateImageSelection(settings, task.step, model);
  const executable = await cliExecutable(settings, model.harness);
  const paths = await prepareWorkspace(task, options.cwd!);
  const sessions = sessionStore(paths, options.logDirectory), root = sessions.root;
  const control = systemTurn(task, paths);
  const tools = control.tools;
  if (!tools.some(t => t.name === 'video_view')) tools.push(createVideoViewTool());
  task = { ...task, tools: workspaceTools(tools.filter(tool =>
    tool.name !== 'imagegen' || !task.step || agentImageGeneration(task.step)), paths) };
  const log = await AgentLog.create(sessions.requests, task.name, { task: { ...task, tools: task.tools?.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
    workspace: paths.workspace, outputDirectory: paths.outputDirectory,
    prompt: task.prompt, sessionThreadId: resumed || null, threadOptions: { model: model.model, modelReasoningEffort: model.effort, harness: model.harness } }, paths.root);
  await task.onRequest?.(basename(log.directory));
  control.bind(log.directory);
  let mcpServer: Awaited<ReturnType<typeof createMcpBridge>> | undefined;
  const requestedSession = resumed;
  let bridge: Awaited<ReturnType<typeof genaiGateway>>;
  let threadId = resumed, text = '', final: any, stderr = '';
  let processExitCode: number | null | undefined;
  let upstreamStatus: number | undefined;
  const eventErrors: unknown[] = [];
  let refusal: string | undefined;
  // Tool calls this turn made: Claude's tool_use items, AGV's tool steps.
  let toolCalls = 0;
  const images: GeneratedImage[] = [];
  const agvTurn = model.harness === 'agv' ? new AgvTurn() : undefined;
  try {
    let previous = await sessions.lookup(resumed);
    if (resumed && previous?.harness !== model.harness) {
      if (paths.session) throw new AgentCallError('原会话所属 CLI 已改变', 'unavailableSession');
      await options.onThreadReplacement?.(resumed, 'CLI 已改变或原会话记录不可用'); resumed = undefined;
      threadId = undefined;
      previous = undefined;
    }
    if (previous) try {
      previous = await resolveSession(root, paths.root, previous);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (paths.session) throw new AgentCallError('原 CLI 会话目录已不存在', 'unavailableSession');
      await options.onThreadReplacement?.(resumed!, '原 CLI 会话目录已不存在');
      resumed = undefined; threadId = undefined; previous = undefined;
    }
    const workspace = paths.workspace;
    // The CLI works in the step workspace; a resumed session keeps the directory it started in.
    const cwd = previous?.workspace || workspace;
    const data = previous?.harness === model.harness ? previous.data : sessions.data(log.directory);
    await mkdir(data, { recursive: true, mode: 0o700 });
    // Some CLI releases ignore their config-directory overrides for native history.
    // Give only the child a private home; the host environment and user config stay untouched.
    const env = { ...await agentShellEnvironment(withNodePath(settings.env)),
      HOME: join(data, 'home'), USERPROFILE: join(data, 'home'), TMPDIR: join(log.directory, 'tmp'),
      XDG_CONFIG_HOME: join(data, 'config'), XDG_DATA_HOME: join(data, 'data'), XDG_STATE_HOME: join(data, 'state'), XDG_CACHE_HOME: join(data, 'cache'),
      CLAUDE_CONFIG_DIR: join(data, 'claude'), CLAUDE_CODE_TMPDIR: join(log.directory, 'tmp'),
      ANTIGRAVITY_APP_DATA_DIR: join(data, 'home/.gemini/antigravity-cli'), JETSKI_APP_DATA_DIR: join(data, 'home/.gemini/antigravity-cli'),
      ANTIGRAVITY_GEMINI_DIR: join(data, 'home/.gemini'), GEMINI_DIR: join(data, 'home/.gemini'), AGY_LLM_GATEWAY_MODELS:settings.env.AGY_LLM_GATEWAY_MODELS||'',
    };
    const processEnv: NodeJS.ProcessEnv = env;
    if (model.harness === 'agv') {
      // Match Google's SDK: use the host's quota settings rather than a workflow .env override.
      Object.assign(env, { GOOGLE_CLOUD_QUOTA_PROJECT: process.env.GOOGLE_CLOUD_QUOTA_PROJECT });
      if (settings.agvAdc) applyAgvAdc(env, settings.agvAdc);
      else {
        env.AGY_LLM_GATEWAY_MODELS = [...new Set([...(env.AGY_LLM_GATEWAY_MODELS || '').split(',').filter(Boolean), model.model])].join(',');
        if (processEnv.AGY_ADC_AUTH?.trim().toLowerCase() === 'true' && !processEnv.GOOGLE_APPLICATION_CREDENTIALS?.trim()) {
          const adcFile = defaultAdcCredentialsFile(settings.env ?? process.env);
          if (adcFile) processEnv.GOOGLE_APPLICATION_CREDENTIALS = adcFile;
        }
      }
    }
    for (const path of [env.TMPDIR, env.CLAUDE_CONFIG_DIR, env.ANTIGRAVITY_APP_DATA_DIR, env.ANTIGRAVITY_GEMINI_DIR]) await mkdir(path, { recursive: true, mode: 0o700 });
    if (model.harness === 'claude') {
      await syncCredential(data, join(settings.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), '.credentials.json'), join(env.CLAUDE_CONFIG_DIR, '.credentials.json'));
    }
    if (model.harness === 'agv') {
      const nativeAdc = processEnv.AGY_ADC_AUTH?.trim().toLowerCase() === 'true';
      const usesGateway = !!(processEnv.AGY_LLM_GATEWAY_API_KEY?.trim() || processEnv.AGY_LLM_GATEWAY_URL?.trim());
      const hostHome = settings.env.HOME?.trim() || homedir();
      await syncMacKeychains(env.HOME, !settings.agvAdc && !nativeAdc && !usesGateway ? hostHome : undefined);
      if (!settings.agvAdc) {
        const sourceGemini = settings.env.ANTIGRAVITY_GEMINI_DIR || settings.env.GEMINI_DIR || join(hostHome, '.gemini');
        await syncCredential(data, join(sourceGemini, 'oauth_creds.json'), join(env.ANTIGRAVITY_GEMINI_DIR, 'oauth_creds.json'));
        await syncCredential(data, join(sourceGemini, 'google_accounts.json'), join(env.ANTIGRAVITY_GEMINI_DIR, 'google_accounts.json'));
        await syncCredential(data, join(settings.env.ANTIGRAVITY_APP_DATA_DIR || join(sourceGemini, 'antigravity-cli'), 'jetski_state.pbtxt'), join(env.ANTIGRAVITY_APP_DATA_DIR, 'jetski_state.pbtxt'));
      }
    }
    if (agyNative) {
      await verifyAgySubscriptionLogin(executable, cwd, processEnv, signal);
    }
    const authSettings = join(log.directory, 'auth-settings.json');
    let userSettings: any = {};
    try { if (model.harness === 'claude') userSettings = JSON.parse(await readFile(join(settings.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const inherited = { ...(userSettings.apiKeyHelper ? { apiKeyHelper: userSettings.apiKeyHelper } : {}),
      ...(model.harness === 'claude' ? claudeProviderSettings(settings.providers?.claude,model.model) : {}),
      env: Object.fromEntries(Object.entries(userSettings.env || {}).filter(([key]) => /^(ANTHROPIC_|CLAUDE_CODE_USE_|AWS_|AZURE_|GOOGLE_|VERTEX_)/.test(key))
        .map(([key, value]) => [key, settings.env[key] ?? value])) };
    if (model.harness === 'claude' && settings.providers?.claude.connection === 'unified') {
      delete inherited.apiKeyHelper;
      delete inherited.env.ANTHROPIC_AUTH_TOKEN;
    }
    if (model.harness === 'claude' && settings.providers?.claude.connection === 'unified') {
      const nativeEnv: NodeJS.ProcessEnv = { ...inherited.env, ...env };
      if (['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(key => /^(true|1)$/.test(String(nativeEnv[key])))) {
        throw new Error('统一 Claude 网关使用 Anthropic Messages，与当前启用的云平台路由不兼容；请清空统一连接配置以复用原路由，或关闭对应云平台设置。');
      }
    }
    const nativeImage = agyNative ? await agyImageDelivery(workspace, data, async image => {
        await task.onImageSaved?.(image);
        images.push(image);
      }) : undefined;
    const turnTools = [...task.tools || [], ...(nativeImage ? [nativeImage.tool] : [])];
    let mcpTools = turnTools;
    let genaiDeclaresTools = false;
    const budget = imageBudget(env, model.harness);
    const visual = new VisualContext({ directory: join(data, 'visual-context'), protocol: model.harness === 'agv' ? 'genai' : 'anthropic', budget,
      observe: async event => {
        await log.recordProtocol(event);
        if (event.phase !== 'prepared' || model.harness === 'claude') options.progress?.(`[${task.name}] 图片容量保护 ${event.phase}；${event.images} 张；${event.requestBytes} 字节${event.batchImages ? `；本批 ${event.batchImages} 张 / ${event.batchBytes ?? 0} 字节` : ''}`);
      } });
    if (model.harness === 'agv') {
      bridge = await genaiGateway(env, turnTools, root, signal,
        event => {
          // AGV reports upstream failures only as text; the gateway sees the real status. A later success clears it.
          if (event.phase === 'headers' && event.status) upstreamStatus = event.status >= 400 ? event.status : undefined;
          return log.recordProtocol(event).then(() => {});
        }, visual);
      genaiDeclaresTools = !!bridge;
      if (processEnv.AGY_LLM_GATEWAY_WIRE_PROTOCOL === 'openai' && processEnv.AGY_LLM_GATEWAY_URL) {
        const chatImages = agyChatImages(data);
        mcpTools = turnTools.map(chatImages.wrap);
        const key = processEnv.AGY_LLM_GATEWAY_API_KEY;
        bridge = await modelGateway(processEnv.AGY_LLM_GATEWAY_URL, chatImages, signal, text => key ? text.replaceAll(key, '[redacted]') : text);
      }
      if (bridge) Object.assign(env, { AGY_LLM_GATEWAY_URL: bridge.url });
    } else if (budget.images || budget.bytes || budget.deduplicate) {
      const nativeEnv: NodeJS.ProcessEnv = { ...inherited.env, ...env };
      if (['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(key => /^(true|1)$/.test(String(nativeEnv[key])))) {
        throw new Error('当前 Claude 原生云平台协议无法使用 Messages 图片容量保护；保护配置未被忽略，未启动模型。');
      }
      const upstream = nativeEnv.ANTHROPIC_BASE_URL?.trim() || settings.env.claude_base_url.trim();
      if (!upstream) throw new Error('Claude 图片容量保护需要 claude_base_url。');
      const secrets = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].map(key => nativeEnv[key]).filter((value): value is string => !!value);
      bridge = await modelGateway(upstream, visual, signal, text => secrets.reduce((value, secret) => value.replaceAll(String(secret), '[redacted]'), text));
      Object.assign(env, { ANTHROPIC_BASE_URL: bridge.url });
      inherited.env.ANTHROPIC_BASE_URL = bridge.url;
    }
    await writeFile(authSettings, JSON.stringify(inherited), { mode: 0o600 });
    // GenAI declares the tools itself. Its command helper still calls the same
    // local bridge, without advertising a second set of MCP tools to agy.
    mcpServer = await createMcpBridge(mcpTools, signal, event => log.recordProtocol(event));
    Object.assign(env, mcpServer.env, { LAYERING_BRIDGE_RESULTS: join(log.directory, 'bridge-results') });
    const mcpServers: Record<string, unknown> = {};
    if (model.harness === 'claude') {
      mcpServers.layering = { ...mcpServer.config, alwaysLoad: true };
    } else if (!genaiDeclaresTools) {
      const tools = Object.fromEntries(mcpTools.map(({ name }) => [name, { eager: true }]));
      mcpServers.layering = { ...mcpServer.config, tools };
    }
    const mcp = JSON.stringify({ mcpServers });
    const configPath = join(log.directory, 'mcp.json');
    await writeFile(configPath, mcp, { mode: 0o600 });
    await mkdir(join(env.GEMINI_DIR, 'config'), { recursive: true, mode: 0o700 });
    await writeFile(join(env.GEMINI_DIR, 'config/mcp_config.json'), mcp, { mode: 0o600 });
    // A --print run ends with its turn: nothing re-invokes a session that scheduled a wakeup, so the
    // CLI forces the structured result early and the step stops as unfinished.
    const args = model.harness === 'claude'
      ? ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model.model, '--effort', model.effort,
        '--strict-mcp-config', '--mcp-config', configPath, '--settings', authSettings, '--setting-sources', '', '--disable-slash-commands', '--dangerously-skip-permissions',
        '--disallowedTools', 'ScheduleWakeup,CronCreate,CronDelete,CronList', '--add-dir', paths.root]
      : ['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model.model, '--effort', model.effort,
        '--disable-slash-commands', '--dangerously-skip-permissions', '--log-file', join(env.TMPDIR, 'native.log'), '--add-dir', paths.root];
    if (resumed) args.push(model.harness === 'claude' ? '--resume' : '--conversation', resumed);
    // Reference images are paths in the prompt; the agent opens them itself.
    args.push('--add-dir', knowledgeDirectory());
    if (task.outputSchema) args.push('--json-schema', JSON.stringify(task.outputSchema));
    // agy requires an explicit empty --print value when prompts come from stdin.
    if (model.harness === 'agv') args.push('--print=');
    const reportId = async (id: string) => {
      if (!id || id === threadId) return;
      // AGV opens a new conversation when the one asked for is gone, so the old session is unavailable and gets replaced.
      if (threadId && threadId === resumed) {
        throw new AgentCallError(`原 session 不可用：CLI 未恢复 ${resumed}，返回了新的会话 ID ${id}`, 'unavailableSession');
      }
      if (threadId) throw new Error('CLI 返回了不同的原会话 ID');
      threadId = id; await sessions.save(id, { harness: model.harness, data: toTaskPath(paths.root, data), workspace: toTaskPath(paths.root, cwd) });
      await options.onEvent?.({ type: 'thread.started', thread_id: id });
    };
    // A CLI can reject --resume and exit without reading stdin. Finish disk I/O
    // before spawn so stdout cannot close before its reader is attached.
    const prompt = !resumed && requestedSession && (task.recoveryPrompt || task.resumeContext) ? freshPrompt(task) : task.prompt;
    const input: any[] = [{ type: 'text', text: workspacePrompt(prompt, paths) }];
    await log.sent(paths.root, input[0].text);
    options.progress?.(`开始：${task.name}；${model.harness} / ${model.model} / ${model.effort}；记录：${log.directory}`);
    signal.throwIfAborted();
    const child = spawn(executable, args, { cwd, env, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    if (child.pid) agentGroups.set(child.pid, child);
    let spawnError: Error | undefined;
    child.on('error', error => { spawnError = error; });
    let childClosed = false;
    const close = new Promise<number | null>(done => child.once('close', code => { childClosed = true; agentGroups.delete(child.pid!); done(code); }));
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      if (childClosed) return;
      stopCliProcess(child);
      if (!killTimer) { killTimer = setTimeout(() => {
        stopCliProcess(child, true);
      }, 5000); killTimer.unref(); }
    };
    const nativeLog = model.harness === 'agv' ? followNativeLog(join(env.TMPDIR, 'native.log'), log, message => { spawnError = new Error(message); abort(); }) : undefined;
    signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
    try {
      child.stderr!.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16000); });
      child.stdin!.on('error', error => { spawnError ||= error; });
      child.stdin!.end(JSON.stringify(model.harness === 'agv' ? { event: 'user', message: { role: 'user', content: input } } : { type: 'user', message: { role: 'user', content: input } }) + '\n');
      for await (const line of createInterface({ input: child.stdout!, crlfDelay: Infinity })) {
        if (!line.trim()) continue;
        let event: any; try { event = JSON.parse(line); } catch { await log.recordProtocol({ text: line }); continue; }
        await log.recordProtocol(event);
        if (event.type === 'error' || event.event === 'error') eventErrors.push(errorDetails(event));
        if (event.type === 'system' && /^model_refusal/.test(event.subtype ?? '')) refusal = event.api_refusal_category ?? 'unknown';
        const completedText = agvTurn?.record(event);
        const id = event.session_id || event.conversation_id || event.step_update?.conversation_id;
        if (id) await reportId(id);
        if (event.type === 'assistant') {
          for (const item of event.message?.content || []) if (item.type === 'tool_use') toolCalls++;
          for (const item of event.message?.content || []) if (item.type === 'text') {
            text = item.text; options.progress?.(`[${task.name}] 消息：${text}`);
            await options.onEvent?.({ type: 'item.completed', item: { type: 'agent_message', id: event.uuid || randomUUID(), text } });
          }
        }
        if (event.event === 'result' || event.type === 'result') { final = event.result && typeof event.result === 'object' ? event.result : event;
          await reportId(final.conversation_id || final.session_id || '');
          text = final.structured_output ? JSON.stringify(final.structured_output) : final.response || final.result || text;
        }
        if (completedText !== undefined) {
          text = completedText;
          options.progress?.(`[${task.name}] ${text}`);
          await options.onEvent?.({ type: 'item.completed', item: { type: 'agent_message', id: String(event.step_update.step_index), text } });
        }
      }
      const code = await close;
      processExitCode = code;
      await nativeLog?.close();
      if (spawnError) throw spawnError;
      signal.throwIfAborted();
      const recoveredError = code === 0 && final && agvTurn?.recoveredError(final, threadId);
      const successfulStatus = model.harness === 'agv' ? final?.status === 'SUCCESS' || recoveredError : final?.status !== 'ERROR';
      if (final?.stop_reason === 'refusal') refusal ??= final.stop_details?.category ?? 'unknown';
      if (code !== 0 || !final || final.is_error || !successfulStatus || final.stop_reason === 'refusal') {
        // Name the failure from structured signals: the API status Claude reports, the upstream status AGV's
        // response carried through our gateway, a CLI killed before any result, or one of AGV's two Go
        // transport timeouts, which it reports only as the terminal error string.
        const status = final?.api_error_status ?? (model.harness === 'agv' ? upstreamStatus : undefined);
        const info = refusal ? { refusal: { category: refusal, turns: final?.num_turns ?? null } }
          : typeof status === 'number' ? { apiError: { httpStatusCode: status, code: final?.api_error_code ?? null } }
          : code === null && !final ? 'processKilled'
          : model.harness === 'agv' && final?.status === 'ERROR' && agvTransportTimeout.test(final.error ?? '') ? 'transportTimeout'
          // Any other terminal failure the CLI reported: unknown, so it waits and retries unless the text or subtype says otherwise.
          : { cliFailed: { subtype: final?.subtype ?? null, cliStatus: final?.status ?? null, exitCode: code } };
        // Claude puts the upstream error ("API Error: …") in result and leaves stderr with an unrelated line.
        const reported = (final?.is_error || refusal) && typeof final?.result === 'string' && final.result.trim() ? final.result : undefined;
        const error = agentCallError(final?.error || final?.errors || reported || stderr || eventErrors, 'CLI 未返回成功终态', info);
        error.details = errorDetails({ error: final?.error, errors: final?.errors, events: eventErrors,
          stderr, processExitCode, cliStatus: final?.status, subtype: final?.subtype });
        throw error;
      }
      if (recoveredError) {
        if (!final.structured_output) text = agvTurn!.completedResponse!;
        await log.recordProtocol({ type: 'agv.turn.completed', outcomeSource: 'current_turn_steps',
          conversationStatus: final.status, earlierError: final.error, userStepIndex: agvTurn!.userStepIndex,
          recoveredErrorStepIndices: agvTurn!.recoveredErrorStepIndices, processExitCode: code });
        options.progress?.(`[${task.name}] 本轮最终已完成；此前错误与恢复过程已保留在记录中。`);
      }
      await options.onEvent?.({ type: 'item.completed', item: { type: 'agent_message', id: randomUUID(), text } });
      await control.finish();
      let delivered = images;
      if (nativeImage && task.checkResult) {
        try { delivered = task.checkResult(text, images); }
        catch (error) { throw agentCallError(error, 'AGY 未交付有效生图产物', 'invalidOutput'); }
      }
      await log.finish({ status: 'completed', threadId: threadId || null, usage: final.usage || null, finalResponse: text, images: delivered, processExitCode, cliStatus: final.status });
      return { text, images: delivered, threadId, logDirectory: log.directory };
    } finally { signal.removeEventListener('abort', abort); abort(); await close; if (killTimer) clearTimeout(killTimer); await nativeLog?.close(); }
  } catch (error) {
    let submitted;
    try { submitted = await control.finish(); } catch (decisionError) { error = decisionError; }
    if (submitted && !signal.aborted) {
      await log.finish({ status: 'completed', threadId, finalResponse: text, images, processExitCode });
      return { text, images, threadId, logDirectory: log.directory };
    }
    const reported = error instanceof AgentCallError ? error : new AgentCallError(errorMessage(error, String(error)), 'localError', { cause: error });
    reported.details ??= errorDetails(error);
    await log.finish({ status: reported instanceof AgentBlocked ? 'blocked' : 'failed', threadId: threadId || null, finalResponse: text, error: reported.message,
      errorDetails: reported.details, stderr, processExitCode, cliStatus: final?.status });
    reported.threadId = threadId; reported.finalResponse = text; reported.logDirectory = log.directory;
    // Claude counts an API turn per tool round, so more than one turn is progress even if the stream missed the calls.
    reported.progress = Math.max(toolCalls, agvTurn?.toolSteps ?? 0, typeof final?.num_turns === 'number' ? final.num_turns - 1 : 0);
    throw reported;
  } finally { await bridge?.close(); await mcpServer?.close(); }
}
