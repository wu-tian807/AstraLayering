export function openCubismExport(task, name, notify) {
  const dialog = document.querySelector('#cubism-export-dialog');
  dialog.innerHTML = `<div class="modal-heading"><div><h1 id="cubism-export-title">导出 Cubism</h1>
    <p>可编辑工程适用于 Cubism 5.3 及以上版本，运行时包使用 MOC3 v5。</p></div></div>
    <form method="dialog">
      <div class="cubism-export-fields">
        <label class="field-label">格式
          <select name="format" autofocus><option value="cmo3">可编辑工程（.cmo3）</option><option value="moc3">运行时包（.moc3，ZIP 下载）</option></select>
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
    issues.replaceChildren(...value.diagnostics.filter(issue => issue.severity !== 'info').map(issue => {
      const row = document.createElement('li');
      row.textContent = issue.message;
      return row;
    }));
    issues.hidden = !issues.childElementCount;
    status.textContent = value.hasBlocker ? '存在阻塞项' : '预检通过';
    action.textContent = value.hasBlocker ? '重新预检' : '下载';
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
      const notes = ['Cubism 导出完成'];
      if (response.headers.get('X-Astra-Icon') === 'skipped') notes.push('已跳过半身图标');
      const shadows = Number(response.headers.get('X-Astra-Shadow-Review'));
      if (shadows) notes.push(shadows + ' 层投影的显隐组合需要在 MOC3 对照中核对');
      notify(notes.join('，'));
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
  dialog.showModal();
}
