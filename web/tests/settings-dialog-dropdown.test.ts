import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatCandidateLabel, normalizeScanCandidates } from '../settings-dialog.js';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

test('scan candidate normalization and option labels support versioned, unversioned and legacy scan states', () => {
  const candidates = normalizeScanCandidates({
    found: ['/Applications/krita.app/Contents/MacOS/krita'],
    candidates: [
      { path: '/Applications/krita.app/Contents/MacOS/krita', version: '5.3.4' },
      { path: '/Applications/krita.app/Contents/MacOS/krita', version: '5.3.4' },
      { path: '/usr/local/bin/krita' },
    ],
  });
  assert.deepEqual(candidates, [
    { path: '/Applications/krita.app/Contents/MacOS/krita', version: '5.3.4' },
    { path: '/usr/local/bin/krita' },
  ]);
  assert.equal(
    formatCandidateLabel('Krita', candidates[0]!),
    'Krita 5.3.4 — /Applications/krita.app/Contents/MacOS/krita',
  );
  assert.equal(formatCandidateLabel('Krita', candidates[1]!), '/usr/local/bin/krita');

  // Legacy response without `candidates` falls back to `found`.
  assert.deepEqual(normalizeScanCandidates({ found: ['/opt/krita/bin/krita', '/opt/krita/bin/krita'] }), [
    { path: '/opt/krita/bin/krita' },
  ]);
});

test('settings dialog renders multi-version Krita dropdown, syncs input, and preserves open select & selection across polls', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'workbench-settings-dropdown-'));
  await mkdir(join(root, 'runs'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const v53 = '/Applications/krita.app/Contents/MacOS/krita';
  const v52 = '/Applications/krita-5.2.app/Contents/MacOS/krita';
  const vPlain = '/usr/local/bin/krita';

  let pollCount = 0;
  let running = false;
  const kritaScan = {
    state() {
      if (!running && pollCount === 0) {
        return { running: false, scanned: 0, current: '', found: [], candidates: [] };
      }
      pollCount++;
      if (pollCount === 1) {
        return {
          running: true,
          scanned: 120,
          current: '/Applications',
          found: [v53],
          candidates: [{ path: v53, version: '5.3.4' }],
        };
      }
      if (pollCount === 2) {
        return {
          running: true,
          scanned: 450,
          current: '/Users/artist/Applications',
          found: [v53, v52],
          candidates: [
            { path: v53, version: '5.3.4' },
            { path: v52, version: '5.2.9' },
          ],
        };
      }
      running = false;
      return {
        running: false,
        scanned: 900,
        current: '',
        found: [v53, v52, vPlain],
        candidates: [
          { path: v53, version: '5.3.4' },
          { path: v52, version: '5.2.9' },
          { path: vPlain },
        ],
        finishedAt: new Date().toISOString(),
      };
    },
    start() {
      running = true;
      pollCount = 0;
      return this.state();
    },
    stop() {
      running = false;
      return this.state();
    },
  };

  const { url: origin } = await startWorkbench(t, {
    defaultDir: join(root, 'runs'),
    settingsPath: join(root, 'settings.json'),
    kritaScan,
  });
  const page = await openPage(t);
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-open-settings], #open-settings, button:has-text("设置")').first().click();
  await page.locator('#settings-dialog[open]').waitFor();

  const select = page.locator('[data-found-select="krita"]');
  const input = page.locator('#settings-krita');
  const summary = page.locator('[data-scan-status="krita"] [data-found-summary]');

  // Start scan: poll 1 delivers 1st version immediately.
  await page.locator('[data-scan="krita"]').click();
  await summary.waitFor({ state: 'visible' });
  assert.equal(await summary.textContent(), '已找到 1 个版本，可下拉选择');

  // Record exact DOM references for <select> and its first candidate <option> before poll 2 arrives,
  // and focus the <select> to simulate an open/active dropdown mid-scan.
  await page.evaluate(() => {
    const el = document.querySelector('[data-found-select="krita"]') as HTMLSelectElement;
    (window as any).__kritaSelect = el;
    (window as any).__kritaFirstOpt = el.options[1];
    el.focus();
  });

  // Wait for poll 2 to append version 2 in-place.
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-found-select="krita"]') as HTMLSelectElement | null;
    return el && el.options.length >= 3;
  });
  assert.equal(await summary.textContent(), '已找到 2 个版本，可下拉选择');

  // Verify <select> element identity, option node identity, and focus were preserved across the poll.
  const preservedMidScan = await page.evaluate(() => {
    const el = document.querySelector('[data-found-select="krita"]') as HTMLSelectElement;
    return {
      sameSelect: el === (window as any).__kritaSelect,
      sameFirstOption: el.options[1] === (window as any).__kritaFirstOpt,
      stillFocused: document.activeElement === el,
      labels: Array.from(el.options).slice(1).map(o => o.textContent),
    };
  });
  assert.equal(preservedMidScan.sameSelect, true);
  assert.equal(preservedMidScan.sameFirstOption, true);
  assert.equal(preservedMidScan.stillFocused, true);
  assert.deepEqual(preservedMidScan.labels, [
    `Krita 5.3.4 — ${v53}`,
    `Krita 5.2.9 — ${v52}`,
  ]);

  // Select version 2 mid-scan: input updates immediately.
  await select.selectOption(v52);
  assert.equal(await input.inputValue(), v52);

  // Wait for poll 3 (scan finishes with 3rd version): selection & input must NOT be overwritten!
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-found-select="krita"]') as HTMLSelectElement | null;
    return el && el.options.length === 4;
  });
  assert.equal(await summary.textContent(), '已找到 3 个版本，可下拉选择');
  assert.equal(await input.inputValue(), v52);
  assert.equal(await select.inputValue(), v52);

  const finalState = await page.evaluate(() => {
    const el = document.querySelector('[data-found-select="krita"]') as HTMLSelectElement;
    return {
      sameSelect: el === (window as any).__kritaSelect,
      sameFirstOption: el.options[1] === (window as any).__kritaFirstOpt,
      labels: Array.from(el.options).slice(1).map(o => o.textContent),
    };
  });
  assert.equal(finalState.sameSelect, true);
  assert.equal(finalState.sameFirstOption, true);
  assert.deepEqual(finalState.labels, [
    `Krita 5.3.4 — ${v53}`,
    `Krita 5.2.9 — ${v52}`,
    vPlain,
  ]);

  // Manual typing still works and syncs dropdown cleanly.
  await input.fill('/custom/path/krita');
  assert.equal(await select.inputValue(), '');
  await input.fill(v53);
  assert.equal(await select.inputValue(), v53);
  assert.deepEqual(errors, []);
});
