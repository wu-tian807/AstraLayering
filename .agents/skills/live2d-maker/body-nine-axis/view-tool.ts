import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import sharp from 'sharp';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { fromTaskPath, taskRootOf, toAgentPath } from '../shared/task-paths.ts';
import {
  BODY_AXIS_LIMIT,
  bodyDescendants,
  bodyKeyformAt,
  bodyNodes,
  evaluateBodyPoints,
  evaluateBodyCoupledPose,
  validateBodyNineAxis,
  type BodyLevel,
  type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import type { BodyBuilt } from './kra-materials.ts';
import { bodyRigPose } from '../shared/body-nine-axis-rig.js';
import type { HeadNineAxis, Point } from '../shared/nine-axis-model.js';
import { readBodyRig } from './rig-tool.ts';
import { readBodyXState } from './x-tool.ts';
import { readBodyZState } from './z-tool.ts';
import { readBodyLeanState } from './lean-tool.ts';

const shared = join(dirname(fileURLToPath(import.meta.url)), '..', 'shared');
const three = dirname(fileURLToPath(import.meta.resolve('three')));
const origin = 'http://body-nine-axis.local';
const browserArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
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
  const { doc, headDoc, paintStack, studioLayers, x, y, z, lean, head, showHead, level, masks, only, hidden, frame, bodyTextureIndices, headTextureIndices, studioTextureIndices } = await (await fetch('/args.json')).json();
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
  view.draw(frame, x, y, z, visible, { head, lean, showHead });
  await new Promise(requestAnimationFrame);
  window.rendered = 'ok';
} catch (error) {
  window.rendered = String(error?.stack ?? error?.message ?? error);
}
</script></body></html>`;

type HeadPose = { x?: number; y?: number; z?: number };
type FrameArgs = { x?: number; y?: number; z?: number; lean?: number; head?: HeadPose };
type ViewArgs = FrameArgs & {
  frames?: FrameArgs[];
  showHead?: boolean;
  coupleHead?: boolean;
  secondaryCoupling?: boolean;
  showRig?: boolean;
  level?: 'body' | 'full';
  crop?: number[];
  scale?: number;
  masks?: string[];
  only?: string[];
  hidden?: string[];
  grid?: string[];
};

function checkAxis(value: unknown, name: string, doc: BodyNineAxis, paramId: string): number {
  const n = value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw Error(`${name} 须为有限数字`);
  const param = doc.parameters?.find(p => p.id === paramId);
  const min = param?.min ?? -BODY_AXIS_LIMIT;
  const max = param?.max ?? BODY_AXIS_LIMIT;
  if (n < min || n > max) throw Error(`${name} 须在 ${min} 至 ${max} 之间`);
  return n;
}

function checkHeadPose(head: unknown) {
  if (head === undefined) return;
  if (!head || typeof head !== 'object' || Array.isArray(head)) throw Error('head 须为 {x?,y?,z?} 对象');
  const { x = 0, y = 0, z = 0 } = head as HeadPose;
  if (![x, y, z].every(v => typeof v === 'number' && Number.isFinite(v))) throw Error('head.x/y/z 须为有限数字');
}

function framePose(args: ViewArgs, doc: BodyNineAxis, headDoc?: HeadNineAxis, allowLean = false) {
  checkHeadPose(args.head);
  for (const axis of ['x', 'y', 'z'] as const) {
    if (args[axis] !== undefined) checkAxis(args[axis], axis, doc, 'ParamBodyAngle' + axis.toUpperCase());
  }
  if (!allowLean && args.lean !== undefined) throw Error('当前步骤不支持 lean 参数');
  const lean = args.lean === undefined ? 0 : checkAxis(args.lean, 'lean', doc, 'ParamBodyDistance');
  return { ...evaluateBodyCoupledPose(doc, headDoc, args, { coupleHead: args.coupleHead, secondaryCoupling: args.secondaryCoupling }), lean };
}

function viewDefinition(allowLean: boolean) {
  const def = toolDefinition('view_body_nine_axis', fileURLToPath(new URL('./tools/', import.meta.url)), allowLean ? [] : ['lean']);
  if (!allowLean) {
    const frames = (def.inputSchema.properties as Record<string, any> | undefined)?.frames;
    if (frames?.items?.properties) delete frames.items.properties.lean;
  }
  return def;
}

export function createBodyViewTool(
  directory: string,
  observationDirectory: string,
  build: () => Promise<BodyBuilt>,
  session?: Browser,
  defaultLevel: 'body' | 'full' = 'full',
  options: { allowLean?: boolean } = {},
): FunctionTool {
  const allowLean = options.allowLean ?? basename(directory) === 'step06_body-lean';
  return {
    ...viewDefinition(allowLean),
    async execute(value, signal, context) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
      const args = value as ViewArgs;
      for (const option of ['coupleHead', 'secondaryCoupling'] as const) {
        if (args[option] !== undefined && typeof args[option] !== 'boolean') throw Error(option + ' 须为布尔值');
      }

      if (args.frames !== undefined) {
        const { frames, x, y, z, lean, head, ...common } = args;
        if (x !== undefined || y !== undefined || z !== undefined || lean !== undefined || head !== undefined) {
          throw Error(allowLean ? 'frames 和顶层 x/y/z/lean/head 不能同时使用' : 'frames 和顶层 x/y/z/head 不能同时使用');
        }
        if (!Array.isArray(frames) || !frames.length || frames.length > 16 || frames.some(f => !f || typeof f !== 'object' || Array.isArray(f))) {
          throw Error(allowLean ? 'frames 须为 1 至 16 个 {x?,y?,z?,lean?,head?}' : 'frames 须为 1 至 16 个 {x?,y?,z?,head?}');
        }
        const snapshot = await build();
        const results: any[] = [];
        const browser = session ?? await chromium.launch({ args: browserArgs });
        try {
          const single = createBodyViewTool(directory, observationDirectory, async () => snapshot, browser, defaultLevel, { allowLean });
          const allowedKeys = allowLean ? ['x', 'y', 'z', 'lean', 'head'] : ['x', 'y', 'z', 'head'];
          for (const frame of frames) {
            signal.throwIfAborted();
            if (Object.keys(frame).some(key => !allowedKeys.includes(key))) {
              throw Error(allowLean ? 'frame 只接受 x、y、z、lean、head' : 'frame 只接受 x、y、z、head');
            }
            const rendered = await single.execute({ ...common, ...frame }, signal, context);
            const info = rendered.contentItems[0];
            if (info.type !== 'inputText') throw Error('身体九轴预览没有返回帧信息');
            results.push(JSON.parse(info.text));
          }
        } finally {
          if (!session) await browser.close();
        }
        const root = context?.root ?? taskRootOf(directory);
        const labelFor = (r: any) => {
          const label = (value: number) => Math.round(value * 100) / 100;
          const d = allowLean && (r.lean || results.some(item => item.lean)) ? ` BD=${label(r.lean ?? 0)}` : '';
          const h = r.head && (args.coupleHead || r.head.x || r.head.y || r.head.z)
            ? ` H(${[r.head.x, r.head.y, r.head.z].map(label).join(',')})` : '';
          return `BX=${label(r.x)} BY=${label(r.y)} BZ=${label(r.z)}${d}${h}`;
        };
        const labels = results.map(labelFor);
        const columns = Math.min(4, results.length);
        const cellWidth = Math.max(...results.map((r, i) => Math.max(r.width, labels[i].length * 8 + 16)));
        const cellHeight = Math.max(...results.map(r => r.height)) + 28;
        if (cellWidth * columns * cellHeight * Math.ceil(results.length / columns) > 32_000_000) {
          throw Error('多帧预览过大，请降低 scale 或减少帧数');
        }
        const sheet = await sharp({
          create: {
            width: cellWidth * columns,
            height: cellHeight * Math.ceil(results.length / columns),
            channels: 4,
            background: '#20242b',
          },
        }).composite([
          ...results.map((result, i) => ({
            input: fromTaskPath(root, result.savedPath),
            left: (i % columns) * cellWidth + Math.floor((cellWidth - result.width) / 2),
            top: Math.floor(i / columns) * cellHeight + 28,
          })),
          {
            input: Buffer.from(
              `<svg width="${cellWidth * columns}" height="${cellHeight * Math.ceil(results.length / columns)}"><g fill="white" font-family="monospace" font-size="13">${labels.map((label, i) => `<text x="${(i % columns) * cellWidth + 8}" y="${Math.floor(i / columns) * cellHeight + 19}">${label}</text>`).join('')}</g></svg>`,
            ),
            left: 0,
            top: 0,
          },
        ]).png().toBuffer();

        const destination = context ? join(context.workspace, 'bitmaps') : observationDirectory;
        await mkdir(destination, { recursive: true });
        const path = join(destination, `${randomUUID()}-body-frames.png`);
        await writeFile(path, sheet);
        return {
          success: true,
          contentItems: [
            {
              type: 'inputText',
              text: JSON.stringify({
                frames: results,
                savedPath: await toAgentPath(root, path),
                document: snapshot.sourceDocument ?? snapshot.doc.source?.document,
                revision: snapshot.sourceRevision,
              }),
            },
            { type: 'inputImage', imageUrl: `data:image/png;base64,${sheet.toString('base64')}` },
          ],
        };
      }

      const built = await build();
      const doc = validateBodyNineAxis(structuredClone(built.doc));
      const { x, y, z, lean, head, channels } = framePose(args, doc, built.headDoc, allowLean);
      const staticHead = built.studioLayers?.filter(layer => layer.headMounted && !layer.groupMask) ?? [];
      const showHead = args.showHead ?? (!!built.headDoc || !!staticHead.length);
      if (args.showRig !== undefined && typeof args.showRig !== 'boolean') throw Error('showRig 须为布尔值');

      const level = args.level ?? defaultLevel;
      const levelIds = doc.levels.map(l => l.id);
      if (typeof level !== 'string' || !levelIds.includes(level)) {
        throw Error(`level 须为 ${levelIds.join('、')} 之一`);
      }

      const maskIds = new Set(doc.parts.filter(p => p.role === 'mask').map(p => p.id));
      const masks = args.masks ?? [];
      if (!Array.isArray(masks) || masks.some(m => !maskIds.has(m))) {
        throw Error(`masks 须为蒙版部件 id：${[...maskIds].join('、') || '本步没有蒙版'}`);
      }

      const fallbackView = doc.canvas ? { x: 0, y: 0, width: doc.canvas[0], height: doc.canvas[1] } : { x: 0, y: 0, width: 512, height: 512 };
      const v = doc.view ?? fallbackView;
      let defaultCrop = [v.x, v.y, v.width, v.height];
      if (showHead && staticHead.length) {
        const left = Math.min(v.x, ...staticHead.map(l => l.bounds[0]));
        const top = Math.min(v.y, ...staticHead.map(l => l.bounds[1]));
        const right = Math.max(v.x + v.width, ...staticHead.map(l => l.bounds[0] + l.bounds[2]));
        const bottom = Math.max(v.y + v.height, ...staticHead.map(l => l.bounds[1] + l.bounds[3]));
        defaultCrop = [left, top, right - left, bottom - top];
      }
      const crop = args.crop ?? defaultCrop;
      if (!Array.isArray(crop) || crop.length !== 4 || crop.some(n => typeof n !== 'number' || !Number.isFinite(n)) || !(crop[2] > 0 && crop[3] > 0)) {
        throw Error('crop 须为 [x,y,width,height]，宽高大于零');
      }
      const scale = args.scale ?? 1;
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.25 || scale > 8) {
        throw Error('scale 须为 0.25 至 8');
      }
      const [x0, y0, cw, ch] = crop;
      const width = Math.round(cw * scale);
      const height = Math.round(ch * scale);
      if (width < 1 || height < 1 || width * height > 16_000_000) {
        throw Error('预览过大或过小，请调整选框或 scale');
      }

      const allNodes = bodyNodes(doc);
      const nodeIds = new Set(allNodes.map(n => n.id));
      const selection = (input: unknown, name: string) => {
        if (input === undefined) return [];
        if (!Array.isArray(input) || input.some(id => !nodeIds.has(id))) throw Error(`${name} 须为部件/变形器 id 数组`);
        return [...new Set(input.flatMap(id => [...bodyDescendants(doc, id)]))];
      };
      const only = selection(args.only, 'only');
      const hidden = selection(args.hidden, 'hidden');

      const gridIds = args.grid ?? [];
      if (!Array.isArray(gridIds) || gridIds.some(id => !nodeIds.has(id))) throw Error('grid 须为部件或变形器 id 列表');
      const curves = new Map<string, Float32Array>();
      const grids = gridIds.map(id => {
        const node = allNodes.find(n => n.id === id)!;
        const pts = evaluateBodyPoints(doc, node, x, y, z, 1, lean);
        const points: number[][] = [];
        for (let i = 0; i < pts.length; i += 2) {
          points.push([Math.round(pts[i] * 10) / 10, Math.round(pts[i + 1] * 10) / 10]);
        }
        curves.set(id, evaluateBodyPoints(doc, node, x, y, z, 5, lean));
        const local = bodyKeyformAt(node, x, y, z, lean);
        const localPoints = points.map((_, i) => [Math.round(local[i * 2] * 10) / 10, Math.round(local[i * 2 + 1] * 10) / 10]);
        return { id, cols: node.cols, rows: node.rows, points, ...(node.parent ? { parent: node.parent, localPoints } : {}) };
      });

      const sx = (val: number) => ((val - x0) * scale).toFixed(1);
      const sy = (val: number) => ((val - y0) * scale).toFixed(1);
      const rigRecord = args.showRig ? await readBodyRig(directory) ?? await readBodyRig(join(dirname(directory), 'step02_body-y')) : undefined;
      const stepName = basename(directory);
      const xDirectory = stepName === 'step05_body-z' || stepName === 'step06_body-lean' ? join(dirname(directory), 'step04_body-x') : directory;
      const zDirectory = stepName === 'step06_body-lean' ? join(dirname(directory), 'step05_body-z') : directory;
      const bodyX = rigRecord ? await readBodyXState(xDirectory) : undefined;
      const bodyZ = rigRecord ? await readBodyZState(zDirectory) : undefined;
      const bodyLean = rigRecord && allowLean ? await readBodyLeanState(directory) : undefined;
      const rig = rigRecord && bodyRigPose(rigRecord, rigRecord.solveY, rigRecord.diagnostics, y,
        bodyX && { value: x, poses: bodyX.solveX, diagnostics: bodyX.diagnostics, plan: bodyX.plan },
        bodyZ && { value: z, poses: bodyZ.solveZ, diagnostics: bodyZ.diagnostics, plan: bodyZ.plan },
        bodyLean && { value: lean, poses: bodyLean.solveLean, diagnostics: bodyLean.diagnostics });
      const rigOverlay = rig ? drawRig(rig, sx, sy, width) : '';
      const overlay = grids.length || rigOverlay
        ? `<svg width="${width}" height="${height}">${grids.map(({ id, cols, rows, points }) => {
            const curve = curves.get(id)!;
            const c = cols * 5 + 1;
            const at = (i: number) => `${sx(curve[i * 2])},${sy(curve[i * 2 + 1])}`;
            let d = '';
            for (let j = 0; j <= rows; j++) { d += 'M'; for (let i = 0; i < c; i++) d += at(j * 5 * c + i) + ' '; }
            for (let i = 0; i <= cols; i++) { d += 'M'; for (let j = 0; j <= rows * 5; j++) d += at(j * c + i * 5) + ' '; }
            return `<path class="body-grid" d="${d}"/><g class="body-points">${points.map(([px, py]) => `<circle cx="${sx(px)}" cy="${sy(py)}" r="3"/>`).join('')}</g>`;
          }).join('')}${rigOverlay}</svg>`
        : '';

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

      signal.throwIfAborted();
      const browser = session ?? await chromium.launch({ args: browserArgs });
      let tab: Page | undefined;
      let data: Buffer;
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
        data = await tab.locator('#view').screenshot({ type: 'png' });
      } finally {
        if (session) await tab?.close();
        else await browser.close();
      }

      signal.throwIfAborted();
      const root = context?.root ?? taskRootOf(directory);
      const destination = context ? join(context.workspace, 'bitmaps') : observationDirectory;
      await mkdir(destination, { recursive: true });
      const savedPath = join(destination, `${randomUUID()}.png`);
      await writeFile(savedPath, data);

      return {
        success: true,
        contentItems: [
          {
            type: 'inputText',
            text: JSON.stringify({
              x,
              y,
              z,
              ...(allowLean ? { lean } : {}),
              head,
              channels,
              showHead,
              level: level as BodyLevel | 'full',
              document: built.sourceDocument ?? doc.source?.document,
              revision: built.sourceRevision,
              crop,
              scale,
              width,
              height,
              savedPath: await toAgentPath(root, savedPath),
              ...(grids.length ? { grid: grids } : {}),
              ...(rig ? { rig } : {}),
            }),
          },
          { type: 'inputImage', imageUrl: `data:image/png;base64,${data.toString('base64')}` },
        ],
      };
    },
  };
}

function drawRig(rig: ReturnType<typeof bodyRigPose>, sx: (x: number) => string, sy: (y: number) => string, width: number) {
  const line = (points: Point[]) => `<polyline points="${points.map(([x, y]) => sx(x) + ',' + sy(y)).join(' ')}"/>`;
  const dot = ([x, y]: Point, radius = 4) => `<circle cx="${sx(x)}" cy="${sy(y)}" r="${radius}"/>`;
  const spine = [rig.pelvis, rig.chest, rig.neckBase, rig.headPivot];
  const legs = Object.values(rig.legs ?? {}).map(leg => {
    const points = [leg.hip, leg.knee, leg.ankle, leg.contact];
    const ground = leg.locked
      ? `<line class="ground" x1="${Number(sx(leg.contact[0])) - width * .14}" x2="${Number(sx(leg.contact[0])) + width * .14}" y1="${sy(leg.contact[1])}" y2="${sy(leg.contact[1])}"/>`
      : '';
    return ground + line([rig.pelvis, ...points]) + points.map(p => dot(p)).join('');
  });
  return `<g class="body-rig">${line(spine)}${spine.map(p => dot(p, p === rig.headPivot ? 6 : 4)).join('')}${legs.join('')}</g>`;
}
