import type { TestContext } from 'node:test';
import type { BrowserContextOptions, LaunchOptions, Page } from 'playwright';
import { launchChromium } from '../../.agents/skills/live2d-maker/shared/chromium.ts';

export async function selectLanguage(page: Page, language: string) {
  await page.locator('.language-picker').click();
  await page.locator(`#language-menu [data-language="${language}"]`).click();
  await page.locator('#language-menu').waitFor({ state: 'hidden' });
}

export async function openPage(t: TestContext, options?: BrowserContextOptions, launch?: LaunchOptions) {
  const browser = await launchChromium({ headless: true, ...launch }).catch(error => {
    if (process.env.GITHUB_ACTIONS === 'true' || !String(error).includes("Executable doesn't exist")) throw error;
    t.skip('Playwright Chromium is unavailable');
    return null;
  });
  if (!browser) return;
  t.after(() => browser.close());
  return browser.newPage({ locale: 'zh-CN', ...options });
}
