// Check the extracted ZIP on its own platform, without browser caches or downloads.
import { extractRelease } from './release-pack.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { launchPreviewBrowser, previewArgs } from '../.agents/skills/live2d-maker/shared/chromium.ts';
import { ensureFFmpeg } from '../.agents/skills/live2d-maker/shared/ffmpeg.ts';
import { ensureGit } from '../.agents/skills/live2d-maker/shared/git.ts';
import { checkKnowledge } from '../.agents/skills/live2d-maker/shared/knowledge.ts';
import { ensurePython } from '../.agents/skills/live2d-maker/shared/python.ts';
import { ensureUpscayl, supportsUpscayl } from '../.agents/skills/live2d-maker/shared/upscayl.ts';
import { ensureModel, modelDirectory } from '../.agents/skills/live2d-maker/shared/upscale-model.ts';

const zip = resolve(process.argv[2]);
const directory = await mkdtemp(join(tmpdir(), 'astra-full-'));
try {
  extractRelease(zip, directory);
  const skill = join(directory, basename(zip, '.zip'), '.agents', 'skills', 'live2d-maker');
  checkKnowledge(join(skill, 'knowledge'));
  const data = join(skill, 'data');
  const local = { installedOnly: true };
  await ensurePython(local, { root: join(data, 'python') });
  await ensureGit(local, { root: join(data, 'git') });
  await ensureFFmpeg(local, { root: join(data, 'ffmpeg') });
  if (supportsUpscayl()) {
    const binary = await ensureUpscayl(local, { root: join(data, 'upscayl') });
    await ensureModel(modelDirectory(binary), local);
  }
  const browser = await launchPreviewBrowser({ args: previewArgs, bundledOnly: true }, { root: join(data, 'chromium') });
  try {
    const page = await browser.newPage();
    if (!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
      throw new Error('随包 Chromium 无法创建 WebGL 2 预览画布');
    }
  } finally {
    await browser.close();
  }
  console.log('Verified bundled runtimes:', basename(zip));
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
