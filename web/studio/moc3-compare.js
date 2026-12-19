import { RigRenderer, createRigBitmap } from './rig-renderer.js';

const $ = id => document.getElementById('moc3-' + id);

async function post(action, data) {
  const file = action === 'open';
  const response = await fetch('/api/studio/moc3/' + action, {
    method: 'POST', keepalive: action === 'close',
    headers: { 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? data : JSON.stringify(data),
  });
  if (!response.ok) throw Error((await response.json()).error || 'MOC3 对照失败');
  return action === 'frame' ? response.arrayBuffer() : response.json();
}

const release = session => { if (session) void post('close', { session }).catch(() => {}); };

// Compare complete physics write histories, since several groups can
// contribute to one output. Never step a second physics simulation.
export function physicsCopies(physics, known) {
  const writes = new Map();
  for (const [i, group] of (physics?.PhysicsSettings ?? []).entries()) {
    for (const output of group.Output) {
      const id = output.Destination.Id;
      if (!writes.has(id)) writes.set(id, []);
      writes.get(id).push([i, output.VertexIndex, output.Type, output.Weight, output.Scale, output.Reflect]);
    }
  }
  const result = [];
  for (const [id, rows] of writes) {
    if (known.has(id) || !/^ParamBlendLink\d+$/.test(id)) continue;
    const matches = [...writes].filter(([key, other]) => known.has(key) && JSON.stringify(other) === JSON.stringify(rows));
    if (matches.length === 1) result.push([id, matches[0][0]]);
  }
  return result;
}

async function readPackage(files) {
  const entries = new Map([...files].map(f => [f.webkitRelativePath || f.name, f]));
  const manifests = [...entries.keys()].filter(path => path.endsWith('.model3.json') && !path.includes('/._'));
  if (manifests.length !== 1) throw Error('请选择只含一个 .model3.json 的模型文件夹');
  const name = manifests[0], dir = name.slice(0, name.lastIndexOf('/') + 1);
  const file = path => {
    const result = entries.get(dir + String(path).replaceAll('\\', '/').replace(/^\.\//, ''));
    if (!result) throw Error('模型文件夹缺少 ' + path);
    return result;
  };
  const refs = JSON.parse(await entries.get(name).text()).FileReferences;
  if (!refs?.Moc || !refs.Textures?.length) throw Error('缺少 MOC3 或贴图引用');
  return { name: refs.Moc, moc: file(refs.Moc), textures: refs.Textures.map(file),
    physics: refs.Physics && JSON.parse(await file(refs.Physics).text()) };
}

export function nativeFrame(model, buffer) {
  const values = new Float32Array(buffer), count = model.drawables.length;
  const orders = new Int32Array(buffer, 4 * count, count);
  const dynamic = new Uint32Array(buffer, 40 * count, count);
  let offset = 11 * count;
  const drawables = model.drawables.map((mesh, i) => {
    const positions = new Float32Array(buffer, offset * 4, mesh.uvs.length);
    offset += positions.length;
    for (let j = 0; j < positions.length; j += 2) {
      positions[j] = model.origin[0] + positions[j] * model.ppu;
      positions[j + 1] = model.origin[1] - positions[j + 1] * model.ppu;
    }
    const multiply = 2 * count + 4 * i, screen = 6 * count + 4 * i;
    return { ...mesh, positions, enabled: true, visible: !!(dynamic[i] & 1), opacity: values[i], maskOpacity: 1,
      drawOrder: orders[i], doubleSided: !!(mesh.flags & 4), blendMode: ['normal', 'add', 'multiply'][mesh.flags & 3],
      clip: mesh.masks.length ? { by: mesh.masks, invert: !!(mesh.flags & 8) } : null,
      multiplyColor: values.subarray(multiply, multiply + 3), screenColor: values.subarray(screen, screen + 3) };
  });
  if (offset !== values.length) throw Error('Core 帧长度与网格不一致');
  return { drawables };
}

function capture(canvas, source, background) {
  if (canvas.width !== source.width || canvas.height !== source.height) {
    canvas.width = source.width;
    canvas.height = source.height;
  }
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#868994';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = background || 'transparent';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0);
}

function composite(canvas, before, after, mode, opacity) {
  const { width: w, height: h } = before;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  if (mode === 'pair') {
    ctx.fillStyle = '#20232b';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(before, 0, h / 4, w / 2, h / 2);
    ctx.drawImage(after, w / 2, h / 4, w / 2, h / 2);
    ctx.font = Math.max(12, w / 65) + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e9ecf3';
    ctx.fillText('工作台', w / 4, h / 5);
    ctx.fillText('MOC3 · Cubism Core', 3 * w / 4, h / 5);
  } else {
    ctx.drawImage(before, 0, 0);
    if (mode === 'diff') ctx.globalCompositeOperation = 'difference';
    else ctx.globalAlpha = opacity;
    ctx.drawImage(after, 0, 0);
  }
  ctx.restore();
  canvas.hidden = false;
}

export class Moc3Compare {
  constructor(panel, signal) {
    this.panel = panel;
    this.epoch = 0;
    $('open').addEventListener('click', async () => {
      const epoch = this.epoch;
      $('open').disabled = true;
      try {
        const { available } = await post('locate', {});
        if (epoch !== this.epoch || signal.aborted) return;
        if (!available && !await panel.configureCore()) return;
        if (epoch !== this.epoch || signal.aborted) return;
        if (navigator.userActivation?.isActive === false) {
          $('status').hidden = false;
          $('status').textContent = '运行库已就绪，请再点一次「MOC3 对照」选择文件夹';
          return;
        }
        $('files').click();
      } catch (error) {
        if (epoch === this.epoch) {
          $('status').hidden = false;
          $('status').textContent = error.message;
        }
      } finally {
        if (epoch === this.epoch) $('open').disabled = false;
      }
    }, { signal });
    $('files').addEventListener('change', e => {
      const files = [...e.target.files];
      e.target.value = '';
      if (files.length) void this.open(files);
    }, { signal });
    $('close').addEventListener('click', () => this.close(), { signal });
    $('mode').addEventListener('change', () => {
      $('opacity').hidden = $('mode').value !== 'overlay';
      panel.requestDraw();
    }, { signal });
    $('opacity').addEventListener('input', () => panel.requestDraw(), { signal });
    window.addEventListener('pagehide', () => this.close(), { signal });
  }

  close(error) {
    this.epoch++;
    release(this.current?.session);
    this.current?.renderer.dispose();
    this.current = null;
    $('output').hidden = $('controls').hidden = true;
    $('status').textContent = error?.message ?? '';
    $('status').hidden = !error;
    $('open').disabled = false;
  }

  async open(files) {
    this.close();
    const epoch = this.epoch;
    const textures = new Map();
    let session, renderer;
    $('status').hidden = false;
    $('status').textContent = '正在载入本机 Cubism Core…';
    $('open').disabled = true;
    try {
      const pack = await readPackage(files);
      if (epoch !== this.epoch) return;
      const response = await post('open', pack.moc);
      session = response.session;
      if (epoch !== this.epoch) return;
      const model = response.model, snapshot = this.panel.snapshot;
      if (model.canvas.some((v, i) => Math.abs(v - snapshot.canvas[i]) > .5)) throw Error('模型画布尺寸与当前项目不同');
      const params = new Set(snapshot.parameters.parameters.map(p => p.id));
      const links = physicsCopies(pack.physics, params);
      const missing = [...params].filter(id => !model.params.includes(id));
      const extra = model.params.filter(id => !params.has(id) && !links.some(([to]) => to === id));
      if (params.size && missing.length === params.size) throw Error('MOC3 与当前项目没有同名参数');
      for (const [id, file] of pack.textures.entries()) {
        textures.set(String(id), await createRigBitmap(file));
        if (epoch !== this.epoch) return;
      }
      for (const mesh of model.drawables) {
        mesh.textureId = String(mesh.textureId);
        if (!textures.has(mesh.textureId)) throw Error('MOC3 使用了清单外的贴图');
        mesh.uvs = Float32Array.from(mesh.uvs, (v, i) => i % 2 ? 1 - v : v);
        mesh.indices = Uint32Array.from(mesh.indices);
      }
      renderer = new RigRenderer(document.createElement('canvas'));
      renderer.setTextures(model.canvas, textures);
      this.current = { renderer, session, model, links, before: document.createElement('canvas'), after: document.createElement('canvas') };
      $('status').textContent = pack.name + (missing.length || extra.length ? ' · 未匹配参数 ' + [...missing, ...extra].join('、') : '');
      $('controls').hidden = $('open').disabled = false;
      this.panel.requestDraw();
    } catch (error) {
      if (epoch === this.epoch) this.close(error);
    } finally {
      if (this.current?.session !== session || !session) {
        release(session);
        if (renderer) renderer.dispose();
        else for (const bitmap of textures.values()) bitmap.close?.();
      }
    }
  }

  async draw(solved, rect, appearance) {
    const current = this.current;
    if (!current) return;
    if (current.busy) { current.redraw = true; return; }
    current.busy = true;
    try {
      const { session, model, links, renderer, before, after } = current;
      const source = this.panel.stage.canvas, background = this.panel.stage.settings?.background ?? source.style.backgroundColor;
      // Copy synchronously before yielding. A delayed Core result belongs to
      // this exact image, even while the next motion frame is already running.
      capture(before, source, background);
      const params = { ...solved };
      for (const [to, from] of links) if (Number.isFinite(params[from])) params[to] = params[from];
      const parts = Object.fromEntries(appearance?.parts ?? []);
      const missing = Object.keys(parts).filter(id => !model.parts?.includes(id));
      if (missing.length) $('status').textContent = 'MOC3 未匹配部件 ' + missing.join('、');
      const data = await post('frame', { session, params, parts });
      if (current !== this.current) return;
      const canvas = renderer.renderer.domElement;
      if (canvas.width !== before.width || canvas.height !== before.height) {
        renderer.renderer.setSize(before.width, before.height, false);
      }
      renderer.renderFrame({ ...nativeFrame(model, data), modelOpacity: appearance?.opacity }, rect);
      capture(after, canvas, background);
      composite($('output'), before, after, $('mode').value, $('opacity').valueAsNumber / 100);
    } catch (error) {
      if (current === this.current) this.close(error);
    } finally {
      current.busy = false;
      if (current === this.current && current.redraw) {
        current.redraw = false;
        this.panel.requestDraw();
      }
    }
  }
}
