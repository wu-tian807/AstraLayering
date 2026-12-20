import type { TestContext } from 'node:test';
import { chromium, type BrowserContextOptions, type LaunchOptions, type Page } from 'playwright';

export async function selectLanguage(page: Page, language: string) {
  await page.locator('.language-picker').click();
  await page.locator(`#language-menu [data-language="${language}"]`).click();
  await page.locator('#language-menu').waitFor({ state: 'hidden' });
}

export async function openPage(t: TestContext, options?: BrowserContextOptions, launch?: LaunchOptions) {
  const browser = await chromium.launch({ headless: true, ...launch }).catch(error => {
    if (!String(error).includes("Executable doesn't exist")) throw error;
    t.skip('Playwright Chromium is unavailable');
    return null;
  });
  if (!browser) return;
  t.after(() => browser.close());
  return browser.newPage(options);
}
