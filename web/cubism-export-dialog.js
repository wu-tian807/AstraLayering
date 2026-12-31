import { t, setText, translateElements } from './i18n.js';

const defaultEndpoints = {
  archive: './api/export',
  cmo3: './api/export/cmo3',
  inspect: './api/export/cmo3/inspect',
};

export function openCubismExport(task, name, notify, endpoints = defaultEndpoints) {
  let dialog = document.querySelector('#cubism-export-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'cubism-export-dialog';
    dialog.setAttribute('aria-labelledby', 'cubism-export-title');
    document.body.append(dialog);
  }
  dialog.innerHTML = `<div class="modal-heading"><div><h1 id="cubism-export-title" data-i18n="task.export"></h1>
    <p data-i18n="modelExport.hint"></p></div></div>
    <form method="dialog">
      <div class="cubism-export-fields">
        <label class="field-label"><b data-i18n="modelExport.format"></b>
          <select name="format" autofocus>
            <option value="cmo3" data-i18n="modelExport.cmo3"></option>
            <option value="moc3" data-i18n="modelExport.moc3"></option>
            <option value="zipzi" data-i18n="modelExport.zipzi"></option>
            <option value="archive" data-i18n="modelExport.archive"></option>
          </select>
        </label>
        <label class="field-label" data-deformer-field><b data-i18n="modelExport.deformers"></b>
          <select name="mode"><option value="hybrid" data-i18n="modelExport.hybrid"></option><option value="bake" data-i18n="modelExport.bake"></option><option value="fit" data-i18n="modelExport.fit"></option></select>
        </label>
        <p class="cubism-export-status" role="status"></p>
        <ul class="cubism-export-issues" hidden></ul>
      </div>
      <div class="modal-footer">
        <button type="submit" value="cancel" class="button" data-i18n="modelExport.close"></button>
        <button type="button" data-check class="primary" data-i18n="modelExport.export"></button>
      </div>
    </form>`;
  translateElements(dialog);
  const form = dialog.querySelector('form');
  const action = form.querySelector('[data-check]');
  const status = form.querySelector('[role=status]');
  const issues = form.querySelector('ul');
  const modeField = form.querySelector('[data-deformer-field]');
  const { format, mode } = form.elements;
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });

  const syncFields = () => {
    modeField.hidden = format.value === 'archive';
  };
  syncFields();

  function showIssues(items) {
    issues.replaceChildren(...items.map(issue => {
      const row = document.createElement('li');
      row.textContent = issue.message;
      return row;
    }));
    issues.hidden = !issues.childElementCount;
  }

  function showBlocked(value) {
    const blockers = value.diagnostics.filter(issue => issue.severity === 'blocker');
    showIssues(blockers.length ? blockers : value.diagnostics.filter(issue => issue.severity !== 'info'));
    setText(status, 'modelExport.blocked');
    setText(action, 'modelExport.retry');
  }

  form.addEventListener('change', () => {
    syncFields();
    issues.hidden = true;
    setText(status, null);
    setText(action, 'modelExport.export');
  });

  action.onclick = async () => {
    const query = new URLSearchParams(task);
    const isArchive = format.value === 'archive';
    if (!isArchive) {
      query.set('format', format.value);
      query.set('deformerMode', mode.value);
    }
    const controls = [action, format, mode];
    controls.forEach(control => { control.disabled = true; });
    issues.hidden = true;
    try {
      if (!isArchive) {
        setText(status, 'modelExport.checking');
        const inspectResponse = await fetch(`${endpoints.inspect}?${query}`, { signal: controller.signal, cache: 'no-store' });
        const inspectValue = await inspectResponse.json().catch(() => ({}));
        if (!inspectResponse.ok) {
          if (inspectResponse.status === 422 && inspectValue.report) { showBlocked(inspectValue.report); return; }
          throw Error(inspectValue.error ?? t('modelExport.error'));
        }
        if (inspectValue.hasBlocker) { showBlocked(inspectValue); return; }
        showIssues((inspectValue.diagnostics ?? []).filter(issue => issue.severity === 'warning'));
      }

      setText(status, 'modelExport.exporting');
      const target = isArchive ? endpoints.archive : endpoints.cmo3;
      const response = await fetch(`${target}?${query}`, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) {
        const value = await response.json().catch(() => ({}));
        if (response.status === 422 && value.report) { showBlocked(value.report); return; }
        throw Error(value.error ?? t('modelExport.error'));
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name + (isArchive ? '.zip' : format.value === 'moc3' ? '-moc3.zip' : '.' + format.value);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      if (issues.hidden) {
        dialog.close();
        notify(t('modelExport.complete'));
      } else {
        setText(status, 'modelExport.complete');
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setText(status, null, error.message);
        setText(action, 'modelExport.retry');
      }
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
  dialog.showModal();
}
