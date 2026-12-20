import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveLanguage } from '../i18n.js';

test('language selection follows browser preferences with a Chinese fallback', () => {
  assert.equal(resolveLanguage('auto', ['ja-JP', 'en-GB', 'zh-CN']), 'en');
  assert.equal(resolveLanguage('auto', ['zh-Hant', 'en-US']), 'zh-CN');
  assert.equal(resolveLanguage('auto', ['fr']), 'zh-CN');
  assert.equal(resolveLanguage('en', ['zh-CN']), 'en');
});

test('English and Chinese UI resources have matching keys and interpolation parameters', async () => {
  async function messages(locale: string) {
    const { default: groups } = await import(`../locales/${locale}.js`) as {
      default: Record<string, Record<string, string>>;
    };
    return Object.entries(groups).flatMap(([group, entries]) =>
      Object.entries(entries).map(([key, value]) => {
        assert.ok(value.trim(), `${locale}: ${group}.${key}`);
        return [group + '.' + key, ...(value.match(/{{[^}]+}}/g) ?? []).sort()];
      })).sort();
  }
  assert.deepEqual(await messages('en'), await messages('zh-CN'));
});
