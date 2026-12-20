// Sequentially prepares all managed platform runtimes under .agents/skills/live2d-maker/data/
// for full-variant release packaging (CI or local builds).
//   pnpm release:prepare-full
//   node scripts/prepare-full-runtime.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SKILL_RELATIVE = join('.agents', 'skills', 'live2d-maker');

export function runtimeStepsForPlatform(platform = `${process.platform}-${process.arch}`) {
  const steps = [
    { tool: 'python', script: 'build:python' },
    { tool: 'ffmpeg', script: 'build:ffmpeg' },
    { tool: 'git', script: 'build:git' },
    { tool: 'chromium', script: 'build:chromium' },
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
    const tokens = commandText.trim().split(/\s+/);
    if (tokens[0] === 'node' && tokens.length >= 2) {
      runner(process.execPath, tokens.slice(1), { cwd: skillDir });
    } else if (process.platform === 'win32') {
      const cmdArgs = ['pnpm', 'run', step.script];
      runner(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdArgs.join(' ')], { cwd: skillDir });
    } else {
      const cmdArgs = ['run', step.script];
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
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('用法：node scripts/prepare-full-runtime.mjs [--platform <platform>]\n按顺序准备当前平台完整版发布包所需的运行环境（python、ffmpeg、Git、Chromium，以及 macOS/Windows 上的 Upscayl 和模型）。');
  } else {
    prepareFullRuntime({ platform: values.platform });
  }
}
