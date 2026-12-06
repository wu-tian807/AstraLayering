import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

test('preparation panel renders 5-item runtime lineup with compact completed chips, active cards, failed state, and hides when done', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'workbench-prep-panel-'));
  await mkdir(join(root, 'case'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 1280, height: 860 } });
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));

  let mode: 'active' | 'failed' | 'done-running' = 'active';
  await page.route('**/api/task?*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    const logPath = join(root, 'case', 'workflow.log');
    if (mode === 'active') {
      json.status = 'running';
      json.runnerAlive = true;
      json.lockHeld = true;
      json.logPath = logPath;
      json.run = { ...(json.run ?? {}), from: 'part-layering', to: 'nine-axis', activeSections: [] };
      json.preparations = [
        { tool: 'python', state: 'completed', message: '已就绪：Python 3.12.9' },
        { tool: 'upscayl', state: 'completed', message: '已就绪：Upscayl CLI' },
        { tool: 'ffmpeg', state: 'running', message: '正在下载 FFmpeg 静态包…', bytes: { received: Math.round(12.5 * 1048576), total: Math.round(21.6 * 1048576) } },
        { tool: 'rust', state: 'running', message: '正在拉取临时 Rust 工具链…', bytes: { received: Math.round(8.4 * 1048576) } },
        { tool: 'codex', state: 'running', message: '正在编译 Codex 补丁…' },
      ];
    } else if (mode === 'failed') {
      json.status = 'failed';
      json.runnerAlive = false;
      json.lockHeld = false;
      json.logPath = logPath;
      json.preparations = [
        { tool: 'python', state: 'completed', message: '已就绪：Python 3.12.9' },
        { tool: 'upscayl', state: 'completed', message: '已就绪：Upscayl CLI' },
        { tool: 'ffmpeg', state: 'failed', message: '下载校验失败：SHA-256 不匹配' },
        { tool: 'rust', state: 'completed', message: '已就绪：rustc 1.84' },
        { tool: 'codex', state: 'running', message: '等待上游依赖完成' },
      ];
    } else {
      json.status = 'running';
      json.runnerAlive = true;
      json.lockHeld = true;
      json.logPath = logPath;
      json.run = { ...(json.run ?? {}), from: 'part-layering', to: 'nine-axis', activeSections: ['part-layering'] };
      json.preparations = [
        { tool: 'python', state: 'completed', message: '已就绪' },
        { tool: 'upscayl', state: 'completed', message: '已就绪' },
        { tool: 'ffmpeg', state: 'completed', message: '已就绪' },
        { tool: 'rust', state: 'completed', message: '已就绪' },
        { tool: 'codex', state: 'completed', message: '已就绪' },
      ];
    }
    await route.fulfill({ response, json });
  });

  // 1. Active state: 2 completed chips + 3 active cards (determinate, indeterminate with MiB, indeterminate without bytes).
  await page.goto(`${origin}/?name=case`, { waitUntil: 'domcontentloaded' });
  const panel = page.locator('.preparation-panel');
  await panel.waitFor();

  assert.equal(await panel.locator('.preparation-summary').textContent(), '2 / 5 已就绪');
  assert.equal(await panel.locator('.preparation-log-hint').textContent(), '进度同步写入 workflow.log');
  assert.equal(await panel.locator('.preparation-log-hint').getAttribute('title'), join(root, 'case', 'workflow.log'));

  const chipTexts = await panel.locator('.preparation-done .preparation-chip span').allTextContents();
  assert.deepEqual(chipTexts, ['Python 3.12', 'Upscayl']);

  const activeNames = await panel.locator('.preparation-active .preparation-card.is-running strong').allTextContents();
  assert.deepEqual(activeNames, ['FFmpeg', 'Rust 工具链', 'Codex 补丁']);

  const ffmpegCard = panel.locator('.preparation-card[data-prep-tool="ffmpeg"]');
  assert.equal(await ffmpegCard.locator('.preparation-metrics').textContent(), '12.5 MiB / 21.6 MiB · 58%');
  assert.ok(await ffmpegCard.locator('progress[value][max]').count() === 1);

  const rustCard = panel.locator('.preparation-card[data-prep-tool="rust"]');
  assert.equal(await rustCard.locator('.preparation-metrics').textContent(), '8.4 MiB');
  assert.equal(await rustCard.locator('progress:not([value])').count(), 1);

  const codexCard = panel.locator('.preparation-card[data-prep-tool="codex"]');
  assert.equal(await codexCard.locator('.preparation-metrics').count(), 0);
  assert.equal(await codexCard.locator('progress:not([value])').count(), 1);

  // 2. Failed + interrupted state: 3 completed chips + 1 failed card + 1 interrupted card.
  mode = 'failed';
  await page.reload({ waitUntil: 'domcontentloaded' });
  await panel.waitFor();
  assert.equal(await panel.locator('.preparation-summary.has-failed').textContent(), '3 / 5 已就绪 · 1 项失败');
  assert.deepEqual(
    await panel.locator('.preparation-done .preparation-chip span').allTextContents(),
    ['Python 3.12', 'Upscayl', 'Rust 工具链'],
  );
  assert.equal(await panel.locator('.preparation-card.is-failed[data-prep-tool="ffmpeg"] .preparation-badge').textContent(), '失败');
  assert.equal(await panel.locator('.preparation-card.is-interrupted[data-prep-tool="codex"] .preparation-badge').textContent(), '已中断');
  assert.equal(await panel.locator('.preparation-card progress').count(), 0);

  // 3. All 5 completed + sections running -> panel hides cleanly.
  mode = 'done-running';
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.section-overview').waitFor();
  assert.equal(await panel.count(), 0);
  assert.deepEqual(errors, []);
});
