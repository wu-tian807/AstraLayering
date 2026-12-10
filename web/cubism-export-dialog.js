export function openCubismExport(task, name, notify) {
  const dialog = document.querySelector('#cubism-export-dialog');
  dialog.innerHTML = `<div class="modal-heading"><div><h1 id="cubism-export-title">导出 Cubism</h1>
    <p>目标版本为 Cubism 5.3 或更新版本。</p></div></div>
    <form method="dialog">
      <div class="cubism-export-fields">
        <label class="field-label">格式
          <select name="format" autofocus><option value="cmo3">可编辑工程（.cmo3）</option><option value="moc3">运行时包（.zip）</option></select>
        </label>
        <label class="field-label">变形器
          <select name="mode"><option value="hybrid">混合</option><option value="bake">顶点烘焙</option><option value="fit">拟合 Warp</option></select>
        </label>
        <label><input type="checkbox" name="nativeRanges"> 保留 AstraLayering 参数范围</label>
        <p class="cubism-export-status" role="status"></p>
        <ul class="cubism-export-issues" hidden></ul>
      </div>
      <div class="modal-footer">
        <button type="submit" value="cancel" class="button">关闭</button>
        <button type="button" data-check class="primary">预检</button>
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
    issues.replaceChildren(...value.diagnostics.map(issue => {
      const row = document.createElement('li');
      row.textContent = issue.message;
      return row;
    }));
    issues.hidden = !issues.childElementCount;
    status.textContent = value.hasBlocker ? '存在阻塞项' : value.hasLoss ? '有转换损失，请核对后确认下载。' : '预检通过';
    action.textContent = value.hasLoss && !value.hasBlocker ? '接受损失并下载' : value.hasBlocker ? '重新预检' : '下载';
  }

  form.addEventListener('change', () => {
    report = undefined;
    issues.hidden = true;
    status.textContent = '';
    action.textContent = '预检';
  });

  action.onclick = async () => {
    const downloading = report && !report.hasBlocker;
    const query = new URLSearchParams(task);
    query.set('format', format.value);
    query.set('deformerMode', mode.value);
    if (nativeRanges.checked) query.set('keepNativeRanges', '1');
    if (downloading && report.hasLoss) query.set('allowLoss', '1');
    const controls = [action, format, mode, nativeRanges];
    controls.forEach(control => { control.disabled = true; });
    status.textContent = downloading ? '正在导出…' : '正在预检…';
    try {
      const urlPath = `./api/export/cmo3${downloading ? '' : '/inspect'}?${query}`;
      const response = await fetch(urlPath, { signal: controller.signal, cache: 'no-store' });
      if (!downloading || !response.ok) {
        const value = await response.json().catch(() => ({}));
        if (response.ok || response.status === 422 && value.report) showReport(value.report ?? value);
        else throw Error(value.error ?? 'Cubism 导出请求失败');
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name + (query.get('format') === 'cmo3' ? '.cmo3' : '-moc3.zip');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      dialog.close();
      notify('Cubism 导出完成');
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
  dialog.showModal();
}
