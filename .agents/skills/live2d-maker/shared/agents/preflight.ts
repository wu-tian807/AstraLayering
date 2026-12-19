import { prepareCodexRuntime, mergeEnvironment, type WorkflowEnvironment } from '../harness/environment.ts';
import { isModelSection } from '../model-sections.ts';
import type { SectionId } from '../workflow-graph.ts';
import { stepModelSlots, type AgentStep } from './models.ts';
import { cliExecutable, verifyAgySubscriptionLogin } from './cli.ts';
import { validateImageSelection } from './images.ts';
import { validateProviderModel } from './providers.ts';
import { validateAgvBudget } from './agv-gateway.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import spawn from 'cross-spawn';
import { stopCliProcess } from './process.ts';
import { codexGatewayPlan } from '../codex/transport.ts';
import { flattenConfig } from '../codex/catalog.ts';
import { verifyCodexSubscriptionProvider } from '../codex/session-data.ts';
import { appServerCommand, preflightCodexLogin } from '../codex/tool-agent.ts';
import { withNodePath } from '../process-environment.ts';
import type { Harness } from './models.ts';

export async function checkAgentCli(settings: WorkflowEnvironment, harness: Harness): Promise<string> {
  if (harness === 'codex' && !settings.codex.codexPathOverride) await prepareCodexRuntime(settings);
  const launch = harness === 'codex' ? appServerCommand(settings.codex.codexPathOverride)
    : { command: await cliExecutable(settings, harness), args: [] };
  const args = [...(harness === 'codex' ? launch.args.slice(0, -1) : launch.args), '--version'];
  try {
    // This local version probe never starts a model turn. Its deadline is only
    // for CLI startup, not reasoning, image generation or workflow execution.
    const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const env = withNodePath(harness === 'codex' ? mergeEnvironment(settings.env, settings.codex.env) : settings.env);
      const child = spawn(launch.command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '', failure: Error | undefined;
      const stop = () => process.platform === 'win32' ? stopCliProcess(child) : child.kill();
      const timeout = setTimeout(() => { failure = new Error('CLI 版本检查超时'); stop(); }, 15_000);
      const collect = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
        if (stream === 'stdout') stdout += chunk.toString(); else stderr += chunk.toString();
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > 64 * 1024) {
          failure = new Error('CLI 版本输出超过 64 KiB'); stop();
        }
      };
      child.stdout!.on('data', chunk => collect(chunk, 'stdout'));
      child.stderr!.on('data', chunk => collect(chunk, 'stderr'));
      child.once('error', error => { failure = error; });
      child.once('close', code => {
        clearTimeout(timeout);
        if (failure || code !== 0) reject(failure ?? new Error(stderr.trim() || `CLI 退出码：${code}`));
        else resolve({ stdout, stderr });
      });
    });
    const version = `${stdout}\n${stderr}`.trim();
    if (!/\d+\.\d+/.test(version)) throw new Error('版本命令未返回可识别的版本');
    return version.split('\n')[0];
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr || (error instanceof Error ? error.message : String(error));
    throw new Error(`${harness} CLI 启动检查未通过，未发起模型请求。可使用「继续」重试。\n${launch.command}\n${detail.trim()}`, { cause: error });
  }
}

export function sectionAgentSteps(section: SectionId): AgentStep[] {
  return (Object.keys(stepModelSlots) as AgentStep[]).filter(step => {
    if (section === 'part-layering') return step.startsWith('part_');
    if (section === 'clothing-part-layering') return step.startsWith('clothing_') && !step.startsWith('clothing_raster_');
    if (section === 'raster-layering') return step.startsWith('raster_');
    if (section === 'clothing-raster-layering') return step.startsWith('clothing_raster_');
    if (isModelSection(section)) return step.startsWith(section.replaceAll('-', '_') + '_');
    if (section === 'shadow') return step === 'shadow_mask';
    if (section === 'normal-depth') return step === 'shadow_maps';
    return step === 'assembly';
  });
}
export async function preflightAgentSteps(settings: WorkflowEnvironment, steps: readonly AgentStep[],
  normalization: ImageProcessingOptions = {}): Promise<void> {
  const harnesses = new Set<Harness>();
  for (const step of steps) {
    validateProviderModel(settings.providers, settings.stepModels[step], step);
    validateImageSelection(settings, step);
    const harness = settings.stepModels[step].harness;
    harnesses.add(harness);
  }
  const images = new Set(steps.map(step => settings.stepImages[step]));
  if (harnesses.has('agv')) validateAgvBudget(settings.env, !!settings.agvAdc);
  if (images.has('codex-native')) {
    const env = mergeEnvironment(settings.env, settings.codex.env);
    await verifyCodexSubscriptionProvider(env, env, flattenConfig(settings.codex.config ?? {}), settings.codex.configOverrides);
  }
  for (const harness of harnesses) {
    if (harness === 'codex') {
      await codexGatewayPlan(settings, settings.codex, mergeEnvironment(settings.env, settings.codex.env));
      await prepareCodexRuntime(settings, settings.codex, normalization.progress);
    }
    const version = await checkAgentCli(settings, harness);
    if (harness === 'codex' && images.has('codex-native')) await preflightCodexLogin(settings);
    if (harness === 'agv' && images.has('agy-native')) {
      await verifyAgySubscriptionLogin(await cliExecutable(settings, harness), process.cwd(), withNodePath(settings.env), AbortSignal.timeout(15000));
    }
    normalization.progress?.(`CLI 启动检查通过：${harness}；${version}`);
  }
}
