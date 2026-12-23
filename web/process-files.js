import { t } from './i18n.js';
const latestFirst = (a, b, versions) => Number((versions[b] || '0').split(':')[0]) - Number((versions[a] || '0').split(':')[0]) || a.localeCompare(b);

const facialPreviewLabels = () => ({
  step03_mouth: { initial: t('processFiles.mouth'), transition: t('processFiles.transition') },
  step04_brows: { initial: t('processFiles.brows') },
  step06_eyes: { initial: t('processFiles.lids'), smile: t('processFiles.smile'), gaze: t('processFiles.gaze') },
  'step07_eye-physics': { initial: t('processFiles.lashes'), inner: t('processFiles.iris') },
  'step08_facial-vtube': { initial: t('processFiles.tracking') },
  step09_expressions: { initial: t('processFiles.expressions') },
});

// Each review is saved by revision. Keep older versions in process files and
// surface the newest image of each round directly on its step card.
export function facialStepPreviews(files, step, versions = {}, workspace) {
  const labels = facialPreviewLabels()[step];
  if (!labels) return [];
  const root = workspace ? workspace + '/' : `workspace/facial-rig/${step}/`;
  const rounds = new Map();
  let latestDraft;
  for (const path of files) {
    if (!path.startsWith(root)) continue;
    const relative = path.slice(root.length).replace(/^\d+\//, '');
    const round = /^observations\/([a-z]+)-facial-review(?:-[a-f0-9]{12})?\.png$/i.exec(relative)?.[1];
    if (round && Object.hasOwn(labels, round)) {
      const previous = rounds.get(round);
      if (!previous || latestFirst(path, previous, versions) < 0) rounds.set(round, path);
    } else if (/^(?:observations|views)\/[^/]+\.(?:png|jpe?g|webp)$/i.test(relative)
      && (!latestDraft || latestFirst(path, latestDraft, versions) < 0)) {
      latestDraft = path;
    }
  }
  return rounds.size ? Object.entries(labels).flatMap(([round, label]) => rounds.has(round)
    ? [{ path: rounds.get(round), label, kind: 'image' }] : [])
    : latestDraft ? [{ path: latestDraft, label: t('processFiles.latest'), kind: 'image' }] : [];
}

// One listing policy for every workspace folder. Original files and formal
// deliveries remain available; limits apply to the rendered process list.
export function processFileList(files, roots, versions = {}, totalLimit = 1000) {
  const groups = new Map();
  for (const path of files) {
    const root = roots.find(root => root === '' || path.startsWith(root + '/'));
    if (root === undefined) continue;
    const local = path.slice(root ? root.length + 1 : 0), folder = local.includes('/') ? local.slice(0, local.lastIndexOf('/')) : '';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(path);
  }
  const newest = (a, b) => latestFirst(a, b, versions);
  const folders = [...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, paths]) => ({ folder, total: paths.length, files: paths.sort(newest), count: 0 }));
  const total = folders.reduce((sum, folder) => sum + folder.total, 0);
  let remaining = Math.min(totalLimit, total), active = folders;
  // Root files and each actual subfolder share the budget equally. Redistribute
  // unused shares from small folders; remainder slots follow the folder order.
  while (remaining > 0 && active.length) {
    const share = Math.floor(remaining / active.length);
    if (!share) {
      for (const folder of active.slice(0, remaining)) folder.count++;
      remaining = 0;
    } else {
      for (const folder of active) {
        const take = Math.min(share, folder.total - folder.count);
        folder.count += take; remaining -= take;
      }
      active = active.filter(folder => folder.count < folder.total);
    }
  }
  return { total, shown: folders.reduce((sum, folder) => sum + folder.count, 0),
    folders: folders.map(({ folder, total, files, count }) => ({ folder, total, files: files.slice(0, count) })) };
}
