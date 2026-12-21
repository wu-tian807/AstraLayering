import { isAbsolute } from 'node:path';
import { ffmpegEnvironment, installedManagedFFmpeg } from '../ffmpeg.ts';
import { ensureGit, type GitInstallation } from '../git.ts';
import { installedManagedPython, managedPythonEnvironment } from '../python.ts';
import { prependExecutable } from '../process-environment.ts';

// Let Git discover the task from the agent's workspace. A parent process may
// have inherited GIT_DIR, a separate index or config overrides from another repo.
export function managedGitEnvironment(git: GitInstallation, base: NodeJS.ProcessEnv) {
  const env = Object.fromEntries(Object.entries(base).filter((pair): pair is [string, string] =>
    pair[1] !== undefined && !/^GIT_/i.test(pair[0])));
  // Keep the shell's locale, executable search path and normal Git pathspecs.
  for (const [name, value] of Object.entries(git.env)) {
    if (name.startsWith('GIT_') && name !== 'GIT_LITERAL_PATHSPECS' && value !== undefined) env[name] = value;
  }
  return isAbsolute(git.executable) ? prependExecutable(env, git.executable) : env;
}

type ShellEnvironmentServices = {
  python?: () => Promise<string | undefined>;
  git?: () => Promise<GitInstallation | undefined>;
  ffmpeg?: () => Promise<string | undefined>;
};

// Preparation owns downloads. Standalone CLI calls can run outside a workflow.
export async function agentShellEnvironment(base: NodeJS.ProcessEnv, services: ShellEnvironmentServices = {}) {
  const [python, git, ffmpeg] = await Promise.all([
    (services.python ?? installedManagedPython)(),
    (services.git ?? (() => ensureGit({ installedOnly: true }).catch(() => undefined)))(),
    (services.ffmpeg ?? installedManagedFFmpeg)(),
  ]);
  let env: Record<string, string> = git ? managedGitEnvironment(git, base)
    : Object.fromEntries(Object.entries(base).filter((pair): pair is [string, string] => pair[1] !== undefined));
  if (ffmpeg) env = ffmpegEnvironment(ffmpeg, env);
  if (python) env = managedPythonEnvironment(python, env);
  return env;
}
