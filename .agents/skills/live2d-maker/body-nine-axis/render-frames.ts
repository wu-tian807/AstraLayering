import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import sharp from 'sharp';
import type { BodyLevel, BodyNineAxis } from '../shared/body-nine-axis-model.js';
import type { BodyBuilt } from './kra-materials.ts';

const shared = join(dirname(fileURLToPath(import.meta.url)), '..', 'shared');
const three = dirname(fileURLToPath(import.meta.resolve('three')));
const origin = 'http://body-nine-axis.local';
export const BODY_BROWSER_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const checker = 'background:#2b2e35;background-image:linear-gradient(45deg,#30333a 25%,transparent 25%,transparent 75%,#30333a 75%),linear-gradient(45deg,#30333a 25%,transparent 25%,transparent 75%,#30333a 75%);background-size:24px 24px;background-position:0 0,12px 12px';

const pageHtml = (width: number, height: number, overlay: string) => `<!doctype html><html><head><style>
html,body{margin:0}
#view{position:relative;overflow:hidden;width:${width}px;height:${height}px;${checker}}
canvas,svg{position:absolute;inset:0}
.body-grid{fill:none;stroke:#6fd1ff;stroke-width:1;opacity:.8}
.body-points circle{fill:#1d3a4a;stroke:#6fd1ff;stroke-width:1.2}
.body-rig line,.body-rig polyline,.body-rig circle{stroke-width:2;stroke:#ffcf72}
.body-rig polyline{fill:none}.body-rig circle{fill:#343021}
.body-rig .ground{stroke:#81ffba;stroke-dasharray:6 4}
</style>
<script type="importmap">{"imports":{"three":"/three.module.js"}}</script></head>
<body><div id="view"><canvas></canvas>${overlay}</div>
<script type="module">
import { BodyNineAxisRenderer, shownBodyParts, createNineAxisBitmap } from '/body-nine-axis-render.js';
try {
  const { doc, headDoc, paintStack, studioLayers, x, y, z, lean, kneeInward, head, showHead, level, masks, only, hidden, frame, bodyTextureIndices, headTextureIndices, studioTextureIndices } = await (await fetch('/args.json')).json();
  const loadImage = async idx => idx < 0 ? null : createNineAxisBitmap(await (await fetch('/texture/' + idx)).blob());
  const bodyImages = await Promise.all(bodyTextureIndices.map(loadImage));
  const headImages = await Promise.all(headTextureIndices.map(loadImage));
  const staticLayers = await Promise.all(studioLayers.map(async (layer, i) => ({ ...layer, image: await loadImage(studioTextureIndices[i]) })));
  const view = new BodyNineAxisRenderer(document.querySelector('canvas'));
  view.renderer.setPixelRatio(1);
  view.renderer.setSize(${width}, ${height}, false);
  view.install(doc, bodyImages, paintStack, headDoc, headImages);
  view.setStaticLayers(staticLayers.filter(l => l.image));
  const shown = shownBodyParts(doc, level, { masks: new Set(masks), hidden: new Set(hidden) });
  const visible = only.length ? new Set([...shown].filter(id => only.includes(id))) : shown;
  view.draw(frame, x, y, z, visible, { head, lean, kneeInward, showHead });
  await new Promise(requestAnimationFrame);
  window.rendered = 'ok';
} catch (error) {
  window.rendered = String(error?.stack ?? error?.message ?? error);
}
</script></body></html>`;

export type BodyRenderParams = {
  doc: BodyNineAxis;
  built: BodyBuilt;
  x?: number;
  y?: number;
  z?: number;
  lean?: number;
  kneeInward?: number;
  head?: { x?: number; y?: number; z?: number };
  showHead?: boolean;
  level?: BodyLevel | 'full';
  masks?: string[];
  only?: string[];
  hidden?: string[];
  crop: [number, number, number, number];
  scale: number;
  overlay?: string;
  session?: Browser;
  signal?: AbortSignal;
};

export function defaultBodyCrop(doc: BodyNineAxis, built: BodyBuilt, showHead: boolean): [number, number, number, number] {
  const fallbackView = doc.canvas ? { x: 0, y: 0, width: doc.canvas[0], height: doc.canvas[1] } : { x: 0, y: 0, width: 512, height: 512 };
  const v = doc.view ?? fallbackView;
  const staticHead = built.studioLayers?.filter(layer => layer.headMounted && !layer.groupMask) ?? [];
  if (showHead && staticHead.length) {
    const left = Math.min(v.x, ...staticHead.map(l => l.bounds[0]));
    const top = Math.min(v.y, ...staticHead.map(l => l.bounds[1]));
    const right = Math.max(v.x + v.width, ...staticHead.map(l => l.bounds[0] + l.bounds[2]));
    const bottom = Math.max(v.y + v.height, ...staticHead.map(l => l.bounds[1] + l.bounds[3]));
    return [left, top, right - left, bottom - top];
  }
  return [v.x, v.y, v.width, v.height];
}

export async function renderBodyFrame({
  doc, built, x = 0, y = 0, z = 0, lean = 0, kneeInward = 0, head, showHead = true,
  level = 'full', masks = [], only = [], hidden = [],
  crop, scale, overlay = '', session, signal,
}: BodyRenderParams): Promise<{ png: Buffer; width: number; height: number }> {
  const [x0, y0, cw, ch] = crop;
  const width = Math.round(cw * scale);
  const height = Math.round(ch * scale);
  if (width < 1 || height < 1 || width * height > 16_000_000) {
    throw Error('预览过大或过小，请调整选框或 scale');
  }
  const textureFiles: string[] = [];
  const registerTexture = (path: string | undefined): number => {
    if (!path) return -1;
    const idx = textureFiles.length;
    textureFiles.push(path);
    return idx;
  };
  const bodyTextureIndices = doc.parts.map(p => (p.texture ? registerTexture(built.textures.get(p.texture)) : -1));
  const headTextureIndices = (built.headDoc?.parts ?? []).map(p => (p.texture ? registerTexture(built.headTextures?.get(p.texture)) : -1));
  const studioLayers = built.studioLayers ?? [];
  const studioTextureIndices = studioLayers.map(layer => registerTexture(built.textures.get(layer.texture)));

  signal?.throwIfAborted();
  const browser = session ?? await chromium.launch({ args: BODY_BROWSER_ARGS });
  let tab: Page | undefined;
  try {
    tab = await browser.newPage({ viewport: { width, height } });
    await tab.route(origin + '/**', async route => {
      const path = new URL(route.request().url()).pathname;
      const js = 'text/javascript';
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: pageHtml(width, height, overlay) });
      if (path === '/args.json') {
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            doc,
            headDoc: built.headDoc ?? null,
            paintStack: built.paintStack,
            studioLayers,
            x,
            y,
            z,
            lean,
            kneeInward,
            head,
            showHead,
            level,
            masks,
            only,
            hidden,
            frame: { x0, y0, width: cw, height: ch },
            bodyTextureIndices,
            headTextureIndices,
            studioTextureIndices,
          }),
        });
      }
      if (path.startsWith('/texture/')) {
        const file = textureFiles[Number(path.slice(9))];
        return route.fulfill({ contentType: 'image/png', body: await readFile(file) });
      }
      if (path === '/three.module.js' || path === '/three.core.js') {
        return route.fulfill({ contentType: js, body: await readFile(join(three, path)) });
      }
      if (['/body-nine-axis-render.js', '/body-nine-axis-model.js', '/nine-axis-render.js', '/nine-axis-model.js', '/nine-axis-warp.js'].includes(path)) {
        return route.fulfill({ contentType: js, body: await readFile(join(shared, path)) });
      }
      return route.fulfill({ status: 404 });
    });
    await tab.goto(origin + '/');
    await tab.waitForFunction(() => (globalThis as { rendered?: string }).rendered, undefined, { timeout: 60_000 });
    const rendered = await tab.evaluate(() => (globalThis as { rendered?: string }).rendered);
    if (rendered !== 'ok') throw Error('身体九轴渲染失败：' + rendered);
    const png = await tab.locator('#view').screenshot({ type: 'png' });
    return { png, width, height };
  } finally {
    if (session) await tab?.close();
    else await browser.close();
  }
}

export type ContactTile = { png: Buffer; width: number; height: number; label: string };

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function stitchContactSheet(tiles: ContactTile[], columns: number): Promise<Buffer> {
  const cols = Math.max(1, Math.min(columns, tiles.length));
  const rows = Math.ceil(tiles.length / cols);
  const headerH = 26;
  const cellWidth = Math.max(...tiles.map(t => Math.max(t.width, t.label.length * 8 + 16)));
  const cellHeight = Math.max(...tiles.map(t => t.height)) + headerH;
  const totalW = cellWidth * cols;
  const totalH = cellHeight * rows;
  if (totalW * totalH > 32_000_000) throw Error('多帧预览过大，请减少帧数或缩小尺寸');
  return sharp({
    create: { width: totalW, height: totalH, channels: 4, background: '#20242b' },
  }).composite([
    ...tiles.map((tile, i) => ({
      input: tile.png,
      left: (i % cols) * cellWidth + Math.floor((cellWidth - tile.width) / 2),
      top: Math.floor(i / cols) * cellHeight + headerH,
    })),
    {
      input: Buffer.from(
        `<svg width="${totalW}" height="${totalH}"><g fill="#f1f5f9" font-family="monospace,sans-serif" font-size="13">${tiles.map((tile, i) =>
          `<text x="${(i % cols) * cellWidth + 8}" y="${Math.floor(i / cols) * cellHeight + 18}">${escapeXml(tile.label)}</text>`).join('')}</g></svg>`,
      ),
      left: 0,
      top: 0,
    },
  ]).png().toBuffer();
}
