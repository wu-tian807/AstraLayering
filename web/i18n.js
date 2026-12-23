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
  const label = tHtml('language.label');
  return `<button type="button" class="language-picker" popovertarget="language-menu" aria-haspopup="menu" aria-label="${label}" title="${label}">
    <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
      <circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.25" ry="9.5"/><path d="M2.5 12h19"/>
    </svg>
  </button>`;
}

export function bindLanguage(refresh) {
  // Keep the popover outside the header that workbench polling patches.
  const menu = document.createElement('div');
  menu.id = 'language-menu';
  menu.popover = 'auto';
  menu.setAttribute('role', 'menu');
  document.body.append(menu);
  const trigger = () => document.querySelector('.language-picker');
  const apply = () => {
    if (menu.matches(':popover-open')) menu.hidePopover();
    document.documentElement.lang = i18n.resolvedLanguage;
    translateElements();
    refresh();
    menu.setAttribute('aria-label', t('language.label'));
    const options = [['auto', tHtml('language.auto')], ['zh-CN', '简体中文'], ['en', 'English']];
    menu.innerHTML = options.map(([value, label]) =>
      `<button type="button" role="menuitemradio" tabindex="-1" data-language="${value}"
        aria-checked="${preference === value}" ${preference === value ? 'autofocus' : ''}>${label}
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m3 8 3 3 7-7"/></svg>
      </button>`).join('');
  };
  const change = async value => {
    preference = value;
    await i18n.changeLanguage(resolveLanguage(value, browserLanguages()));
    apply();
  };
  const positionMenu = () => {
    const rect = trigger().getBoundingClientRect();
    menu.style.top = rect.bottom + 6 + 'px';
    menu.style.right = Math.max(8, document.documentElement.clientWidth - rect.right) + 'px';
  };
  menu.addEventListener('beforetoggle', event => {
    if (CSS.supports('(anchor-name: --language-picker) and (top: anchor(bottom))')) return;
    if (event.newState === 'open') {
      positionMenu();
      window.addEventListener('resize', positionMenu);
      window.addEventListener('scroll', positionMenu);
    } else {
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu);
    }
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab') {
      menu.hidePopover();
      trigger().focus();
      return;
    }
    const items = [...menu.children], index = items.indexOf(event.target);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length].focus();
  });
  menu.addEventListener('click', async event => {
    const value = event.target.closest('[data-language]')?.dataset.language;
    if (!value) return;
    menu.hidePopover();
    try { localStorage.setItem(storageKey, value); } catch { /* Keep the session choice. */ }
    if (value !== preference) await change(value);
    trigger().focus({ preventScroll: true });
  });
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) void change(readPreference());
  });
  window.addEventListener('languagechange', () => { if (preference === 'auto') void change(preference); });
  window.addEventListener('pageshow', event => { if (event.persisted) void change(readPreference()); });
  apply();
}

// Only registered Live2D IDs have built-in display names. Never rewrite the snapshot.
export function parameterName(spec, lng) {
  return Object.hasOwn(zh.parameter, spec.id)
    ? t('parameter.' + spec.id, { lng: lng ?? i18n.resolvedLanguage })
    : spec.name || spec.id;
}

export function parameterHint(spec, lng) {
  return Object.hasOwn(zh.parameterHint, spec.id)
    ? t('parameterHint.' + spec.id, { lng: lng ?? i18n.resolvedLanguage })
    : spec.description;
}

// A live label belongs to its element. Detached panels and closed dialogs need
// no subscription cleanup, and language changes never replace form controls.
const labels = new WeakMap();
export function bindLabel(node, paint) {
  labels.set(node, paint);
  node.setAttribute('data-localized', '');
  paint();
}

export function setText(node, key, options) {
  delete node.dataset.i18n;
  if (!key) {
    labels.delete(node);
    node.removeAttribute('data-localized');
    node.textContent = options ?? '';
    return;
  }
  bindLabel(node, () => { node.textContent = t(key, options); });
}

export function translateElements(root = document) {
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const attr of ['title', 'aria-label', 'placeholder', 'alt']) {
    const key = 'data-i18n-' + (attr === 'aria-label' ? 'aria' : attr);
    for (const node of root.querySelectorAll('[' + key + ']')) node.setAttribute(attr, t(node.getAttribute(key)));
  }
  for (const node of root.querySelectorAll('[data-localized]')) labels.get(node)?.();
}
