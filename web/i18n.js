import { createInstance } from 'i18next';
import zh from './locales/zh-CN.js';
import en from './locales/en.js';

const storageKey = 'astra-layering:language';
const resources = { 'zh-CN': { translation: zh }, en: { translation: en } };

export function resolveLanguage(preference, languages) {
  if (Object.hasOwn(resources, preference)) return preference;
  for (const language of languages) {
    const base = language.toLowerCase().split('-')[0];
    if (base === 'en') return 'en';
    if (base === 'zh') return 'zh-CN';
  }
  return 'zh-CN';
}

function readPreference() {
  try {
    const saved = localStorage.getItem(storageKey);
    return Object.hasOwn(resources, saved) ? saved : 'auto';
  }
  catch { return 'auto'; }
}

let preference = readPreference();
const browserLanguages = () => typeof window === 'undefined' ? [] : navigator.languages;
const i18n = createInstance();
await i18n.init({
  resources, lng: resolveLanguage(preference, browserLanguages()), fallbackLng: 'zh-CN',
  supportedLngs: Object.keys(resources), load: 'currentOnly', returnEmptyString: false,
  // Keep textContent, setAttribute and native dialogs plain. Escape complete messages at HTML boundaries.
  interpolation: { escapeValue: false },
});
export const t = i18n.t.bind(i18n);
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const tHtml = (key, options) => escapeHtml(t(key, options));

export function languagePicker() {
  const options = [['auto', tHtml('language.auto')], ['zh-CN', '简体中文'], ['en', 'English']];
  const label = tHtml('language.label');
  return `<select class="language-picker" aria-label="${label}" title="${label}">
    ${options.map(([value, label]) => `<option value="${value}" ${preference === value ? 'selected' : ''}>${label}</option>`).join('')}
  </select>`;
}

// Only touch explicitly marked UI labels. Project names, logs and user input are data.
export function bindLanguage(refresh) {
  const apply = () => {
    document.documentElement.lang = i18n.resolvedLanguage;
    refresh();
  };
  const change = async value => {
    preference = value;
    await i18n.changeLanguage(resolveLanguage(value, browserLanguages()));
    apply();
  };
  document.addEventListener('change', event => {
    if (!event.target.matches?.('.language-picker')) return;
    const value = event.target.value;
    try { localStorage.setItem(storageKey, value); } catch { /* Keep the session choice. */ }
    void change(value);
  });
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) void change(readPreference());
  });
  window.addEventListener('languagechange', () => { if (preference === 'auto') void change(preference); });
  window.addEventListener('pageshow', event => { if (event.persisted) void change(readPreference()); });
  apply();
}
