import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { t as translate } from '../i18n.js';
import { openPage, selectLanguage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

async function fixture(t: TestContext, locale = 'zh-CN') {
  const root = await mkdtemp(join(tmpdir(), 'workbench-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { locale });
  page?.setDefaultTimeout(8000);
  return { root, url, page };
}

test('workbench and Studio share a loadable brand image and tab icon', async t => {
  const { url, page } = await fixture(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  const icons = new Set<string>();
  for (const path of ['/', '/studio']) {
    await page.goto(url + path);
    const brand = page.locator('header .brand img');
    await brand.waitFor();
    const src = await brand.evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      return image.currentSrc;
    });
    assert.equal(await page.locator('link[rel="icon"]').evaluate((link: HTMLLinkElement) => link.href), src);
    icons.add(src);
  }
  assert.equal(icons.size, 1);
});

test('workbench navigation stays on one line per label and task controls remain visible at narrow widths', async t => {
  const { root, url, page } = await fixture(t);
  if (!page) return;
  const name = 'long-task-name-'.repeat(4);
  await mkdir(join(root, name));
  await writeFile(join(root, name, 'groups.json'), '{"groups":[]}');
  await page.route('**/api/version', route => route.fulfill({ json: {
    label: 'v1.0.1', latest: '1.1.0', updateAvailable: true, releaseUrl: 'https://example.test/',
  } }));
  await page.route('**/api/task?*', async route => {
    const snapshot = await (await route.fetch()).json();
    await route.fulfill({ json: { ...snapshot, canExport: true } });
  });
  await page.goto(`${url}/?name=${name}&page=preview`);
  await page.locator('.update-notice').waitFor();
  await page.locator('.flow-toolbar [data-cubism-export]').waitFor();
  const checkLayout = async (width: number) => {
    await page.setViewportSize({ width, height: 800 });
    const tipsFit = await page.locator('.step-tip').evaluateAll(elements => elements.every(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth;
    }));
    assert.ok(tipsFit, `step tips at ${width}px`);
    const lines = await page.locator('.global-tabs button').evaluateAll(buttons => buttons.map(button => {
      const range = document.createRange();
      range.selectNodeContents(button.lastChild!);
      return new Set([...range.getClientRects()].map(rect => rect.top)).size;
    }));
    assert.deepEqual(lines, [1, 1, 1], `navigation at ${width}px`);
    const clipped = await page.locator('.app-header, .flow-toolbar, .project-main > .page-heading').evaluateAll(bars =>
      bars.flatMap(bar => {
        const bounds = bar.getBoundingClientRect();
        return [...bar.querySelectorAll('button, a, select')].filter(control => {
          const rect = control.getBoundingClientRect();
          return rect.left < 0 || rect.right > innerWidth || rect.top < bounds.top || rect.bottom > bounds.bottom;
        }).map(control => control.textContent);
      }));
    assert.deepEqual(clipped, [], `clipped controls at ${width}px`);
  };
  for (const lang of ['zh-CN', 'en']) {
    await selectLanguage(page, lang);
    await page.waitForFunction(lang => document.documentElement.lang === lang, lang);
    assert.equal(await page.locator('.global-tabs [data-page="preview"]').innerText(), translate('nav.preview', { lng: lang }));
    for (const width of [1440, 1024, 941, 901, 768, 640, 470, 390, 320]) await checkLayout(width);
  }
  await page.locator('[data-action="dismiss-update"]').click();
  for (const width of [800, 621, 470]) await checkLayout(width);
  await page.locator('.global-tabs [data-page="project"]').click();
  await page.locator('.heading-actions [data-cubism-export]').waitFor();
  await checkLayout(470);
  await checkLayout(320);
  await page.locator('[data-action="files"]').click();
  assert.ok(await page.locator('#directory-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator('[data-open-file="groups.json"]').click();
  const inspector = page.locator('.output-inspector');
  await inspector.locator('.artifact-text').filter({ hasText: '{"groups":[]}' }).waitFor();
  assert.ok(await inspector.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await inspector.locator('[data-action="close-inspector"]').click();
  await inspector.waitFor({ state: 'detached' });
});

test('translated text and attributes render literally without changing controls or identifiers', async t => {
  const { url, page, root } = await fixture(t, 'en-US');
  if (!page) return;
  await mkdir(join(root, 'case'));
  await writeFile(join(root, 'case/groups.json'), '{"groups":[]}');
  const sample = 'Model "A" & <B>';
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route('**/locales/en.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'export default ' + JSON.stringify({
      language: { label: sample },
      nav: { tasks: sample, settingsHint: sample },
      task: { stepProgress: '→ {{name}}' },
      stage: { 'part-layering': sample },
      studio: { rig: sample },
    }),
  }));
  await page.goto(`${url}/?name=case&page=project`);
  const stage = page.locator('[data-overview="0"] [data-stage="0"]').first();
  assert.equal(await stage.locator('h3').textContent(), sample);
  assert.equal(await stage.getAttribute('aria-label'), '→ ' + sample);
  assert.equal(await page.locator('[data-page="project"]').first().textContent(), sample);
  assert.equal(await page.locator('[data-action="settings"]').getAttribute('title'), sample);
  assert.equal(await page.locator('.language-picker').getAttribute('aria-label'), sample);
  await stage.click();
  assert.equal(await page.locator('[data-section="0"] .section-heading h2').first().textContent(), sample);
  await page.goto(`${url}/studio`);
  await page.locator('.language-picker').waitFor();
  assert.equal(await page.locator('#rig-tab').textContent(), sample);
  assert.equal(await page.locator('#rig-tab').getAttribute('data-workspace'), 'rig');
  assert.equal(await page.locator('[data-i18n] > *').count(), 0);
});

test('loading version information keeps the same globe button and its open menu', async t => {
  const { url, page } = await fixture(t);
  if (!page) return;
  const release = Promise.withResolvers<void>();
  await page.route('**/api/version', async route => {
    await release.promise;
    await route.fulfill({ json: { label: 'test' } });
  });
  await page.goto(url);
  const trigger = page.locator('.language-picker');
  await trigger.click();
  const original = await trigger.elementHandle();
  release.resolve();
  await page.locator('.app-version').waitFor();
  assert.ok(await trigger.evaluate((el, previous) => el === previous, original));
  const menu = page.locator('#language-menu');
  assert.ok(await menu.isVisible());
  assert.ok(await menu.evaluate(el =>
    Math.abs(el.getBoundingClientRect().right - document.querySelector('.language-picker')!.getBoundingClientRect().right) < 1));
  await menu.locator('[data-language="en"]').click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
});

test('the globe menu is keyboard accessible and stays on screen in both workbenches', async t => {
  const { url, page } = await fixture(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.setViewportSize({ width: 320, height: 568 });
  for (const path of ['/', '/studio']) {
    await page.goto(url + path);
    if (path === '/studio') {
      await page.locator('#task-dialog[open]').waitFor();
      await page.keyboard.press('Escape');
    }
    const trigger = page.locator('.language-picker');
    const menu = page.locator('#language-menu');
    assert.ok(await trigger.evaluate(el => el.textContent?.trim() === '' && getComputedStyle(el).borderWidth === '0px'));
    await trigger.press('Enter');
    await menu.waitFor();
    assert.ok(await menu.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const triggerRect = document.querySelector('.language-picker')!.getBoundingClientRect();
      return Math.abs(rect.right - triggerRect.right) < 1 && rect.top >= triggerRect.bottom &&
        rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    }));
    assert.ok(await menu.locator('[aria-checked="true"]').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await trigger.click();
    await page.mouse.click(4, 4);
    await menu.waitFor({ state: 'hidden' });
    await trigger.press('Space');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await selectLanguage(page, 'auto');
  }
});

test('workbench and Studio share the language without discarding unsaved settings', async t => {
  const { url, page } = await fixture(t, 'en-US');
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(`${url}/?page=config`);
  const selected = '#language-menu [aria-checked="true"]';
  assert.equal(await page.locator(selected).getAttribute('data-language'), 'auto');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  const field = page.locator('[data-env-model]:enabled').first();
  await field.fill('example-model');
  await selectLanguage(page, 'zh-CN');
  assert.equal(await field.inputValue(), 'example-model');

  const [studio] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => { window.open('/studio'); }),
  ]);
  studio.setDefaultTimeout(8000);
  await studio.setViewportSize({ width: 320, height: 800 });
  await studio.locator('#task-dialog[open]').waitFor();
  await studio.keyboard.press('Escape');
  assert.equal(await studio.locator(selected).getAttribute('data-language'), 'zh-CN');
  await page.locator('[data-action="settings"]').click();
  const directory = page.locator('#settings-directory');
  await directory.fill('unsaved-folder');
  for (const lang of ['zh-CN', 'en']) {
    if (lang === 'en') await selectLanguage(studio, 'auto');
    await page.waitForFunction(lang => document.documentElement.lang === lang, lang);
    assert.equal(await directory.inputValue(), 'unsaved-folder');
    assert.equal(await page.locator('#settings-dialog h2').textContent(), translate('settingsDialog.title', { lng: lang }));
    assert.equal(await studio.locator('#rig-tab').textContent(), translate('studio.rig', { lng: lang }));
    assert.ok(await studio.locator('body > header').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.locator(selected).getAttribute('data-language'), 'auto');
  assert.equal(await field.inputValue(), 'example-model');
  assert.ok(await page.locator('[data-env-save]').isEnabled());
});

test('configuration fields, save controls and long knowledge paths remain accessible', async t => {
  const { url, page } = await fixture(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(`${url}/?page=config`);
  for (const viewport of [{ width: 390, height: 800 }, { width: 667, height: 375 }, { width: 320, height: 800 }]) {
    await page.setViewportSize(viewport);
    await selectLanguage(page, viewport.width === 390 ? 'zh-CN' : 'en');
    await page.locator('[data-env-section="llm"]').click();
    const last = page.locator('.env-field').last();
    await last.locator('input').first().click({ trial: true });
    assert.ok(await last.evaluate(field => {
      const rect = field.getBoundingClientRect();
      const panel = document.querySelector('.env-main')!.getBoundingClientRect();
      return rect.top < panel.bottom && panel.bottom <= document.querySelector('.env-savebar')!.getBoundingClientRect().top + 1;
    }));
    await page.locator('[data-env-save]').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('.env-savebar button').evaluateAll(buttons => buttons.every(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    })));
    await page.locator('[data-env-section="image"]').click();
  }
  const file = 'part-layering/references/' + 'long-filename-'.repeat(5) + '.md';
  await page.route('**/api/config/versions?*', r => r.fulfill({ json: { git: true, commits: [] } }));
  await page.route('**/api/config/files?*', r => r.fulfill({ json: { directory: '/' + 'directory-'.repeat(10), paths: [file] } }));
  await page.route('**/api/config/content?*', r => r.fulfill({ json: { text: '# Example' } }));
  await page.locator('[data-config-mode="files"]').click();
  await page.locator('.config-file-heading').waitFor();
  for (const width of [390, 640]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.locator('.config-file-heading code').evaluate(el =>
      el.getBoundingClientRect().bottom <= document.querySelector('.config-tabs')!.getBoundingClientRect().top));
  }
});

test('Studio keeps the controls inside the viewport just above the single-column breakpoint', async t => {
  const { url, page } = await fixture(t);
  if (!page) return;
  await page.setViewportSize({ width: 768, height: 800 });
  await page.goto(`${url}/studio`);
  assert.ok(await page.locator('aside.controls').evaluate(el => el.getBoundingClientRect().right <= innerWidth));
});
