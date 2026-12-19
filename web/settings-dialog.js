import { pickServerPath } from './server-picker.js';

// Software fields share their picker, scan UI, and polling logic.
const software = [
 { name: 'krita', label: 'Krita', scan: 'krita-scan', kind: 'file', note: '绘制、组装、阴影与九轴需要', placeholder: '例如 /usr/bin/krita' },
 { name: 'cubismCore', label: 'Cubism Core', scan: 'cubism-core-scan', kind: 'dir',
   note: '仅用于本机 MOC3 同帧对照，留空自动查找', placeholder: '选择 VTubeStudio.app、VTS、Cubism Editor 或 Native SDK 目录' },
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
   dialog.innerHTML = `<div class="modal-heading"><div><span class="eyebrow">SETTINGS</span><h2>全局设置</h2><p>${coreOnly ? '选择可信的本机安装目录。保存后即可选择模型文件夹。' : '任务默认值用于新任务。Cubism Core 保存后立即用于下一次对照。'}</p></div><button class="icon-button" data-close>${icon('close')}</button></div>
   <form class="settings-form">${error ? `<p class="form-error settings-reason">${esc(error)}</p>` : ''}
    ${tools.map(({ name, label, kind, note, placeholder }) => `<label class="field-label" for="settings-${name}">${label} ${kind === 'file' ? '可执行文件' : '运行库'} <span>${note}</span></label>
    <div class="path-field"><input id="settings-${name}" name="${name}" value="${esc(settings?.[name] ?? '')}" placeholder="${placeholder}" ${coreOnly ? 'required' : ''}><button type="button" class="button" data-pick="${name}">浏览</button><button type="button" class="button" data-scan="${name}">${icon('search')}自动扫描</button></div>
    <div class="scan-status" data-scan-status="${name}" aria-live="polite">
     <small class="scan-progress" data-scan-progress hidden></small>
     <small class="status-error" data-scan-error hidden></small>
     <div class="found-dropdown" data-found-dropdown hidden>
      <small class="found-summary" data-found-summary></small>
      <select class="found-select" data-found-select="${name}" aria-label="${label} 扫描结果"><option value="">请选择扫描到的 ${label} 版本…</option></select>
     </div>
     <small class="scan-empty" data-scan-empty hidden></small>
    </div>`).join('')}
    ${coreOnly ? '' : `<label class="field-label" for="settings-directory">默认运行目录 <span>新任务创建在这里，并追踪其中的任务</span></label>
    <div class="path-field"><input id="settings-directory" name="directory" value="${esc(settings?.directory ?? '')}" required><button type="button" class="button" data-pick="directory">浏览</button></div>
    <label class="field-label" for="settings-knowledge">默认先验知识目录 <span>新任务记录它；已有任务沿用创建时的目录</span></label>
    <div class="path-field"><input id="settings-knowledge" name="knowledge" value="${esc(settings?.knowledge ?? '')}" placeholder="${esc(defaults.knowledge ?? '')}"><button type="button" class="button" data-pick="knowledge">浏览</button></div>
    <p class="dialog-note">运行目录默认是仓库下的 .run/；demos/ 用于导出与展示成果。九轴所需 FFmpeg 由管线自动准备。先验知识目录留空时使用 skill 自带的 knowledge/。</p>`}
    <p class="form-error" role="alert"></p>
    <div class="modal-footer"><span></span><button type="button" class="button" data-close>取消</button><button class="primary">保存设置</button></div></form>`;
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
     const buttonHtml = running ? icon('stop') + '停止扫描' : icon('search') + '自动扫描';
     if (button.innerHTML !== buttonHtml) button.innerHTML = buttonHtml;

     const progressText = running
      ? `正在扫描 ${scan.current || '…'} · 已检查 ${scan.scanned} 项`
      : scan.finishedAt
       ? `${scan.stopped ? '扫描已停止，结果尚不完整' : scan.error ? '扫描失败' : '扫描结束'} · 共检查 ${scan.scanned} 项`
       : '';
     progressEl.textContent = progressText;
     progressEl.hidden = !progressText;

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
      summaryEl.textContent = `已找到 ${candidates.length} 个版本，可下拉选择`;
      syncSelect();
     } else {
      dropdownEl.hidden = true;
      summaryEl.textContent = '';
      if (selectEl.value !== '') selectEl.value = '';
     }

     const showEmpty = !running && Boolean(scan.finishedAt) && !scan.stopped && !scan.error && !candidates.length;
     emptyEl.textContent = showEmpty ? `没有找到 ${label}，请手动选择。` : '';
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
   const titles = { cubismCore: '选择 VTube Studio、Cubism Editor 或 Native SDK 目录', krita: '选择 Krita 可执行文件', directory: '选择默认运行目录', knowledge: '选择先验知识目录' };
   dialog.querySelectorAll('[data-pick]').forEach(button => button.onclick = async () => {
    const field = form.elements[button.dataset.pick];
    const path = await pick({ kind: tools.find(tool => tool.name === field.name)?.kind ?? 'dir', path: field.value.trim() || (field.name === 'knowledge' ? defaults.knowledge : ''), title: titles[field.name] });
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
