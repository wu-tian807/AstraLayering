import { openDocument } from './document-loader.js';
import { loadImage } from './renderer.js';
import { artifactResponse, ProjectSession, revision } from './project-discovery.js';

export async function imageFromBlob(blob) {
  const url = URL.createObjectURL(blob);
  try { return await loadImage(url); }
  finally { URL.revokeObjectURL(url); }
}

async function readBase(project, signal) {
  const file = project.files.document;
  const response = await artifactResponse(project.folder, file, signal);
  const source = await openDocument(new File([await response.blob()], file.path.split('/').at(-1)), signal);
  const color = await imageFromBlob(source.color);
  return { source, color };
}

export async function readMaps(session, project, color, retryConflict) {
  async function read(name) {
    return session.update(name, project.files[name], async entry => {
      if (!entry?.available) return null;
      const response = await artifactResponse(project.folder, entry);
      if (name === 'bindings') {
        const value = await response.json();
        const strings = ids => Array.isArray(ids) && ids.every(id => typeof id === 'string');
        if (![1, 2].includes(value?.version) || !Array.isArray(value.shadows) || !value.shadows.every(s =>
          s && typeof s.shadowLayerUuid === 'string' && strings(s.receiverPartIds ?? [s.receiverPartId]) &&
          [s.casterLayerUuids, s.receiverLayerUuids].every(ids => ids == null || strings(ids)))) throw Error('投影关系产物无效');
        return { ...value, shadows: value.shadows.map(s => ({ ...s, receiverPartIds: s.receiverPartIds ?? [s.receiverPartId] })) };
      }
      const blob = await response.blob(), image = await imageFromBlob(blob);
      if (image.width !== color.width || image.height !== color.height) throw Error('贴图与当前画稿尺寸必须完全一致');
      return { blob, image };
    });
  }
  await deliveries(['normal', 'depth', 'bindings'].map(read), retryConflict);
  return Object.fromEntries(['normal', 'depth', 'bindings'].map(k => [k, session.artifacts.get(k)?.value ?? null]));
}

// Settle siblings before rediscovery so an older delivery cannot overtake its retry.
export async function deliveries(tasks, retryConflict = true) {
  const results = await Promise.allSettled(tasks);
  for (const r of results) if (r.status === 'rejected' && (retryConflict || ![409, 412].includes(r.reason.status))) throw r.reason;
}

export async function prepareDocument(project, selection, retryConflict, signal) {
  const session = new ProjectSession(project, selection);
  let base;
  try { base = await readBase(project, signal); }
  catch (error) {
    signal?.throwIfAborted();
    if ((retryConflict && [409, 412].includes(error.status)) || !project.baseFiles?.document.available ||
        project.baseFiles.document.path === project.files.document.path) throw error;
    session.rejectedDocument = revision(project.files.document);
    project = session.project = fallbackProject(project, error.message);
    base = await readBase(project, signal);
  }
  const maps = await readMaps(session, project, base.color, retryConflict);
  await session.update('document', project.files.document, () => {});
  const source = { ...base.source, project, selection: session.selection, docId: session.docId,
    normal: maps.normal?.blob, depth: maps.depth?.blob, shadowBindings: maps.bindings };
  return { session, source, images: { color: base.color, normal: maps.normal?.image, depth: maps.depth?.image } };
}

export function fallbackProject(project, error) {
  return { ...project, files: project.baseFiles, rigDocument: false,
    rig: { ...project.rig, available: false, status: 'error', error } };
}
