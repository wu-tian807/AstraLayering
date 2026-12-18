import { prepareCodexRuntime, loadWorkflowEnvironment, workflowCodexOptions, type WorkflowEnvironment } from '../harness/environment.ts';
import { workflowsDirectory } from '../paths.ts';
import type { CodexOptions } from '@openai/codex-sdk';
import { join } from 'node:path';
import { AgentLog } from '../harness/agent-log.ts';
import { AgentCallError, AgentRuntime, withAgentToolScope, retryDelays, interruptedTaskPrompt, recoverableAgentError, retryableAgentError, type AgentRetry, type RecoverableAgentError } from './runtime.ts';
import { createFunctionToolSession } from '../codex/tool-agent.ts';
import type { FunctionTool } from '../harness/function-tools.ts';
import { isContourImageStep, parseAgentModel, type AgentStep, type AgentModel } from './models.ts';
import { validateProviderModel } from './providers.ts';
import { runCliTask } from './cli.ts';
import { imageGenerationTool, imageGenerationToolName, validateImageSelection } from './images.ts';
import { randomUUID } from 'node:crypto';
import type { ThreadEvent } from '@openai/codex-sdk';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { executionPaths } from './workspace.ts';
import { freshPrompt } from '../harness/fresh-prompt.ts';
import { agentImageGeneration } from '../agent-knowledge.ts';
import { renderImageTool } from '../prompt-bindings.ts';
import { codexAuthenticationSource } from '../codex/session-data.ts';


export type AgentTask = {
  role?: 'review' | 'reviewed';
  assignment?: import('./assignments.ts').Assignment;
  onRequest?: (id: string) => Promise<void>;
  scope?: import('./system-tools.ts').RequestScope;
  feedback?: import('./system-tools.ts').ReviewSource;
  step?: AgentStep;
  name: string;
  prompt: string;
  recoveryPrompt?: string;
  // Original task text a follow-up turn is preceded by when its thread is new.
  resumeContext?: string;
  imageGeneration?: boolean;
  // A restricted round can narrow its step capabilities, never expand them.
  onlyTools?: readonly string[];
  onImageSaved?: (image: GeneratedImage) => Promise<void>;
  outputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  cwd?: string;
  outputDirectory?: string;
  tools?: FunctionTool[];
  // Off keeps a tool-less turn to the model and its image tool.
  shell?: boolean;
  // Checked by the Codex app-server turn before it counts as completed, so a
  // rejected reply is logged as failed; returns the turn's images.
  checkResult?: (text: string, images: GeneratedImage[]) => GeneratedImage[];
};

export type GeneratedImage = { savedPath: string };
export type AgentResult = {
  text: string; images: GeneratedImage[]; threadId?: string | null; logDirectory?: string; harness?: AgentModel['harness'];
};
export type AgentSession = {
  run(task: AgentTask, signal?: AbortSignal): Promise<AgentResult>;
  close(): Promise<void>;
};
export type AgentOptions = CodexOptions & {
  signal?: AbortSignal;
  imageNormalization?: ImageProcessingOptions;
  resumeHarness?: AgentModel['harness'];
  onSessionStarted?: (id: string, harness: AgentModel['harness']) => Promise<void>;
  selectedModel?: AgentModel;
  onEvent?: (event: ThreadEvent) => Promise<void>;
  onRetry?: (retry: AgentRetry) => Promise<void> | void;
  onThreadReplacement?: (oldId: string, reason: string) => Promise<void>;
  environment?: WorkflowEnvironment;
  cwd?: string;
  progress?: (message: string) => void;
  logDirectory?: string;
  agentConcurrency?: number;
  runtime?: AgentRuntime;
};

// Known errors fixed by a new session, only when there is a session to replace; see replacement for how often.
const sessionReplacements: Record<RecoverableAgentError, { reason: string; progress: string }> = {
  sessionProtocol: { reason: 'CLI 活动回合无法安全恢复', progress: 'CLI 活动回合恢复失败' },
  unavailableSession: { reason: '原 thread/session 不可用', progress: '原会话不可用' },
  contextWindow: { reason: '上下文超出模型窗口', progress: '上下文超出模型窗口' },
  imageOverflow: { reason: '单次请求的图片数量或体积超限', progress: '单次请求的图片数量或体积超限' },
};

export class AgentDispatcher {
  private options: AgentOptions;
  private runtime: AgentRuntime;

  constructor(options: AgentOptions = {}) {
    const environment = options.environment ?? loadWorkflowEnvironment(options.env);
    this.options = { ...options, ...workflowCodexOptions(environment, options), environment };
    this.runtime = options.runtime ?? new AgentRuntime(options.agentConcurrency);
  }

  private async invoke<T>(task: AgentTask, signal: AbortSignal, operation: () => Promise<T>,
    recover?: (error: unknown) => Promise<boolean>): Promise<T> {
    return this.runtime.run(operation, { signal, recover, onRetry: async ({ attempt, nextAttempt, delayMs, error, rateLimited }) => {
      const failure = error as AgentCallError;
      this.options.progress?.(`[${task.name}] 限流等待（${rateLimited ? '429' : '临时错误'}），保留并发位置；${delayMs / 1000} 秒后第 ${attempt}/${retryDelays.retries} 次重试，沿用会话与已有产物：${failure.message}`);
      if (failure.logDirectory) await AgentLog.retry(failure.logDirectory,
        { attempt, nextAttempt, delayMs, error: failure.message, rateLimited });
      await this.options.onRetry?.({ attempt, nextAttempt, delayMs, error, rateLimited });
    } });
  }

  // Starts a new session for a known error that one fixes; the old records and files stay. The session replaced must be
  // the original one or a new one that made progress (a tool call): a new session that fails its first work with the
  // same kind of error would fail the same way again, so the call fails. Called with every error of the run, it adds up
  // the progress of the current session across retries. Progress is any tool call, which an agent re-reading its inputs
  // also makes, so a call replaces at most as many sessions as it retries.
  private replacement(task: AgentTask) {
    const sinceProgress = new Set<RecoverableAgentError>();
    let progress = 0, replaced = 0;
    return async (error: unknown, oldId: string | undefined): Promise<boolean> => {
      if (error instanceof AgentCallError) progress += error.progress;
      const kind = recoverableAgentError(error), replacement = kind && sessionReplacements[kind];
      if (!replacement || !oldId) return false;
      if (progress) sinceProgress.clear();
      if (sinceProgress.has(kind) || replaced >= retryDelays.retries) return false;
      sinceProgress.add(kind); progress = 0; replaced++;
      await this.options.onThreadReplacement?.(oldId, replacement.reason);
      this.options.progress?.(`[${task.name}] ${replacement.progress}，保留旧记录与产物并新建会话。`);
      return true;
    };
  }

  // 延续原生 function tools 会话；每次 run 是同一 thread 的一个新 turn。
  private createCodexSession(selectedModel?: AgentModel, resumeThreadId?: string): AgentSession {
    const sessionOptions = { ...this.options, ...(selectedModel ? { selectedModel } : {}), onEvent: async (event: ThreadEvent) => {
      if (event.type === 'thread.started') await this.options.onSessionStarted?.(event.thread_id, 'codex');
      await this.options.onEvent?.(event);
    } };
    let session: AgentSession | undefined;
    let transportKey: string | undefined;
    let authenticationRevision: string | undefined;
    let id = resumeThreadId;
    const functionOptions = () => ({ ...sessionOptions,
      // Startup may resolve the SDK executable after this session was constructed.
      codexPathOverride: this.options.codexPathOverride ?? this.options.environment?.codex.codexPathOverride });
    const closing = new AbortController();
    let closed = false, busy = false;
    return {
      run: async (task, externalSignal) => {
        await prepareCodexRuntime(this.options.environment!, this.options);
        if (closed) throw new Error('会话已关闭');
        if (busy) throw new Error('同一会话不能并发运行');
        busy = true;
        const signal = taskSignal(task, [closing.signal, ...(externalSignal ? [externalSignal] : [])]);
        let interrupted = false;
        const savedImages = new Set<string>();
        try {
          const paths = executionPaths(task, this.options.cwd ?? workflowsDirectory);
          const nextTransport = JSON.stringify({ paths,
            role: task.role, imageGeneration: task.imageGeneration ?? false, shell: task.shell ?? true,
            tools: task.tools?.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) ?? [] });
          if (nextTransport !== transportKey) {
            await session?.close(); session = undefined;
            transportKey = nextTransport;
          }
          let fresh = false, refreshDynamic = true;
          const replace = this.replacement(task);
          return await this.invoke(task, signal, async () => {
            const auth = await codexAuthenticationSource(functionOptions().env ?? process.env);
            if (session && ((auth.dynamic && refreshDynamic) || authenticationRevision !== auth.revision)) {
              await session.close(); session = undefined;
            }
            refreshDynamic = false;
            authenticationRevision = auth.revision;
            session ||= createFunctionToolSession(functionOptions(), id);
            try {
              const prompt = interrupted ? interruptedTaskPrompt()
                : fresh ? freshPrompt(task) : task.prompt;
              const check = task.checkResult;
              const result = await session!.run({ ...task, prompt, checkResult: check && savedImages.size
                ? (text, images) => check(text, [...new Set([...savedImages, ...images.map(image => image.savedPath)])].map(savedPath => ({ savedPath })))
                : check }, signal);
              id = result.threadId || id;
              for (const image of result.images) savedImages.add(image.savedPath);
              return { ...result, images: [...savedImages].map(savedPath => ({ savedPath })) };
            } catch (error) {
              const failure = error as AgentCallError;
              if (retryableAgentError(error) && !signal.aborted) {
                id = failure.threadId || id;
                for (const path of failure.savedImagePaths) savedImages.add(path);
                interrupted = !!failure.threadId;
                if (failure.sessionBroken) {
                  await session!.close();
                  session = createFunctionToolSession(functionOptions(), failure.threadId);
                }
              }
              throw error;
            }
          }, async error => {
            const failure = error as AgentCallError;
            if (await replace(error, failure.threadId || id)) {
              await session!.close();
              session = createFunctionToolSession(functionOptions(), undefined);
              id = undefined; interrupted = false; fresh = true;
              return true;
            }
            return false;
          });
        } finally { busy = false; }
      },
      close: async () => {
        closed = true;
        closing.abort(new Error('会话已结束'));
        await session?.close();
      },
    };
  }

  createSession(resumeThreadId?: string, callbacks?: Pick<AgentOptions, 'resumeHarness' | 'onEvent' | 'onSessionStarted' | 'onThreadReplacement'>): AgentSession {
    if (callbacks) return new AgentDispatcher({ ...this.options, ...callbacks, runtime: this.runtime }).createSession(resumeThreadId);
    let inner: AgentSession | undefined, selection: AgentModel | undefined, id = resumeThreadId, closed = false;
    let busy = false;
    const closing = new AbortController();
    return {
      run: async (original, externalSignal) => {
        this.options.signal?.throwIfAborted();
        if (closed) throw new Error('会话已关闭');
        if (busy) throw new Error('同一会话不能并发运行');
        busy = true;
        try { return await withAgentToolScope(original, async original => {
          // agent.json is the capability source for every harness and image
          // provider. Model selection and old caller flags cannot grant access.
          const settings = this.options.environment!;
          const selected = this.options.selectedModel || (original.step ? settings.stepModels[original.step]
            : parseAgentModel(`${settings.models.medium.model}-${settings.models.medium.effort}`, '默认模型'));
          validateProviderModel(settings.providers, selected, original.step ?? original.name);
          if (original.step) {
            const step = original.step;
            const permitted = agentImageGeneration(step) && (!original.onlyTools || original.onlyTools.includes('imagegen'));
            if (permitted) validateImageSelection(settings, step, selected);
            const name = imageGenerationToolName(settings, step, selected.harness);
            const render = (prompt: string) => renderImageTool(prompt, name);
            const native = settings.stepImages[step] === 'codex-native' || settings.stepImages[step] === 'agy-native';
            original = { ...original, prompt: render(original.prompt),
              tools: original.tools?.filter(tool => tool.name !== 'imagegen' || permitted && !native),
              recoveryPrompt: original.recoveryPrompt && render(original.recoveryPrompt),
              resumeContext: original.resumeContext && render(original.resumeContext),
              imageGeneration: permitted && native };
          }
          if ((selection?.harness || this.options.resumeHarness) && (selection?.harness || this.options.resumeHarness) !== selected.harness) {
            if (id) await this.options.onThreadReplacement?.(id, '模型配置切换到其他 CLI');
            id = undefined;
          }
          if (selection && JSON.stringify(selection) !== JSON.stringify(selected)) { await inner?.close(); inner = undefined; }
          selection = selected;
          const generated: GeneratedImage[] = [];
          const paths = executionPaths(original, this.options.cwd!);
          const image = original.step && !isContourImageStep(original.step)
            && (!original.onlyTools || original.onlyTools.includes('imagegen')) && !original.tools?.some(tool => tool.name === 'imagegen')
            ? imageGenerationTool(settings, original.step,
            join(paths.workspace, 'generated', randomUUID()),
            this.options.imageNormalization) : undefined;
          if (image && selected.harness !== 'codex') {
            const execute = image.execute;
            image.execute = async (args, signal, context) => {
              const result = await execute(args, signal, context);
              if (result.success && result.savedImagePath) {
                const saved = { savedPath: result.savedImagePath };
                await original.onImageSaved?.(saved);
                generated.push(saved);
              }
              return result;
            };
          }
          let task = image ? { ...original, imageGeneration: false, tools: [...original.tools || [], image] } : original;
          if (!id && (original.recoveryPrompt || original.resumeContext)) task = { ...task, prompt: freshPrompt(original) };
          const signals = [closing.signal, externalSignal, this.options.signal].filter((signal): signal is AbortSignal => !!signal);
          const signal = taskSignal(task, signals);
          let result: AgentResult;
          try {
            if (selected.harness === 'codex') {
              inner ||= this.createCodexSession(selected, id);
              result = await inner.run(task, signal);
            } else {
              let interrupted = false;
              const replace = this.replacement(task);
              result = await this.invoke(task, signal, async () => {
                try { return await runCliTask(interrupted ? { ...task, prompt: interruptedTaskPrompt() } : task,
                  selected, settings, { ...this.options, onEvent: async event => {
                    if (event.type === 'thread.started') await this.options.onSessionStarted?.(event.thread_id, selected.harness);
                    await this.options.onEvent?.(event);
                  } }, signal, id); }
                catch (error) {
                  if (error instanceof AgentCallError && error.threadId) { id = error.threadId; interrupted = true; }
                  throw error;
                }
              }, async error => {
                if (!await replace(error, id)) return false;
                id = undefined; interrupted = false;
                if (original.recoveryPrompt || original.resumeContext) task = { ...task, prompt: freshPrompt(original) };
                return true;
              });
            }
          } catch (error) {
            if (error instanceof AgentCallError && error.threadId) id = error.threadId;
            throw error;
          }
          id = result.threadId || id;
          return { ...result, harness: selected.harness, images: [...result.images, ...generated] };
        }); } finally { busy = false; }
      },
      close: async () => { closed = true; closing.abort(new Error('会话已结束')); await inner?.close(); },
    };
  }

  // One-shot turns share the app-server session path. A turn without function
  // tools stays shell-free unless the task asks otherwise.
  async run(task: AgentTask, signal?: AbortSignal): Promise<AgentResult> {
    const imageStep = task.step ? agentImageGeneration(task.step) : task.imageGeneration;
    const plain = !task.tools?.length;
    const session = this.createSession();
    try { return await session.run(plain ? { ...task, shell: task.shell ?? false, ...(imageStep ? { checkResult: recordedImageResult(task.name) } : {}) } : task, signal); }
    finally { await session.close(); }
  }
}

// Both native events and dynamic tools register saved files before the turn is validated.
// Its reply only explains a turn that produced none.
function recordedImageResult(name: string) {
  return (text: string, images: GeneratedImage[]): GeneratedImage[] => {
    if (images.length) return images;
    throw new Error(text.trim() || `${name} 没有生成图片`);
  };
}

function taskSignal(task: AgentTask, signals: AbortSignal[] = []): AbortSignal {
  return AbortSignal.any([...signals, ...(task.timeoutMs === undefined ? [] : [AbortSignal.timeout(task.timeoutMs)])]);
}
