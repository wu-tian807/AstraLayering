import { t, tHtml } from './i18n.js';

export function openCubismExport(task, name, notify) {
  const dialog = document.querySelector('#cubism-export-dialog');
  dialog.innerHTML = `<div class="modal-heading"><div><h1 id="cubism-export-title">${tHtml('task.cubism')}</h1>
    <p>${tHtml('modelExport.hint')}</p></div></div>
    <form method="dialog">
      <div class="cubism-export-fields">
        <label class="field-label">${tHtml('modelExport.format')}
          <select name="format" autofocus>
            <option value="cmo3">${tHtml('modelExport.cmo3')}</option>
            <option value="moc3">${tHtml('modelExport.moc3')}</option>
            <option value="zipzi">${tHtml('modelExport.zipzi')}</option>
          </select>
        </label>
        <label class="field-label">${tHtml('modelExport.deformers')}
          <select name="mode"><option value="hybrid">${tHtml('modelExport.hybrid')}</option><option value="bake">${tHtml('modelExport.bake')}</option><option value="fit">${tHtml('modelExport.fit')}</option></select>
        </label>
        <label><input type="checkbox" name="nativeRanges"> ${tHtml('modelExport.keepRanges')}</label>
        <p class="cubism-export-status" role="status"></p>
        <ul class="cubism-export-issues" hidden></ul>
      </div>
      <div class="modal-footer">
        <button type="submit" value="cancel" class="button">${tHtml('modelExport.close')}</button>
        <button type="button" data-check class="primary">${tHtml('modelExport.check')}</button>
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  const action = form.querySelector('[data-check]');
  const status = form.querySelector('[role=status]');
  const issues = form.querySelector('ul');
  const { format, mode, nativeRanges } = form.elements;
  let report;
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });

  function showReport(value) {
    report = value;
    issues.replaceChildren(...value.diagnostics.filter(issue => issue.severity !== 'info').map(issue => {
      const row = document.createElement('li');
      row.textContent = issue.message;
      return row;
    }));
    issues.hidden = !issues.childElementCount;
    status.textContent = value.hasBlocker ? t('modelExport.blocked') : t('modelExport.ok');
    action.textContent = value.hasBlocker ? t('modelExport.retry') : t('modelExport.download');
  }

  form.addEventListener('change', () => {
    report = undefined;
    issues.hidden = true;
    status.textContent = '';
    action.textContent = t('modelExport.check');
  });

  action.onclick = async () => {
    const downloading = report && !report.hasBlocker;
    const query = new URLSearchParams(task);
    query.set('format', format.value);
    query.set('deformerMode', mode.value);
    if (nativeRanges.checked) query.set('keepNativeRanges', '1');
    const controls = [action, format, mode, nativeRanges];
    controls.forEach(control => { control.disabled = true; });
    status.textContent = downloading ? t('modelExport.exporting') : t('modelExport.checking');
    try {
      const urlPath = `./api/export/cmo3${downloading ? '' : '/inspect'}?${query}`;
      const response = await fetch(urlPath, { signal: controller.signal, cache: 'no-store' });
      if (!downloading || !response.ok) {
        const value = await response.json().catch(() => ({}));
        if (response.ok || response.status === 422 && value.report) showReport(value.report ?? value);
        else throw Error(value.error ?? t('modelExport.error'));
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name + (format.value === 'moc3' ? '-moc3.zip' : '.' + format.value);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      dialog.close();
      const notes = [t('modelExport.complete')];
      if (response.headers.get('X-Astra-Icon') === 'skipped') notes.push(t('modelExport.skipped'));
      const shadows = Number(response.headers.get('X-Astra-Shadow-Review'));
      if (shadows) notes.push(t('modelExport.shadows', { count: shadows }));
      notify(notes.join(' '));
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
  dialog.showModal();
}
