import { createVideoViewTool } from '../tools/video_view/index.ts';
import { loadWorkflowEnvironment, workflowCodexOptions, type WorkflowEnvironment } from '../harness/environment.ts';
import { agentCallError, codexContentFilterInfo, formatAgentError } from '../harness/diagnostics.ts';
import { errorDetails, errorMessage } from '../agents/errors.ts';
import { workflowsDirectory } from '../paths.ts';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { basename, isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { AgentLog } from '../harness/agent-log.ts';
import { AgentCallError } from '../agents/runtime.ts';
import { systemTurn, AgentBlocked } from '../agents/system-tools.ts';
import { type AgentOptions, type AgentSession, type AgentTask, type GeneratedImage } from '../agents/dispatcher.ts';
import type { FunctionTool, ToolResult } from '../harness/function-tools.ts';
import { validateProviderModel } from '../agents/providers.ts';
import { prepareWorkspace, workspacePrompt, workspaceTools } from '../agents/workspace.ts';
import { fromTaskPath, imagePath, toTaskPath, toTaskPathReal } from '../task-paths.ts';
import { validateImageSelection } from '../agents/images.ts';
import { agentImageGeneration } from '../agent-knowledge.ts';
import { sessionStore, resolveSession, type StoredSession } from '../agents/session-data.ts';
import { codexSessionEnvironment, isAppSetting, prepareCodexWorkspace, productionCodexConfig, verifyCodexSubscriptionProvider } from './session-data.ts';
import { agentShellEnvironment } from '../agents/shell-environment.ts';
import { catalogConfigArgs, resolveCatalog, flattenConfig } from './catalog.ts';

import { codexGatewayPlan, connectCodexGateway } from './transport.ts';

// Only the protocol subset used by the managed, pinned Codex build is maintained.
type Message = { id?: number | string; method?: string; params?: Record<string, any>;
  result?: Record<string, any>; error?: { code: number; message: string; data?: unknown } };

export function appServerCommand(override?: string): { command: string; args: string[] } {
  if (!override) throw new Error('Codex 官方运行时尚未准备');
  return { command: override, args: ['app-server'] };
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const cancellation = Promise.withResolvers<T>();
  const abort = () => cancellation.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try { return await Promise.race([operation, cancellation.promise]); }
  finally { signal.removeEventListener('abort', abort); }
}

function dynamicTool({ name, description, inputSchema }: FunctionTool) {
  return { type: 'function', name, description, inputSchema };
}

const initialization = {
  clientInfo: { name: 'part_layering', title: 'Part Layering', version: '0.1.0' },
  capabilities: { experimentalApi: true },
};

async function requireChatGPTLogin(request: (method: string, params: Record<string, unknown>) => Promise<Record<string, any>>,
  signal: AbortSignal) {
  let type: string | undefined;
  try {
    const result = await abortable(request('account/read', { refreshToken: false }), AbortSignal.any([signal, AbortSignal.timeout(15000)]));
    type = result.account?.type;
  } catch {
    signal.throwIfAborted();
    throw agentCallError('不能验证当前 Codex 的 ChatGPT 账号登录', '原生生图未启动', 'invalidOutput');
  }
  if (type !== 'chatgpt') throw agentCallError('请在当前 Codex profile 使用 ChatGPT 账号登录，不能使用 API Key。', '原生生图未启动', 'invalidOutput');
}

// Check the same isolated profile before other workflow steps start. No model
// thread is opened, and account responses never enter the task log.
export async function preflightCodexLogin(settings: WorkflowEnvironment) {
  const options = workflowCodexOptions(settings);
  const command = appServerCommand(options.codexPathOverride);
  const scratch = await mkdtemp(join(tmpdir(), 'astra-codex-login-'));
  try {
    const env = await codexSessionEnvironment(scratch, options.env!);
    await prepareCodexWorkspace(scratch);
    const signal = AbortSignal.timeout(15000);
    const child = spawn(command.command, [...command.args, ...catalogConfigArgs(options)], {
      cwd: scratch, env, stdio: ['pipe', 'pipe', 'ignore'], signal, killSignal: 'SIGKILL',
    });
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    const lines = createInterface({ input: child.stdout });
    const failure = Promise.withResolvers<never>();
    for (const stream of [child, child.stdin, child.stdout]) stream.once('error', failure.reject);
    const replies = lines[Symbol.asyncIterator]();
    let sequence = 0;
    const request = async (method: string, params: Record<string, unknown>) => {
      const id = ++sequence;
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      while (true) {
        const line = await Promise.race([replies.next(), failure.promise]);
        if (line.done) throw new Error('Codex 登录状态检查提前结束。');
        let response: Message;
        try { response = JSON.parse(line.value); }
        catch { throw new Error('Codex 登录状态检查返回无效响应。'); }
        if (response.id !== id || response.method) continue;
        if (!response.result || response.error) throw new Error('Codex 登录状态检查失败。');
        return response.result;
      }
    };
    try {
      await request('initialize', initialization);
      child.stdin.write('{"method":"initialized","params":{}}\n');
      await requireChatGPTLogin(request, signal);
    } finally {
      lines.close();
      child.stdin.end();
      if (child.exitCode === null) child.kill('SIGKILL');
      await closed;
    }
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 3 }); }
}

// Each section creates one workflow environment. Share even an in-flight
// lookup between its sessions, without saving the decision to the task.
type VideoViewer = 'native' | 'local' | 'unknown';
const videoViewers = new WeakMap<WorkflowEnvironment, Promise<VideoViewer>>();

function installedVideoViewer(result?: Record<string, unknown>): VideoViewer {
  const apps = result?.apps;
  if (!Array.isArray(apps) || apps.some(app => typeof app?.id !== 'string')) return 'unknown';
  const app = apps.find(item => item.id === 'connector_openai_video_tool');
  if (!app || app.enabled === false || app.callable === false) return 'local';
  return app.enabled === true && app.callable === true ? 'native' : 'unknown';
}

export function createFunctionToolSession(options: AgentOptions, resumeThreadId?: string): AgentSession {
  const environment = options.environment ?? loadWorkflowEnvironment(options.env);
  options = { ...options, ...workflowCodexOptions(environment, options) };
  const selectedModel = options.selectedModel ?? environment.unscopedModel;
  let child: ReturnType<typeof spawn> | undefined;
  let lines: ReturnType<typeof createInterface> | undefined;
  let reader: Promise<void> | undefined;
  let threadId: string | undefined, cwd: string | undefined, toolDefinitions: string | undefined;
  let imageGeneration: boolean | undefined;
  let nextId = 0, closed = false, busy = false, stderr = '';
  let activeTurnId: string | undefined;
  let startRequestId: number | undefined;
  let accountReadId: number | undefined, videoInventoryId: number | undefined;
  let localVideo: FunctionTool | undefined;
  let startEvents: Message[] = [];
  const endedTurns = new Set<string>();
  const turnEndWaiters = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  let failure: { error: unknown } | undefined;
  const closing = new AbortController();
  let gateway: Awaited<ReturnType<typeof connectCodexGateway>> | undefined;
  const transportEnded = new AbortController();
  const pending = new Map<number | string, ReturnType<typeof Promise.withResolvers<Record<string, any>>>>();
  const exited = Promise.withResolvers<void>();
  let current: {
    task: AgentTask; log: AgentLog; signal: AbortSignal; turnId?: string;
    completion: ReturnType<typeof Promise.withResolvers<void>>;
    tools: Map<string, NonNullable<AgentTask['tools']>[number]>;
    done: boolean; finalResponse: string; usage: unknown; images: GeneratedImage[]; errors: unknown[];
    // Tool calls and other work items this turn completed; messages and reasoning are not work.
    progress: number;
  } | undefined;

  const fail = (error: unknown) => {
    failure ??= { error };
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    current?.completion.reject(error);
  };
  const checkFailure = () => { if (failure) throw failure.error; };
  const emit = async (event: Parameters<NonNullable<AgentOptions['onEvent']>>[0]) => {
    try { await options.onEvent?.(event); }
    catch (error) { throw new AgentCallError(errorMessage(error, String(error)), 'localError', { cause: error }); }
  };
  const failTurn = (error: unknown) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    if (current) { current.done = true; current.completion.reject(error); }
  };
  const send = async (message: Message) => {
    if (closed) return;
    const logged = ['thread/start', 'thread/resume'].includes(message.method ?? '')
      ? { ...message, params: { ...message.params, config: '[运行配置已省略；不记录凭据]' } } : message;
    await current?.log.recordProtocol(logged, 'out');
    if (closed) return;
    if (!child || child.stdin!.destroyed || child.stdin!.writableEnded) throw new Error('App Server 输入流已关闭');
    if (!child.stdin!.write(JSON.stringify(message) + '\n')) await once(child.stdin!, 'drain');
  };
  const request = (method: string, params: Record<string, unknown>) => {
    const id = ++nextId;
    const waiter = Promise.withResolvers<Record<string, any>>();
    pending.set(id, waiter);
    if (method === 'turn/start') { startRequestId = id; startEvents = []; }
    if (method === 'account/read') accountReadId = id;
    if (method === 'app/installed') videoInventoryId = id;
    void send({ id, method, params }).catch(fail);
    return waiter.promise;
  };

  const rememberActiveTurn = (thread: Record<string, any> | undefined) => {
    const turn = thread?.turns?.findLast((turn: any) => turn.status === 'inProgress');
    if (typeof turn?.id === 'string' && !endedTurns.has(turn.id)) activeTurnId = turn.id;
  };
  // The interrupt RPC only acknowledges the request. Wait for the terminal event
  // before submitting our input, and bound the wait if the old turn is stuck.
  async function interruptActiveTurn(signal: AbortSignal, refresh = false): Promise<boolean> {
    const waiting = AbortSignal.any([signal, transportEnded.signal, AbortSignal.timeout(30_000)]);
    if (refresh) rememberActiveTurn((await abortable(request('thread/read', { threadId, includeTurns: true }), waiting)).thread);
    const id = activeTurnId;
    if (!id) return false;
    const ended = Promise.withResolvers<void>();
    turnEndWaiters.set(id, ended);
    try {
      try { await abortable(request('turn/interrupt', { threadId, turnId: id }), waiting); }
      catch (error) { if (!endedTurns.has(id)) throw error; }
      if (!endedTurns.has(id)) await abortable(ended.promise, waiting);
      return true;
    } finally { turnEndWaiters.delete(id); }
  }
  const schemaMismatch = (error: unknown) => error instanceof AgentCallError &&
    (error.details as { code?: number } | undefined)?.code === -32603 &&
    /\bActiveTurnOutputSchemaMismatch\b/.test(error.message);
  const protocolFailure = (cause: unknown) => new AgentCallError(
    'Codex 活动回合未能恢复到可提交状态', 'sessionProtocol', { cause });

  async function dispatch(message: Message, trackLifecycle = true): Promise<void> {
    const sameThread = !message.params?.threadId || message.params.threadId === (threadId ?? resumeThreadId);
    if (trackLifecycle && sameThread && message.method === 'turn/started' && typeof message.params?.turn?.id === 'string') {
      activeTurnId = message.params.turn.id;
    } else if (trackLifecycle && sameThread && message.method === 'turn/completed' && typeof message.params?.turn?.id === 'string') {
      const id = message.params.turn.id;
      endedTurns.add(id);
      if (activeTurnId === id) activeTurnId = undefined;
      turnEndWaiters.get(id)?.resolve();
    }
    // Events can precede the reply that identifies our turn.
    if (startRequestId !== undefined && message.method &&
        ['item/tool/call', 'item/completed', 'turn/completed', 'thread/tokenUsage/updated', 'error'].includes(message.method)) {
      startEvents.push(message);
      return;
    }
    // A missing identity cannot safely be attributed to the current turn.
    // Completion uses the nested turn.id; other turn-scoped events use turnId.
    const turnScoped = ['item/tool/call', 'item/completed', 'turn/completed', 'thread/tokenUsage/updated', 'error'].includes(message.method ?? '');
    const eventTurnId = message.method === 'turn/completed' ? message.params?.turn?.id : message.params?.turnId;
    if (sameThread && current?.turnId && turnScoped && (typeof eventTurnId !== 'string' || !eventTurnId.trim())) {
      const reason = 'Codex App Server 的 ' + message.method + ' 缺少有效回合 ID';
      if (message.method === 'item/tool/call' && message.id !== undefined) {
        await send({ id: message.id, result: { success: false, contentItems: [{ type: 'inputText', text: reason }] } });
      }
      failTurn(new AgentCallError(reason, 'localError'));
      child?.kill();
      return;
    }
    // Resumed/automatic turns must not run this task's tools or finish it.
    const ownTurn = sameThread && !!current?.turnId && eventTurnId === current.turnId;
    if (message.method && message.id !== undefined) {
      if (message.method !== 'item/tool/call') {
        await send({ id: message.id, error: { code: -32601, message: `未注册的请求：${message.method}` } });
        return;
      }
      const params = message.params;
      let result: ToolResult;
      try {
        if (!busy || !current || current.done || !ownTurn) throw new Error('当前没有可调用工具的回合');
        current.signal.throwIfAborted();
        if (!params || params.threadId !== threadId || (params.namespace != null && params.namespace !== 'functions')) {
          throw new Error('工具请求不属于当前会话或注册命名空间');
        }
        const tool = current.tools.get(params.tool);
        if (!tool) throw new Error(`未注册的工具：${params.tool}`);
        const signal = AbortSignal.any([current.signal, transportEnded.signal]);
        current.progress++;
        result = await abortable(tool.execute(params.arguments, signal), signal);
      } catch (error) {
        result = { success: false, contentItems: [{ type: 'inputText',
          text: error instanceof Error ? error.message : String(error) }] };
      }
      if (result.success && result.savedImagePath && params?.tool === 'imagegen' && current) {
        const turn = current;
        const savedPath = result.savedImagePath;
        if (!turn.images.some(image => image.savedPath === savedPath)) {
          turn.images.push({ savedPath });
          try { await turn.task.onImageSaved?.({ savedPath }); }
          catch (error) { failTurn(agentCallError(error, '保存生图产物失败', 'localError')); return; }
        }
      }
      await send({ id: message.id, result: { success: result.success, contentItems: result.contentItems } });
    } else if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      if (waiter) {
        if (message.id === startRequestId) {
          startRequestId = undefined;
          const id = message.result?.turn?.id;
          const invalid = !message.error && (typeof id !== 'string' || !id.trim());
          if (!message.error && !invalid && current) current.turnId = id;
          const buffered = startEvents; startEvents = [];
          for (const event of buffered) await dispatch(event, false);
          if (invalid) {
            pending.delete(message.id);
            waiter.reject(new AgentCallError('Codex App Server 的 turn/start 返回缺少有效 turn.id', 'localError'));
            child?.kill();
            return;
          }
        }
        pending.delete(message.id);
        if (message.error) waiter.reject(agentCallError(message.error, 'App Server RPC 调用失败'));
        else waiter.resolve(message.result ?? {});
      }
    } else if (message.method === 'item/completed' && current && ownTurn) {
      const item = message.params?.item;
      if (item?.type && !['userMessage', 'agentMessage', 'reasoning'].includes(item.type)) current.progress++;
      if (item?.type === 'agentMessage') {
        current.finalResponse = item.text;
        await emit({ type: 'item.completed', item: { type: 'agent_message', id: item.id || 'message', text: item.text } });
      }
      else if (item?.type === 'imageGeneration' && current.task.imageGeneration && item.status === 'completed' &&
          typeof item.savedPath === 'string' && item.savedPath.trim()) {
        // Codex saves native images under its cwd and reports absolute paths; anything else is a protocol change.
        let savedPath: string;
        try { savedPath = imagePath(item.savedPath, 'Codex 原生生图 savedPath'); }
        catch (error) { failTurn(agentCallError(error, '原生生图返回了无效路径', 'invalidOutput')); return; }
        const turn = current;
        if (!turn.images.some(image => image.savedPath === savedPath)) {
          const image = { savedPath };
          try { await turn.task.onImageSaved?.(image); }
          catch (error) { failTurn(agentCallError(error, '保存生图产物失败', 'localError')); return; }
          turn.images.push(image);
        }
      }
    } else if (message.method === 'thread/tokenUsage/updated' && current && ownTurn) {
      current.usage = message.params?.tokenUsage;
    } else if (message.method === 'turn/completed' && current && ownTurn) {
      const turn = message.params?.turn;
      if (turn?.status !== 'completed') {
        // A failed turn without a code is still a channel failure, unlike a local error.
        failTurn(agentCallError(turn?.error, `回合状态：${turn?.status}`, codexContentFilterInfo(turn?.error) ?? turn?.error?.codexErrorInfo ?? 'turnFailed'));
      }
      else { current.done = true; current.completion.resolve(); }
    } else if (message.method === 'error' && current && ownTurn) {
      current.errors.push(errorDetails(message.params));
      // Treat structured content_filter as terminal for this turn even when willRetry is true.
      // The retry would resend the same image, so let the caller replace it before any retry continues.
      const filtered = codexContentFilterInfo(message.params?.error);
      if (filtered) failTurn(agentCallError(message.params?.error, '图片被内容策略拦截', filtered));
    }
  }

  async function needsLocalVideo(signal: AbortSignal) {
    const cached = videoViewers.get(environment);
    const check = cached ?? request('app/installed', { forceRefresh: true })
      .then(installedVideoViewer, () => 'unknown' as const);
    if (!cached) videoViewers.set(environment, check);
    const viewer = await abortable(check, signal);
    if (!cached && viewer === 'local') options.progress?.('Codex 未提供原生视频查看工具，当前流程使用本地 FFmpeg 抽帧。');
    if (!cached && viewer === 'unknown') options.progress?.('未能确认 Codex 视频工具状态，保留原生配置并继续制作。');
    return viewer === 'local';
  }

  async function start(threadOptions: { config: Record<string, unknown>; dynamicTools: ReturnType<typeof dynamicTool>[] }) {
    const executable = appServerCommand(options.codexPathOverride);
    const paths = await prepareWorkspace(current!.task, options.cwd ?? workflowsDirectory);
    await prepareCodexWorkspace(paths.workspace);
    const sessions = sessionStore(paths, options.logDirectory), root = sessions.root;
    const saved = await sessions.lookup(resumeThreadId);
    let previous: StoredSession | undefined;
    if (saved?.harness === 'codex') try { previous = await resolveSession(root, paths.root, saved); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (paths.session) throw new AgentCallError('原 Codex 会话目录已不存在', 'unavailableSession');
    }
    const directory = previous?.data ?? sessions.data(current!.log.directory);
    const profile = options.env ?? process.env;
    const sessionEnv = await codexSessionEnvironment(directory, profile);
    const env = await agentShellEnvironment(sessionEnv);
    if (options.apiKey) env.CODEX_API_KEY = options.apiKey;
    const task = current!.task;
    const subscriptionRequired = task.imageGeneration && task.step && environment.stepImages[task.step] === 'codex-native';
    if (subscriptionRequired) {
      if (options.baseUrl) throw agentCallError('codex-native 不使用自定义 Codex base URL', '生图路线不匹配', 'invalidOutput');
      await verifyCodexSubscriptionProvider(env, profile, flattenConfig(options.config ?? {}), options.configOverrides)
        .catch(error => { throw agentCallError(error, '生图路线不匹配', 'invalidOutput'); });
    }
    const plan = await codexGatewayPlan(environment, options, profile);
    const catalog = await resolveCatalog(executable, options, env, paths.root, current!.log.directory);
    const configArgs = catalogConfigArgs(options);
    if (plan) {
      gateway = await connectCodexGateway(plan, directory, env, AbortSignal.any([closing.signal, transportEnded.signal]),
        async event => { await current?.log.recordProtocol(event); });
      for (const [key, value] of Object.entries(gateway.config)) configArgs.push('-c', key + '=' + JSON.stringify(value));
      Object.assign(threadOptions.config, gateway.config);
    }
    current!.signal.throwIfAborted();
    const args = [...executable.args, ...configArgs, '-c', `model_catalog_json=${JSON.stringify(catalog)}`];
    // app/installed reports whether ANY permitted tool is callable. Count
    // only video_view here. thread/start applies the full production config.
    const provideVideo = !current!.tools.has('video_view');
    if (provideVideo && !resumeThreadId && !videoViewers.has(environment)) {
      args.push('-c', 'apps.connector_openai_video_tool.tools.get_metadata.enabled=false');
    }
    try { child = spawn(executable.command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { throw agentCallError(error, '无法启动 Codex App Server', 'localError'); }
    child.once('error', error => fail(agentCallError(error, '无法启动 Codex App Server', 'localError')));
    // Process exit does not require inherited stdout/stderr handles to close.
    child.once('exit', () => exited.resolve());
    child.once('close', (code, exitSignal) => {
      exited.resolve();
      const error = new Error(`Codex App Server 提前退出（${exitSignal ?? code}）：${stderr}`);
      transportEnded.abort(error);
      // stdout can already be buffered while the reader awaits log writes.
      // Drain its notifications before rejecting the turn and clearing state.
      void (reader ?? Promise.resolve()).then(() => { if (!closed) fail(error); });
    });
    // Windows can report ENOTCONN on any pipe while spawning. Route stream
    // errors through session recovery instead of an unhandled process error.
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream?.on('error', error => { if (!closed) fail(error); });
    }
    child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-16_000); });
    lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    reader = (async () => {
      for await (const line of lines!) {
        const message = JSON.parse(line) as Message;
        // Server requests and client requests have independent ID sequences.
        const recorded = message.method || message.id === undefined ? message
          : message.id === accountReadId ? { id: message.id, result: { accountType: message.result?.account?.type ?? null } }
          : message.id === videoInventoryId ? { id: message.id, result: { videoViewer: installedVideoViewer(message.result) } }
          : message;
        const description = await current?.log.recordProtocol(recorded);
        if (description && current) options.progress?.(`[${current.task.name}] ${description}`);
        await dispatch(message);
        // error(willRetry=true/false) 都是通知。等 turn/completed 的终态后才决定恢复，
        // 不能在 CLI 仍重连或正在结束旧 turn 时启动另一个 turn。
      }
      if (!closed) fail(new Error('Codex App Server 事件流结束'));
    })().catch(fail);
    await request('initialize', initialization);
    await send({ method: 'initialized', params: {} });
    if (subscriptionRequired) await requireChatGPTLogin(request, AbortSignal.any([current!.signal, transportEnded.signal]));
    const startup = AbortSignal.any([current!.signal, transportEnded.signal]);
    // Codex fixes dynamic tool declarations at thread/start. On resume, it
    // dispatches a local video call only if that thread already declared it.
    if (provideVideo && (resumeThreadId || await needsLocalVideo(startup))) {
      [localVideo] = workspaceTools([createVideoViewTool()], paths);
      if (!resumeThreadId) threadOptions.dynamicTools.push(dynamicTool(localVideo));
    }
    startup.throwIfAborted();
    const started = await request(resumeThreadId ? 'thread/resume' : 'thread/start',
      resumeThreadId ? { ...threadOptions, threadId: resumeThreadId, ...(previous?.rollout ? { path: previous.rollout } : {}) } : threadOptions);
    threadId = started.thread?.id;
    if (typeof threadId !== 'string') throw new Error('App Server 未返回会话 ID');
    const threadPath = typeof started.thread?.path === 'string' ? started.thread.path : previous?.rollout;
    const historyPath = threadPath && await toTaskPathReal(paths.root, threadPath);
    const rel = historyPath && relative(directory, fromTaskPath(paths.root, historyPath));
    const rollout = rel && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel) ? historyPath : undefined;
    await sessions.save(threadId, { harness: 'codex', data: toTaskPath(paths.root, directory), workspace: toTaskPath(paths.root, cwd!),
      ...(rollout ? { rollout } : {}) });
    rememberActiveTurn(started.thread);
    if (resumeThreadId) {
      try { await interruptActiveTurn(current!.signal, !activeTurnId && started.thread?.status?.type === 'active'); }
      catch (error) { current!.signal.throwIfAborted(); throw protocolFailure(error); }
    }
    await emit({ type: 'thread.started', thread_id: threadId });
  }

  return {
    async run(task, externalSignal) {
      validateProviderModel(environment.providers, { ...selectedModel, harness: 'codex' }, task.step ?? task.name);
      if (closed) throw new Error('会话已关闭');
      if (busy) throw new Error('同一会话不能并发运行');
      checkFailure();
      const paths = await prepareWorkspace(task, options.cwd ?? workflowsDirectory);
      const permittedImages = task.step ? agentImageGeneration(task.step) : task.imageGeneration === true;
      const control = systemTurn(task, paths);
      const tools = workspaceTools(control.tools.filter(tool => permittedImages || tool.name !== 'imagegen'), paths);
      const byName = new Map(tools.map(tool => [tool.name, tool]));
      if (byName.size !== tools.length || tools.some(tool => !/^[a-zA-Z0-9_-]+$/.test(tool.name))) {
        throw new Error('function tool 名称无效或重复');
      }
      const workingDirectory = paths.workspace;
      const definitions = tools.map(dynamicTool);
      // Named workflow steps must declare image capability. A caller or global
      // Codex config cannot enable native imagegen for a manual drawing step.
      const enableImageGeneration = permittedImages && task.imageGeneration === true;
      if (enableImageGeneration && task.step && environment.stepImages[task.step] === 'codex-native') {
        validateImageSelection(environment, task.step, { harness: 'codex', model: selectedModel.model });
      }
      if (threadId && (cwd !== workingDirectory || imageGeneration !== enableImageGeneration ||
          toolDefinitions !== JSON.stringify(definitions))) {
        throw new Error('延续会话不能改变工作目录、工具定义或生图开关');
      }
      cwd = workingDirectory; toolDefinitions = JSON.stringify(definitions);
      imageGeneration = enableImageGeneration;
      busy = true;
      const timeoutMs = task.timeoutMs;
      const signal = AbortSignal.any([closing.signal, ...(externalSignal ? [externalSignal]
        : timeoutMs === undefined ? [] : [AbortSignal.timeout(timeoutMs)])]);
      const overrides = Object.fromEntries(Object.entries(flattenConfig(options.config ?? {})).filter(([key]) => !isAppSetting(key)));
      const threadOptions = {
        // No sandbox for now: paths are managed by the prompt and tools, not by write limits.
        model: selectedModel.model, cwd, sandbox: 'danger-full-access', approvalPolicy: 'never',
        // Normalize user dotted/nested keys before applying workflow overrides;
        // otherwise a dotted features.image_generation=true may win by key order.
        config: flattenConfig({ ...overrides, ...productionCodexConfig, model_reasoning_effort: selectedModel.effort, web_search: 'disabled',
          ...(options.baseUrl ? { openai_base_url: options.baseUrl } : {}),
          features: { image_generation: imageGeneration, shell_tool: true, unified_exec: true, multi_agent: false } }),
        dynamicTools: definitions,
      };
      const input: Record<string, unknown>[] = [{ type: 'text', text: workspacePrompt(task.prompt, paths), text_elements: [] }];
      const log = await AgentLog.create(sessionStore(paths, options.logDirectory).requests, task.name, {
        workspace: paths.workspace, outputDirectory: paths.outputDirectory,
        transport: 'app-server', task: { ...task, tools: definitions, timeoutMs: timeoutMs ?? null }, input,
        prompt: input.filter(item => item.type === 'text').map(item => item.text).join('\n\n'),
        sessionThreadId: threadId ?? null,
        threadOptions: { ...threadOptions, config: undefined, modelReasoningEffort: selectedModel.effort },
      }, paths.root);
      await task.onRequest?.(basename(log.directory));
      control.bind(log.directory);
      const completion = Promise.withResolvers<void>();
      void completion.promise.catch(() => {});
      current = { task, log, signal, completion, tools: byName, done: false, finalResponse: '', usage: null, images: [], errors: [], progress: 0 };
      const state = current;
      options.progress?.(`开始：${task.name}；原生 function tools${threadId ? `；沿用会话 ${threadId}` : ''}；记录：${log.directory}`);
      const abort = () => {
        fail(signal.reason);
        child?.kill();
      };
      signal.addEventListener('abort', abort, { once: true });
      try {
        signal.throwIfAborted();
        if (!threadId) await start(threadOptions);
        // The CLI keeps the thread's declarations. Each turn has a fresh handler map.
        if (localVideo) byName.set(localVideo.name, localVideo);
        checkFailure();
        // The workflow owns turn scheduling, including resumed threads. goals:false
        // prevents native goal continuation racing this explicit schema-bound turn.
        const params = { threadId, input, effort: selectedModel.effort,
          ...(task.outputSchema ? { outputSchema: task.outputSchema } : {}) };
        try { await request('turn/start', params); }
        catch (error) {
          if (!schemaMismatch(error)) throw error;
          options.progress?.(`[${task.name}] Codex 自动续跑回合与输出格式冲突；中断后沿用原会话立即重试一次。`);
          try {
            if (!await interruptActiveTurn(signal, true)) throw error;
          } catch (cause) { signal.throwIfAborted(); throw protocolFailure(cause); }
          try { await request('turn/start', params); }
          catch (cause) { if (schemaMismatch(cause)) throw protocolFailure(cause); throw cause; }
        }
        // dispatch assigns the validated turn ID before releasing buffered events.
        await completion.promise;
        await control.finish();
        if (task.checkResult) {
          try { state.images = task.checkResult(state.finalResponse, state.images); }
          catch (error) { throw agentCallError(error, '产物校验失败', 'invalidOutput'); }
        }
        await log.finish({ status: 'completed', threadId, usage: state.usage, finalResponse: state.finalResponse, images: state.images });
        options.progress?.(`agent 回合结束：${task.name}`);
        return { text: state.finalResponse, images: state.images, threadId, logDirectory: log.directory };
      } catch (error) {
        let submitted;
        try { submitted = await control.finish(); } catch (decisionError) { error = decisionError; }
        if (submitted && !signal.aborted) {
          await log.finish({ status: 'completed', threadId, usage: state.usage, finalResponse: state.finalResponse, images: state.images });
          return { text: state.finalResponse, images: state.images, threadId, logDirectory: log.directory };
        }
        const message = errorMessage(error, String(error));
        const reported = error instanceof AgentCallError ? error : new AgentCallError(message, undefined, { cause: error });
        reported.details ??= errorDetails(error);
        if (state.errors.length) reported.details = { terminal: reported.details, notifications: state.errors };
        await log.finish({ status: reported instanceof AgentBlocked ? 'blocked' : 'failed', threadId, usage: state.usage, finalResponse: state.finalResponse,
          error: message, ...(error instanceof AgentCallError ? { errorInfo: error.info } : {}),
          errorDetails: reported.details,
          images: state.images, ...(stderr ? { stderr } : {}) });
        options.progress?.(`失败：${task.name}；${message}；记录：${log.directory}`);
        reported.logDirectory = log.directory;
        reported.threadId = threadId;
        reported.finalResponse = state.finalResponse;
        reported.progress = state.progress;
        reported.sessionBroken = !!failure || !threadId;
        reported.savedImagePaths = state.images.map(image => image.savedPath);
        options.progress?.(formatAgentError(reported));
        throw reported;
      } finally {
        signal.removeEventListener('abort', abort);
        busy = false;
        current = undefined;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      fail(new Error('会话已结束'));
      await gateway?.route.close();
      closing.abort(new Error('会话已结束'));
      if (!child) return;
      // EOF lets Codex finish its background bookkeeping before the existing
      // forced-exit deadline. Killing it immediately can orphan a Windows child
      // between CREATE_SUSPENDED and assignment/resume.
      child.stdin!.end();
      const killTimer = setTimeout(() => child?.kill('SIGKILL'), 1500);
      killTimer.unref();
      await exited.promise;
      clearTimeout(killTimer);
      lines?.close();
      // A descendant can retain pipe handles after Codex exits. They must not
      // hold up the completed turn or the next workflow phase.
      child.stdout?.destroy();
      child.stderr?.destroy();
      await reader;
    },
  };
}
