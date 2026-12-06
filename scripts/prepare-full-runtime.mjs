// Sequentially prepares all managed platform runtimes under .agents/skills/live2d-maker/data/
// for full-variant release packaging (CI or local builds).
//   pnpm release:prepare-full
//   node scripts/prepare-full-runtime.mjs [--jobs 4]
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SKILL_RELATIVE = join('.agents', 'skills', 'live2d-maker');

export function runtimeStepsForPlatform(platform = `${process.platform}-${process.arch}`) {
  const steps = [
    { tool: 'codex', script: 'build:codex' },
    { tool: 'python', script: 'build:python' },
    { tool: 'ffmpeg', script: 'build:ffmpeg' },
  ];
  if (platform.startsWith('darwin-') || platform === 'win32-x64') {
    steps.push({ tool: 'upscayl', script: 'build:upscayl' });
  }
  return steps;
}

function defaultRunner(command, args, options) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`命令失败（退出码 ${result.status ?? '中断'}）：${command} ${args.join(' ')}`);
  }
}

export function prepareFullRuntime({
  root = dirname(dirname(fileURLToPath(import.meta.url))),
  platform = `${process.platform}-${process.arch}`,
  jobs,
  runner = defaultRunner,
  log = message => console.log(message),
} = {}) {
  const skillDir = join(root, SKILL_RELATIVE);
  const pkg = JSON.parse(readFileSync(join(skillDir, 'package.json'), 'utf8'));
  const scripts = pkg.scripts ?? {};
  const steps = runtimeStepsForPlatform(platform);

  if (platform.startsWith('linux-')) {
    log(`平台 ${platform} 不附带 Upscayl，跳过 build:upscayl。`);
  }

  const completed = [];
  for (const step of steps) {
    const commandText = scripts[step.script];
    if (typeof commandText !== 'string' || !commandText.trim()) {
      throw new Error(`skill package.json 缺少脚本 ${step.script}（${join(skillDir, 'package.json')}）`);
    }
    log(`\n==> [${platform}] 准备 ${step.tool} (${step.script})...`);
    const extraArgs = step.tool === 'codex' && jobs ? ['--jobs', String(jobs)] : [];
    const tokens = commandText.trim().split(/\s+/);
    if (tokens[0] === 'node' && tokens.length >= 2) {
      runner(process.execPath, [...tokens.slice(1), ...extraArgs], { cwd: skillDir });
    } else if (process.platform === 'win32') {
      const cmdArgs = ['pnpm', 'run', step.script, ...(extraArgs.length ? ['--', ...extraArgs] : [])];
      runner(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdArgs.join(' ')], { cwd: skillDir });
    } else {
      const cmdArgs = ['run', step.script, ...(extraArgs.length ? ['--', ...extraArgs] : [])];
      runner('pnpm', cmdArgs, { cwd: skillDir });
    }
    completed.push(step.script);
  }

  log(`\n[${platform}] 完整版运行环境准备完成：${completed.join(', ')}`);
  return { platform, completed };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      jobs: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('用法：node scripts/prepare-full-runtime.mjs [--platform <platform>] [--jobs <n>]\n按顺序准备当前平台完整版发布包所需的运行环境（codex、python、ffmpeg，以及 macOS/Windows 上的 upscayl）。');
  } else {
    const jobs = values.jobs !== undefined ? Number(values.jobs) : undefined;
    if (jobs !== undefined && (!Number.isSafeInteger(jobs) || jobs < 1)) {
      throw new Error('--jobs 必须为正整数');
    }
    prepareFullRuntime({ platform: values.platform, jobs });
  }
}
