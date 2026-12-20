import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * Paths that can affect Windows / macOS platform behavior or the cross-platform
 * Quick test suite (launchers, packaging, workbench paths/discovery, workflow
 * layout/Git/recovery, runtime/CLI adapters, and CI configuration).
 */
export const CROSS_PLATFORM_PREFIXES = [
  '.github/',
  'scripts/',
  'web/',
  '.agents/skills/live2d-maker/scripts/',
  '.agents/skills/live2d-maker/workflow/',
  '.agents/skills/live2d-maker/shared/agents/',
  '.agents/skills/live2d-maker/shared/codex/',
  '.agents/skills/live2d-maker/shared/harness/',
  '.agents/skills/live2d-maker/shared/krita/',
  '.agents/skills/live2d-maker/shared/tools/upscale_image/',
];

export const CROSS_PLATFORM_EXACT = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'start-workbench.cmd',
  'start-workbench.command',
  'start-workbench.sh',
  '.agents/skills/live2d-maker/package.json',
  '.agents/skills/live2d-maker/pnpm-lock.yaml',
  '.agents/skills/live2d-maker/tsconfig.json',
  '.agents/skills/live2d-maker/shared/chromium.ts',
  '.agents/skills/live2d-maker/shared/ffmpeg.ts',
  '.agents/skills/live2d-maker/shared/git.ts',
  '.agents/skills/live2d-maker/shared/git-release.ts',
  '.agents/skills/live2d-maker/shared/knowledge.ts',
  '.agents/skills/live2d-maker/shared/process-environment.ts',
  '.agents/skills/live2d-maker/shared/python.ts',
  '.agents/skills/live2d-maker/shared/raster/krita.ts',
  '.agents/skills/live2d-maker/shared/task-paths.ts',
  '.agents/skills/live2d-maker/shared/upscale-environment.ts',
  '.agents/skills/live2d-maker/shared/upscale-model.ts',
  '.agents/skills/live2d-maker/shared/upscayl.ts',
  '.agents/skills/live2d-maker/shared/tests/task-paths.test.ts',
  '.agents/skills/live2d-maker/shared/tests/windows-cli.test.ts',
  '.agents/skills/live2d-maker/shared/tests/windows-krita-launch.test.ts',
  '.agents/skills/live2d-maker/shared/tests/assignments.test.ts',
  '.agents/skills/live2d-maker/default-motion/tests/plan.test.ts',
]);

export function matchesCrossPlatform(filePath) {
  const normalized = filePath.replaceAll('\\', '/').replace(/^\.\//, '');
  if (CROSS_PLATFORM_EXACT.has(normalized)) return true;
  return CROSS_PLATFORM_PREFIXES.some(prefix => normalized.startsWith(prefix));
}

export function evaluateCrossPlatform({ eventName, headRef = '', labels = [], changedFiles }) {
  if (eventName !== 'pull_request') {
    return { crossPlatform: true, reason: `event:${eventName || 'unknown'}`, matched: [] };
  }
  if (headRef.startsWith('codex/release-') || headRef.startsWith('release/')) {
    return { crossPlatform: true, reason: 'release-branch', matched: [] };
  }
  if (labels.includes('release')) {
    return { crossPlatform: true, reason: 'label:release', matched: [] };
  }
  if (labels.includes('cross-platform')) {
    return { crossPlatform: true, reason: 'label:cross-platform', matched: [] };
  }
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return { crossPlatform: true, reason: 'diff-unavailable', matched: [] };
  }
  const matched = changedFiles.filter(matchesCrossPlatform);
  if (matched.length > 0) {
    const sample = matched.slice(0, 3).join(', ');
    const suffix = matched.length > 3 ? ` (+${matched.length - 3})` : '';
    return { crossPlatform: true, reason: `paths:${sample}${suffix}`, matched };
  }
  return { crossPlatform: false, reason: 'linux-only', matched: [] };
}

export function changedFilesFromMergeHead(cwd = process.cwd()) {
  try {
    const parents = execFileSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], {
      cwd,
      encoding: 'utf8',
    }).trim().split(/\s+/);
    if (parents.length < 3) return null;
    const raw = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], {
      cwd,
      encoding: 'utf8',
    });
    return raw.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const eventName = process.env.EVENT_NAME ?? '';
  const headRef = process.env.HEAD_REF ?? '';
  let labels = [];
  try {
    const parsed = JSON.parse(process.env.LABELS || '[]');
    if (Array.isArray(parsed)) labels = parsed.map(String);
  } catch {
    labels = [];
  }
  const changedFiles = eventName === 'pull_request' ? changedFilesFromMergeHead() : null;
  const decision = evaluateCrossPlatform({ eventName, headRef, labels, changedFiles });
  console.error(
    `[ci-scope] cross_platform=${decision.crossPlatform} reason=${decision.reason}` +
    (changedFiles ? ` changed=${changedFiles.length}` : ''),
  );
  process.stdout.write(`cross_platform=${decision.crossPlatform}\n`);
  process.stdout.write(`reason=${decision.reason.replace(/[\r\n]+/g, ' ')}\n`);
}
