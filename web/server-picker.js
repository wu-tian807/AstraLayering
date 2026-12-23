import { t, bindLabel, translateElements } from './i18n.js';
// The server-side path picker. The workbench may run on a remote host, so paths are
// browsed through /api/fs instead of the browser's own file chooser, which sees only
// the viewer's machine. Resolves the chosen absolute path, or undefined when cancelled.
export function pickServerPath({ get, esc, icon, kind, path, titleKey, noteKey }) {
 const dialog = document.querySelector('#picker-dialog');
 return new Promise(resolve => {
  let listing = null, selected = '', chosen;
  const go = async target => {
   try {
    listing = await get('./api/fs?' + new URLSearchParams({ kind, path: target ?? '' }));
    selected = listing.selected ?? '';
    draw();
   } catch (error) { dialog.querySelector('.form-error').textContent = error.message; }
  };
  const join = name => listing.path.replace(/[\\/]$/, '') + listing.separator + name;
  const draw = () => {
   dialog.innerHTML = `<div class="modal-heading"><div><h2 data-i18n="${esc(titleKey)}"></h2><p></p></div><button class="icon-button" data-i18n-aria="studio.close" data-close>${icon('close')}</button></div>
   <div class="picker-bar">${listing.roots.map(root => `<button type="button" class="button" data-go="${esc(root)}">${esc(root)}</button>`).join('')}<button type="button" class="button" data-go="${esc(listing.home)}" data-i18n="serverPicker.home"></button><button type="button" class="button" data-go="${esc(listing.parent ?? '')}" ${listing.parent ? '' : 'disabled'} data-i18n="serverPicker.parent"></button></div>
   <form class="picker-path"><input name="path" value="${esc(listing.path)}" data-i18n-aria="serverPicker.path"><button class="button" data-i18n="serverPicker.go"></button></form>
   <div class="picker-list">${listing.entries.length ? listing.entries.map(entry => `<button type="button" data-entry="${esc(entry.name)}" data-dir="${entry.dir}" class="${entry.name === selected ? 'active' : ''}">${icon(entry.dir ? 'folder' : 'file')}<span>${esc(entry.name)}</span></button>`).join('') : `<p class="dialog-note" data-i18n="serverPicker.empty"></p>`}</div>
   <p class="form-error"></p><div class="modal-footer"><span ${kind === 'file' && !selected ? 'data-i18n="serverPicker.chooseFile"' : ''}>${esc(kind === 'dir' ? listing.path : selected ? join(selected) : '')}</span><button type="button" class="button" data-close data-i18n="taskDialog.cancel"></button><button type="button" class="primary" data-choose ${kind === 'file' && !selected ? 'disabled' : ''} data-i18n="${kind === 'dir' ? 'serverPicker.selectFolder' : 'serverPicker.select'}"></button></div>`;
   const note = dialog.querySelector('.modal-heading p');
   bindLabel(note, () => {
    note.textContent = noteKey ? t(noteKey) : t('serverPicker.browse', { value: t(kind === 'dir' ? 'serverPicker.folders' : 'serverPicker.files') });
   });
   translateElements(dialog);
   dialog.querySelectorAll('[data-close]').forEach(button => button.onclick = () => dialog.close());
   dialog.querySelectorAll('[data-go]').forEach(button => button.onclick = () => go(button.dataset.go));
   dialog.querySelector('.picker-path').onsubmit = event => { event.preventDefault(); go(new FormData(event.target).get('path').trim()); };
   dialog.querySelectorAll('[data-entry]').forEach(button => {
    const path = join(button.dataset.entry);
    if (button.dataset.dir === 'true') button.onclick = () => go(path);
    else {
     button.onclick = () => { selected = button.dataset.entry; draw(); };
     button.ondblclick = () => { chosen = path; dialog.close(); };
    }
   });
   dialog.querySelector('[data-choose]').onclick = () => { chosen = kind === 'dir' ? listing.path : join(selected); dialog.close(); };
  };
  dialog.innerHTML = `<p class="dialog-note" data-i18n="workbench.reading"></p><p class="form-error"></p>`;
  dialog.addEventListener('close', () => resolve(chosen), { once: true });
  translateElements(dialog);
  dialog.showModal();
  // A recorded path opens where it is; a missing one falls back to the home directory.
  go(path).then(() => { if (!listing) go(''); });
 });
}
