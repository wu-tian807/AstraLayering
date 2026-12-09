// Projection relations can change which native layers require raw pixels. Replace
// their static meshes without reinstalling the model, its keyforms, or its pose.
import { createNineAxisBitmap } from './nine-axis-render.js';

export async function refreshModelProjections(panel, project, kind, model, bindings) {
  const { doc, version } = panel;
  if (!doc || panel.bindingsVersion === bindings || version !== model?.version) return;
  const query = new URLSearchParams({ folder: project.folder, path: model.path, scene: 'studio' });
  if (bindings) query.set('bindings', bindings);
  const response = await fetch('./api/studio/' + kind + '/materials?' + query);
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.error), { status: response.status });
  if (data.version !== version) throw Object.assign(Error('模型版本已变化'), { status: 409 });
  const urls = data.studioTextures ?? data.textures.slice(data.doc.parts.length);
  const results = await Promise.allSettled(urls.map(async url => {
    if (!url) return null;
    const response = await fetch(url);
    if (!response.ok) throw Error('投影图层贴图读取失败');
    return createNineAxisBitmap(await response.blob());
  }));
  const images = results.map(result => result.status === 'fulfilled' ? result.value : null);
  const error = results.find(result => result.status === 'rejected');
  if (error || doc !== panel.doc || version !== panel.version) {
    for (const image of images) image?.close();
    if (error) throw error.reason;
    return;
  }
  panel.installProjectionLayers(data.studioLayers, images);
  panel.bindingsVersion = bindings;
  panel.updateLayers();
}
