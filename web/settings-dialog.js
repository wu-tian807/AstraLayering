import { t, tHtml, bindLabel, setText, translateElements } from './i18n.js';
import { pickServerPath } from './server-picker.js';

// Software fields share their picker, scan UI, and polling logic.
const software = [
 { name: 'krita', label: 'Krita', scan: 'krita-scan', kind: 'file', note: 'settingsDialog.krita', placeholder: 'settingsDialog.example' },
 { name: 'cubismCore', label: 'Cubism Core', scan: 'cubism-core-scan', kind: 'dir',
   note: 'settingsDialog.core', placeholder: 'settingsDialog.choose' },
];

export function normalizeScanCandidates(scan) {
 const list = Array.isArray(scan?.candidates) && scan.candidates.length
  ? scan.candidates
  : Array.isArray(scan?.found) ? scan.found.map(path => ({ path })) : [];
 const seen = new Set();
 const result = [];
 for (const item of list) {
  if (!item || typeof item.path !== 'string' || !item.path || seen.has(item.path)) continue;
  seen.add(item.path);
  result.push(item.version ? { path: item.path, version: String(item.version) } : { path: item.path });
 }
 return result;
}

export function formatCandidateLabel(label, candidate) {
 return candidate.version ? `${label} ${candidate.version} — ${candidate.path}` : candidate.path;
}

export function createSettings({ get, post, esc, icon, onSaved }) {
 let settings = null;
 const load = async () => (settings = await get('./api/settings'));
 const pick = options => pickServerPath({ get, esc, icon, ...options });

 // Resolves true once saved. `focus` names the field to fill, `error` says why it is asked.
 function show({ focus, error, coreOnly = false } = {}) {
  const dialog = document.querySelector('#settings-dialog');
  return new Promise(async resolve => {
   let saved = false, active = true;
   const polling = new Map();
   try { await load(); } catch (failure) { error = failure.message; }
   const defaults = settings?.defaults ?? {};
   const tools = coreOnly ? software.filter(tool => tool.name === 'cubismCore') : software;
   dialog.innerHTML = `<div class="modal-heading"><div><span class="eyebrow" data-i18n="nav.settings"></span><h2 data-i18n="settingsDialog.title"></h2><p data-i18n="${coreOnly ? 'settingsDialog.trusted' : 'settingsDialog.hint'}"></p></div><button class="icon-button" data-i18n-aria="studio.close" data-close>${icon('close')}</button></div>
   <form class="settings-form">${error ? `<p class="form-error settings-reason">${esc(error)}</p>` : ''}
    ${tools.map(({ name, label, kind, note, placeholder }) => `<label class="field-label" for="settings-${name}">${label} <b data-i18n="${kind === 'file' ? 'settingsDialog.executable' : 'settingsDialog.runtime'}"></b> <span data-i18n="${note}"></span></label>
    <div class="path-field"><input id="settings-${name}" name="${name}" value="${esc(settings?.[name] ?? '')}" data-i18n-placeholder="${placeholder}" ${coreOnly ? 'required' : ''}><button type="button" class="button" data-pick="${name}" data-i18n="taskDialog.browse"></button><button type="button" class="button" data-scan="${name}">${icon('search')}<b data-i18n="settingsDialog.scan"></b></button></div>
    <div class="scan-status" data-scan-status="${name}" aria-live="polite">
     <small class="scan-progress" data-scan-progress hidden></small>
     <small class="status-error" data-scan-error hidden></small>
     <div class="found-dropdown" data-found-dropdown hidden>
      <small class="found-summary" data-found-summary></small>
      <select class="found-select" data-found-select="${name}"><option value=""></option></select>
     </div>
     <small class="scan-empty" data-scan-empty hidden></small>
    </div>`).join('')}
    ${coreOnly ? '' : `<label class="field-label" for="settings-directory"><b data-i18n="settingsDialog.directory"></b> <span data-i18n="settingsDialog.directoryHint"></span></label>
    <div class="path-field"><input id="settings-directory" name="directory" value="${esc(settings?.directory ?? '')}" required><button type="button" class="button" data-pick="directory" data-i18n="taskDialog.browse"></button></div>
    <label class="field-label" for="settings-knowledge"><b data-i18n="settingsDialog.knowledge"></b> <span data-i18n="settingsDialog.knowledgeHint"></span></label>
    <div class="path-field"><input id="settings-knowledge" name="knowledge" value="${esc(settings?.knowledge ?? '')}" placeholder="${esc(defaults.knowledge ?? '')}"><button type="button" class="button" data-pick="knowledge" data-i18n="taskDialog.browse"></button></div>
    <p class="dialog-note" data-i18n="settingsDialog.paths"></p>`}
    <p class="form-error" role="alert"></p>
    <div class="modal-footer"><span></span><button type="button" class="button" data-close data-i18n="taskDialog.cancel"></button><button class="primary" data-i18n="settingsDialog.save"></button></div></form>`;
   translateElements(dialog);
   const form = dialog.querySelector('form');
   const syncSelectByField = new Map();
   const scanFields = tools.map(({ name, label, scan: endpoint }) => {
    const status = dialog.querySelector(`[data-scan-status="${name}"]`), button = dialog.querySelector(`[data-scan="${name}"]`);
    const input = form.elements[name];
    const progressEl = status.querySelector('[data-scan-progress]');
    const errorEl = status.querySelector('[data-scan-error]');
    const dropdownEl = status.querySelector('[data-found-dropdown]');
    const summaryEl = status.querySelector('[data-found-summary]');
    const selectEl = status.querySelector(`[data-found-select="${name}"]`);
    bindLabel(selectEl, () => {
     selectEl.setAttribute('aria-label', t('settingsDialog.results', { label }));
     selectEl.options[0].textContent = t('settingsDialog.chooseVersion', { label });
    });
    const emptyEl = status.querySelector('[data-scan-empty]');
    const optionByPath = new Map();
    let running = false, revision = 0;

    const syncSelect = () => {
     if (document.activeElement === selectEl) return;
     const current = input.value.trim();
     const target = optionByPath.has(current) ? current : '';
     if (selectEl.value !== target) selectEl.value = target;
    };
    syncSelectByField.set(name, syncSelect);

    selectEl.onchange = () => {
     if (selectEl.value) input.value = selectEl.value;
    };
    input.oninput = syncSelect;

    const draw = scan => {
     if (!active) return;
     running = Boolean(scan.running);
     bindLabel(progressEl, () => {
      const buttonHtml = running ? icon('stop') + tHtml('settingsDialog.stop') : icon('search') + tHtml('settingsDialog.scan');
      if (button.innerHTML !== buttonHtml) button.innerHTML = buttonHtml;

      const progressText = running
       ? t('settingsDialog.scanning', { value: scan.current || '…', scanned: scan.scanned })
       : scan.finishedAt
        ? t('settingsDialog.checked', { value: scan.stopped ? t('settingsDialog.stopped') : scan.error ? t('settingsDialog.failed') : t('settingsDialog.done'), scanned: scan.scanned })
        : '';
      progressEl.textContent = progressText;
      progressEl.hidden = !progressText;
     });

     errorEl.textContent = scan.error ?? '';
     errorEl.hidden = !scan.error;

     const candidates = normalizeScanCandidates(scan);
     const nextPaths = new Set(candidates.map(item => item.path));
     for (const [path, option] of optionByPath) {
      if (!nextPaths.has(path)) {
       option.remove();
       optionByPath.delete(path);
      }
     }
     for (const candidate of candidates) {
      const text = formatCandidateLabel(label, candidate);
      const existing = optionByPath.get(candidate.path);
      if (existing) {
       if (existing.textContent !== text) existing.textContent = text;
      } else {
       const option = document.createElement('option');
       option.value = candidate.path;
       option.textContent = text;
       selectEl.appendChild(option);
       optionByPath.set(candidate.path, option);
      }
     }
     if (candidates.length) {
      dropdownEl.hidden = false;
      setText(summaryEl, 'settingsDialog.found', { candidates: candidates.length });
      syncSelect();
     } else {
      dropdownEl.hidden = true;
      setText(summaryEl, null);
      if (selectEl.value !== '') selectEl.value = '';
     }

     const showEmpty = !running && Boolean(scan.finishedAt) && !scan.stopped && !scan.error && !candidates.length;
     setText(emptyEl, 'settingsDialog.missing', { label });
     emptyEl.hidden = !showEmpty;

     clearTimeout(polling.get(name));
     if (running && dialog.open) polling.set(name, setTimeout(loadScan, 700));
    };
    const loadScan = () => {
     const request = ++revision;
     return get(`./api/${endpoint}`).then(scan => { if (request === revision) draw(scan); }, failure => {
      if (!active || request !== revision) return;
      errorEl.textContent = failure.message;
      errorEl.hidden = false;
      if (running && dialog.open) polling.set(name, setTimeout(loadScan, 700));
     });
    };
    button.onclick = async () => {
     button.disabled = true;
     clearTimeout(polling.get(name)); revision++;
     try { draw(await post(endpoint, { action: running ? 'stop' : 'start' })); }
     catch (failure) {
      form.querySelector('[role="alert"]').textContent = failure.message;
      if (active && dialog.open) await loadScan();
     }
     finally { button.disabled = false; }
    };
    return loadScan;
   });
   const titles = { cubismCore: 'settingsDialog.corePath', krita: 'settingsDialog.kritaPath', directory: 'settingsDialog.taskPath', knowledge: 'settingsDialog.knowledgePath' };
   dialog.querySelectorAll('[data-pick]').forEach(button => button.onclick = async () => {
    const field = form.elements[button.dataset.pick];
    const path = await pick({ kind: tools.find(tool => tool.name === field.name)?.kind ?? 'dir', path: field.value.trim() || (field.name === 'knowledge' ? defaults.knowledge : ''), titleKey: titles[field.name] });
    if (path) {
     field.value = path;
     syncSelectByField.get(field.name)?.();
    }
   });
   form.onsubmit = async event => {
    event.preventDefault();
    const fields = new FormData(form), button = form.querySelector('.primary');
    button.disabled = true; form.querySelector('[role="alert"]').textContent = '';
    try {
     const changes = { directory: settings.directory };
     for (const [name, value] of fields) {
      if (name === 'cubismCore' && !coreOnly && value.trim() === (settings.cubismCore ?? '')) continue;
      changes[name] = value.trim();
     }
     settings = await post('settings', changes);
     saved = true; await onSaved(settings); dialog.close();
    } catch (failure) { form.querySelector('[role="alert"]').textContent = failure.message; }
    finally { button.disabled = false; }
   };
   dialog.querySelectorAll('[data-close]').forEach(button => button.onclick = () => dialog.close());
   dialog.addEventListener('close', () => { active = false; for (const timer of polling.values()) clearTimeout(timer); resolve(saved); }, { once: true });
   dialog.showModal();
   if (focus) form.elements[focus]?.focus();
   scanFields.forEach(loadScan => loadScan());
  });
 }

 // A refused software path opens its global field before retrying the start.
 async function withSoftware(run) {
  const selected = {};
  for (;;) {
   try { return await run(selected); }
   catch (error) {
    const focus = error.krita ? 'krita' : undefined;
    if (!focus || !await show({ focus, error: error.message })) throw error;
    selected[focus] = settings[focus];
   }
  }
 }
 return { load, show, pick, withSoftware, current: () => settings };
}
