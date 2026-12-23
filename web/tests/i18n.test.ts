import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STANDARD_PARAM_IDS } from '../../.agents/skills/live2d-maker/shared/deformer/parameter-catalog.js';
import { parameterName, parameterHint, resolveLanguage, t, tHtml } from '../i18n.js';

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

test('catalog display names and hints follow the locale without editing the model', () => {
  assert.equal(STANDARD_PARAM_IDS.size, 23);
  for (const id of STANDARD_PARAM_IDS) {
    const spec = Object.freeze({ id, name: '原名称', description: '原说明' });
    for (const display of [parameterName, parameterHint]) {
      const en = display(spec, 'en')!;
      const zh = display(spec, 'zh-CN')!;
      assert.match(zh, /\p{Script=Han}/u, id);
      assert.doesNotMatch(en, /\p{Script=Han}/u, id);
      assert.ok(en && !en.includes(id) && !zh.startsWith('原'), id);
    }
  }
  const custom = { id: 'ParamSeatLook', name: '回头看 <&>', description: '自定义' };
  for (const lng of ['en', 'zh-CN']) {
    assert.equal(parameterName(custom, lng), custom.name);
    assert.equal(parameterHint(custom, lng), custom.description);
    assert.equal(parameterName({ id: custom.id }, lng), custom.id);
  }
});

test('interpolated UI labels are escaped once at HTML boundaries', () => {
  const options = { value: 'A <B> & "C"', lng: 'en' };
  assert.ok(t('taskDialog.options', options).includes(options.value));
  assert.ok(tHtml('taskDialog.options', options).includes('A &lt;B&gt; &amp; &quot;C&quot;'));
});
