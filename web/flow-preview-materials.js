import { createNineAxisBitmap } from './studio/nine-axis-render.js';
import { PhysicsSimulation } from './studio/physics.js';

export async function previewRequest(url, signal, fallback) {
  const response = await fetch(url, { signal });
  if (response.ok) return response;
  const body = await response.json().catch(() => null);
  const reason = typeof body?.error === 'string' && body.error.trim();
  throw Error(reason || fallback);
}

export async function previewTexture(url, signal, fallback) {
  const response = await previewRequest(url, signal, fallback);
  return createNineAxisBitmap(await response.blob());
}

export async function previewPhysics(folder, entry, doc, parameters, signal) {
  const response = await previewRequest('./studio-artifact?' + new URLSearchParams({
    folder, path: entry.path, version: entry.version,
  }), signal, '无法读取物理数据');
  const config = await response.json();
  signal.throwIfAborted();
  const physics = new PhysicsSimulation(config, doc);
  physics.reset(parameters);
  return physics;
}
