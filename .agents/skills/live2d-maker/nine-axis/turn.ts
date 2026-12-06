import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import sharp from 'sharp';
export { ffmpegPath } from '../shared/ffmpeg.ts';
import { requireUpstream } from '../shared/upstream.ts';
import { readStep, type ChainStep } from '../shared/step-chain.ts';
import { runStepBatch } from '../shared/step-dispatch.ts';
import { taskDirectory } from '../shared/paths.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import type { VideoApi } from '../shared/harness/environment.ts';

// Video production and frame selection have separate step directories. Left crops
// the front once; pitch and corners reuse that registration without recropping.
export const profileAngle = 90, turnSeconds = '5';
const background = 128, margin = 0.06, neckFaces = 0.5;
const terminal = new Set(['completed','succeeded','failed','cancelled','expired']);

export type TurnInput = { color: string; document?: string; source: ChainStep; parts: string[] };
export type Box = { x: number; y: number; size: number };

// The same colour the workbench shows: the delivered shadow mask when it is
// complete, otherwise the assembled character.
export async function resolveTurnInput(name: string, root: string): Promise<TurnInput> {
  const task = taskDirectory(name, root), shadow = join(task, 'shadow/step01_mask');
  const color = join(shadow, 'character-shadowed.png');
  let source: ChainStep;
  if ((await readStep(shadow)).status === 'completed' && await exists(join(shadow, 'character-shadowed.kra'))) {
    source = { id: 'shadow/step01_mask', directory: shadow };
  } else {
    const assembly = join(await requireUpstream(name, 'character-assembly', [{ path: 'step01/character-assembled.kra' }], root), 'step01');
    source = { id: 'character-assembly/step01', directory: assembly };
  }
  const parts = await requireUpstream(name, 'part-layering', [{ path: 'parts/face.svg' }], root);
  const optional = ['hair.svg', 'head_accessories.svg'].map(file => join(parts, 'parts', file));
  return { document: join(source.directory, source.id.startsWith('shadow') ? 'character-shadowed.kra' : 'character-assembled.kra'),
    color: source.id.startsWith('shadow') ? color : join(source.directory, 'character-assembled.png'), source,
    parts: [join(parts, 'parts/face.svg'), ...(await Promise.all(optional.map(async path => await exists(path) ? path : ''))).filter(Boolean)] };
}

async function alphaBounds(svg: string, width: number, height: number) {
  const { data, info } = await sharp(await readFile(svg)).resize(width, height, { fit: 'fill' }).ensureAlpha()
    .extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[y * info.width + x] < 128) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? undefined : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

// A head close-up: from the top of the head to the shoulder line half a face
// below the chin, centred on the face; the shoulders stay as the turn's reference. Long hair does
// not widen it; only the face and head accessories must fit.
export async function upperBodyBox(input: TurnInput, width: number, height: number): Promise<Box> {
  const [face, ...rest] = await Promise.all(input.parts.map(path => alphaBounds(path, width, height)));
  if (!face) throw new Error(`脸部形状为空：${input.parts[0]}`);
  const head = [face, ...rest].filter(b => !!b);
  const sides = [face, ...rest.filter((b, i) => b && !input.parts[i + 1].endsWith('/hair.svg'))].filter(b => !!b);
  const top = Math.min(...head.map(b => b.y0)), left = Math.min(...sides.map(b => b.x0)), right = Math.max(...sides.map(b => b.x1));
  // A bust drawn to the canvas edge has nothing below it; the crop stops at the canvas.
  const bottom = Math.min(height, face.y1 + neckFaces * (face.y1 - face.y0)), cx = (face.x0 + face.x1) / 2;
  const size = Math.ceil(Math.max(bottom - top, 2 * Math.max(cx - left, right - cx)) / (1 - 2 * margin));
  return { x: Math.round(cx - size / 2), y: Math.round(top - size * margin), size };
}

// Outside the canvas and behind the character is plain grey, as the prompt says.
export async function cropUpperBody(color: string | Buffer, box: Box): Promise<Buffer> {
  const image = sharp(Buffer.isBuffer(color) ? color : await readFile(color)), { width = 0, height = 0 } = await image.metadata();
  const left = Math.max(0, box.x), top = Math.max(0, box.y);
  const right = Math.min(width, box.x + box.size), bottom = Math.min(height, box.y + box.size);
  if (right <= left || bottom <= top) throw new Error('上半身裁切框落在画布之外');
  const part = await image.extract({ left, top, width: right - left, height: bottom - top }).png().toBuffer();
  return sharp({ create: { width: box.size, height: box.size, channels: 3, background: { r: background, g: background, b: background } } })
    .composite([{ input: part, left: left - box.x, top: top - box.y }]).removeAlpha().png().toBuffer();
}

const redact = (text: string, api: VideoApi) => text.replaceAll(api.apiKey, '[redacted]').slice(-2000);
class VideoHTTPError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
class IncompleteVideo extends Error {}
const transientCodes = new Set(['ENOTFOUND','EAI_AGAIN','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE',
  'UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET']);
function transientVideoError(error: unknown): boolean {
  if (error instanceof VideoHTTPError) return [408,429,500,502,503,504].includes(error.status);
  if (error instanceof IncompleteVideo) return true;
  if (!error || typeof error !== 'object') return false;
  const value = error as { code?: string; cause?: unknown };
  return transientCodes.has(value.code ?? '') || value.cause !== undefined && transientVideoError(value.cause);
}
async function retryVideoRead<T>(read: () => Promise<T>, label: string, signal: AbortSignal,
  progress: ((message: string) => void) | undefined, retryDelay: number): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await read(); }
    catch (error) {
      if (signal.aborted || attempt >= 2 || !transientVideoError(error)) throw error;
      progress?.(`${label}暂时失败，重试 ${attempt + 1}/2`);
      await delay(retryDelay * 2 ** attempt, undefined, { signal });
    }
  }
}
async function call(api: VideoApi, method: string, path: string, signal: AbortSignal | undefined, body?: unknown) {
  const response = await fetch(api.baseUrl.replace(/\/+$/, '') + path, { method, signal,
    // Keep job receipts readable through gateways that truncate gzip bodies.
    // A POST receipt must be read once so its job ID can be checkpointed.
    headers: { authorization: `Bearer ${api.apiKey}`, 'accept-encoding': 'identity', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new VideoHTTPError(`生视频 ${method} ${path} HTTP ${response.status}：${redact(await response.text(), api)}`, response.status);
  return response;
}

export type VideoResult = { id: string; status: Record<string, unknown>; bytes: Buffer };
export type VideoJob = { version: 1; id: string; requestHash: string };
export type VideoJobStore = { read: () => Promise<VideoJob | undefined>; write: (job: VideoJob) => Promise<void> };
export type VideoGenerationOptions = { signal?: AbortSignal; progress?: (message: string) => void;
  poll?: number; timeout?: number; retryDelay?: number; checkpoint?: VideoJobStore };
function checkVideoJob(value: unknown): VideoJob | undefined {
  const job = value as Partial<VideoJob> | undefined;
  if (job?.version === 1 && typeof job.id === 'string' && job.id.trim()
    && /^[a-f0-9]{64}$/.test(job.requestHash ?? '')) return job as VideoJob;
}
// Business inputs are stable; provider adapters own the wire format.
export async function generateVideo(api: VideoApi, prompt: string, image: Buffer,
  { signal, progress, poll = 10_000, timeout = 30 * 60_000, retryDelay = 1000, checkpoint }: VideoGenerationOptions = {}): Promise<VideoResult> {
  signal = AbortSignal.any([AbortSignal.timeout(timeout), ...signal ? [signal] : []]);
  signal.throwIfAborted();
  const dataUrl='data:image/png;base64,'+image.toString('base64');
  const volc=api.provider==='volcengine', router=api.provider==='openrouter', minimax=api.provider==='minimax';
  const path=volc?'/contents/generations/tasks':minimax?'/v2/video_generation':'/videos';
  const queryPath=minimax?'/v2/query/video_generation':path;
  const routerResolution = api.model === 'minimax/hailuo-3' ? '2K'
    : api.model === 'minimax/hailuo-3-max' ? '768p' : '720p';
  const requestBody=(fixedRatio=false, resolution=routerResolution)=>{
    if (volc || minimax) return {model:api.model,content:[{type:'text',text:prompt},
      {type:'image_url',image_url:{url:dataUrl},role:'first_frame'}],duration:Number(turnSeconds),
      resolution:minimax?'768P':'720p',...(fixedRatio?{ratio:'1:1'}:{}),generate_audio:false};
    if (router) return {model:api.model,prompt,duration:Number(turnSeconds),resolution,
      ...(fixedRatio?{aspect_ratio:'1:1'}:{}),generate_audio:false,
      frame_images:[{type:'image_url',image_url:{url:dataUrl},frame_type:'first_frame'}]};
    return {model:api.model,prompt,seconds:turnSeconds,input_reference:dataUrl};
  };
  const hashRequest=(body:ReturnType<typeof requestBody>)=>createHash('sha256')
    .update(JSON.stringify({provider:api.provider??'openai',baseUrl:api.baseUrl.replace(/\/+$/,''),body})).digest('hex');
  const body=requestBody(), requestHash=hashRequest(body);
  const job=checkVideoJob(await checkpoint?.read());
  const reuse = job && (job.requestHash === requestHash
    || ((volc || router) && job.requestHash === hashRequest(requestBody(true)))
    // A submitted OpenRouter job must still be recoverable after its default changes.
    || (router && routerResolution !== '720p' && [false, true].some(fixedRatio =>
      job.requestHash === hashRequest(requestBody(fixedRatio, '720p')))));
  const query=(id:string)=>retryVideoRead(async()=>{
    const response = await (await call(api,'GET',`${queryPath}/${encodeURIComponent(id)}`,signal)).json() as Record<string,unknown>;
    if (!minimax) return response;
    const task = response?.task as Record<string,unknown> | undefined;
    if (typeof task?.status !== 'string') throw new Error(`生视频查询没有返回任务状态：${redact(JSON.stringify(response),api)}`);
    return task;
  },'生视频查询',signal!,progress,retryDelay);
  let id: string, status: Record<string,unknown>;
  if(reuse){
    id=job.id;progress?.(`续接生视频 ${id}（${api.model}）`);status=await query(id);
  }else{
    status=await (await call(api,'POST',path,signal,body)).json() as Record<string,unknown>;
    id=String((minimax?status?.task_id:status?.id)??'').trim();
    if(!id)throw new Error(`生视频没有返回任务 id：${redact(JSON.stringify(status),api)}`);
    await checkpoint?.write({version:1,id,requestHash});
    progress?.(`已提交生视频 ${id}（${api.model}）`);
  }
  while(!terminal.has(String(status.status))) {
    await delay(poll,undefined,{signal});
    status=await query(id);
  }
  if(status.status!==(volc||minimax?'succeeded':'completed'))throw new Error(`生视频失败：${redact(JSON.stringify(status),api)}`);
  const download=async()=>{
    if(!volc&&!minimax)return call(api,'GET',`/videos/${encodeURIComponent(id)}/content${router?'?index=0':''}`,signal);
    const content=status.content as Record<string,unknown>|undefined;
    const url=minimax?content?.url:content?.video_url;
    if(typeof url!=='string'||!/^https?:\/\//.test(url))throw new Error('生视频没有返回可下载的视频地址');
    // Signed CDN URLs carry their own authorization; never forward the API key.
    const response=await fetch(url,{signal});
    if(!response.ok)throw new VideoHTTPError(`生视频下载 HTTP ${response.status}`,response.status);
    return response;
  };
  try {
    const bytes=await retryVideoRead(async()=>{
      const response=await download(),bytes=Buffer.from(await response.arrayBuffer()),length=Number(response.headers.get('content-length'));
      if(!bytes.length)throw new IncompleteVideo('下载没有产出视频内容');
      if(length&&bytes.length!==length)throw new IncompleteVideo(`下载不完整（${bytes.length}/${length} 字节）`);
      return bytes;
    },'生视频下载',signal,progress,retryDelay);
    return {id,status,bytes};
  }catch(error){throw new Error(`生视频 ${id} 下载失败`,{cause:error});}
}

function run(ffmpeg: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let log = ''; child.stderr.on('data', chunk => { log = (log + chunk).slice(-20_000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(log) : reject(new Error(`ffmpeg 退出码 ${code}：${log.slice(-1500)}`)));
  });
}
// The turn is uniform from the first frame to the last, so frame k of N is at
// k/(N-1) of the way to profile. Frames are counted by decoding, not from container metadata.
export async function extractTurnFrame(ffmpeg: string, video: string, output: string, angle: number, signal?: AbortSignal) {
  const log = await run(ffmpeg, ['-i', video, '-map', '0:v:0', '-f', 'null', '-'], signal);
  const count = Number([...log.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1]);
  if (!(count > 3)) throw new Error(`转头视频帧数无效：${video}`);
  const index = Math.round((count - 1) * angle / profileAngle);
  await run(ffmpeg, ['-y', '-i', video, '-vf', `select=eq(n\\,${index})`, '-frames:v', '1', '-update', '1', output], signal);
  return { frameCount: count, frameIndex: index, angle: index / (count - 1) * profileAngle };
}

// The agent chooses an actual frame or time after viewing candidates.
export async function extractVideoFrame(ffmpeg: string, video: string, output: string,
  position: { frameIndex?: number; timeSeconds?: number }, signal?: AbortSignal) {
  const filter = position.frameIndex !== undefined ? ['-vf', `select=eq(n\\,${position.frameIndex})`] : ['-ss', String(position.timeSeconds)];
  await mkdir(dirname(output), { recursive: true });
  await rm(output, { force: true });
  await run(ffmpeg, ['-y', '-i', video, ...filter, '-frames:v', '1', '-update', '1', output], signal);
}

async function exists(path: string) { return access(path).then(() => true, () => false); }
async function atomic(path: string, bytes: Buffer | string) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, bytes); await rename(tmp, path);
}

export type GenerateVideo = (prompt: string, image: Buffer, options: VideoGenerationOptions) => Promise<VideoResult>;
type Run = { signal?: AbortSignal; progress?: (message: string) => void };
type VideoRecord = { path: string; bytes: number; first?: string; prompt?: string; videoId?: string; status?: Record<string, unknown> };

async function videoRecords(directory: string): Promise<(Partial<Record<VideoName, VideoRecord>> & { model?: string }) | undefined> {
  try { return JSON.parse(await readFile(join(directory, 'videos.json'), 'utf8')); }
  catch (error) {
    // This file describes the outputs; its absence cannot erase an actual MP4.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

// A frame comes back at the video's size; it is brought to the upper body's square.
export async function normalizeView(path: string, size: number): Promise<Buffer> {
  const grey = { r: background, g: background, b: background };
  return sharp(await sharp(await readFile(path)).flatten({ background: grey }).png().toBuffer())
    .resize(size, size, { fit: 'contain', background: grey }).removeAlpha().png().toBuffer();
}

export async function translateFrame(frame: Buffer, x: number, y: number): Promise<Buffer> {
  if (!x && !y) return frame;
  const { data, info: { width, height } } = await sharp(frame).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const shifted = Buffer.alloc(data.length, background), row = width * 3;
  const copyWidth = width - Math.abs(x), copyHeight = height - Math.abs(y);
  if (copyWidth > 0 && copyHeight > 0) {
    const fromX = Math.max(0, -x) * 3, toX = Math.max(0, x) * 3;
    for (let j = 0; j < copyHeight; j++) {
      const start = (j + Math.max(0, -y)) * row + fromX;
      data.copy(shifted, (j + Math.max(0, y)) * row + toX, start, start + copyWidth * 3);
    }
  }
  return sharp(shifted, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

export async function frameOverlay(frame: Buffer, task: string, size: number): Promise<Buffer> {
  const video = join(task, 'nine-axis/step02_video');
  const [cropText, neutralText, front] = await Promise.all([
    readFile(join(video, 'crop.json'), 'utf8'), readFile(join(task, 'nine-axis/step01_preparation/deformers.json'), 'utf8'),
    readFile(join(video, 'upper-body.png')),
  ]);
  const { box } = JSON.parse(cropText) as { box: Box }, { axis } = JSON.parse(neutralText) as { axis: number };
  const axisX = Math.round(axis - box.x);
  if (!Number.isFinite(axisX) || axisX < 0 || axisX >= size) throw Error('正面模型须提供裁框内的固定中轴');
  const pixels = (png: Buffer) => sharp(png).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [base, candidate] = await Promise.all([pixels(front), pixels(frame)]);
  if ([base, candidate].some(({info}) => info.width !== size || info.height !== size)) throw Error('正面和候选帧须使用同一裁框尺寸');
  const blend = base.data;
  for (let i = 0; i < blend.length; i++) blend[i] = Math.round((blend[i] + candidate.data[i]) / 2);
  // A dashed fixed guide keeps shoulders and facial landmarks visible in the blend.
  for (let y = 0; y < size; y++) if (y % 8 < 5) {
    const i = (y * size + axisX) * 3;
    blend.set([0, 220, 255], i);
  }
  return sharp(blend, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
}

// One video saved as <video>.mp4 in the step directory; the record's paths are
// relative to it.
async function takeVideo(directory: string, video: string, prompt: string, image: () => Promise<Buffer>, first: string, generate: GenerateVideo, { signal, progress }: Run, previous?: VideoRecord): Promise<VideoRecord> {
  const mp4 = join(directory, `${video}.mp4`);
  const checkpointFile = join(directory, `${video}.job.json`);
  const checkpoint: VideoJobStore = {
    read: async () => {
      try { return checkVideoJob(JSON.parse(await readFile(checkpointFile, 'utf8'))); }
      catch (error) { if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    },
    write: job => atomic(checkpointFile, JSON.stringify(job, null, 2) + '\n'),
  };
  const existing = await stat(mp4).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (existing?.isFile() && existing.size > 0) {
    progress?.(`${video}：沿用本步已产出的视频`);
    const job = await checkpoint.read();
    return { ...previous, path: `${video}.mp4`, bytes: existing.size, first: previous?.first ?? first,
      prompt: previous?.prompt ?? prompt, ...(previous?.videoId ? {} : job ? {videoId:job.id} : {}) };
  }
  await rm(mp4, { force: true });
  const result = await generate(prompt, await image(), { signal, checkpoint, progress: message => progress?.(`${video}：${message}`) });
  if (!result.bytes.length) throw new Error(`${video} 没有产出视频内容`);
  await atomic(mp4, result.bytes);
  const { url: _url, ...status } = result.status;
  progress?.(`${video} 视频已完成`);
  return { path: `${video}.mp4`, bytes: result.bytes.length, first, prompt, videoId: result.id, status };
}

// Keep each checkpoint until the aggregate metadata is durable. A sibling may
// fail after this video's MP4 is saved; continue can then recover its job ID.
async function clearVideoJobs(directory: string, names: readonly string[]) {
  await Promise.all(names.map(name => rm(join(directory, `${name}.job.json`), { force: true })));
}

// The frame of a video at a view's angle, brought to the upper body's square
// and saved as <output>; the raw frame goes under frames/.
export async function takeFrame(directory: string, output: string, video: string, angle: number, size: number, { signal, ffmpeg }: { signal?: AbortSignal; ffmpeg: string }) {
  const frame = join(directory, 'frames', basename(output));
  await rm(join(directory, output), { force: true }); await mkdir(dirname(frame), { recursive: true });
  const taken = await extractTurnFrame(ffmpeg, video, frame, angle, signal);
  const bytes = await normalizeView(frame, size);
  await atomic(join(directory, output), bytes);
  return { path: output, angle, frame: taken };
}

export const videoNames = ['left', 'up', 'down', 'left-up', 'left-down'] as const;
export type VideoName = typeof videoNames[number];
export const viewsY = ['up', 'down'] as const;
export type ViewY = typeof viewsY[number];
export type VideoPrompts = { turn: string } & Record<ViewY, string>;

// Left owns the original crop, video and reference frame. Each video record
// names its first frame relative to the video step directory.
export async function produceLeftVideo(directory: string, loadInput: () => Promise<TurnInput>, generate: GenerateVideo, prompt: string,
  { signal, progress, model }: Run & { model?: string }) {
  const upperBody = join(directory, 'upper-body.png'), crop = join(directory, 'crop.json');
  if (!await exists(crop) || !await exists(upperBody)) {
    const input = await loadInput(), task = dirname(dirname(directory));
    const { width = 0, height = 0 } = await sharp(input.color).metadata();
    const box = await upperBodyBox(input, width, height);
    await atomic(upperBody, await cropUpperBody(input.color, box));
    await atomic(crop, JSON.stringify({ version: 1, source: toTaskPath(task, input.color),
      parts: input.parts.map(path => toTaskPath(task, path)), canvas: [width, height], box, background }, null, 2) + '\n');
  }
  const { box } = JSON.parse(await readFile(crop, 'utf8')) as { box: Box };
  const run = { signal, progress }, started = Date.now();
  progress?.(`头部裁切 ${box.size}×${box.size}，处理向左转头视频`);
  const cached = await videoRecords(directory);
  const left = await takeVideo(directory, 'left', prompt, () => readFile(upperBody), 'upper-body.png', generate, run, cached?.left);
  await atomic(join(directory, 'videos.json'), JSON.stringify({ version: 1, model: model ?? cached?.model, seconds: turnSeconds, profileAngle,
    input: { path: 'upper-body.png' }, ...(cached ? { up: cached.up, down: cached.down } : {}), left,
    elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2) + '\n');
  await clearVideoJobs(directory, ['left']);
  return box;
}

export async function producePitchVideos(directory: string, front: string, generate: GenerateVideo, prompts: Record<ViewY, string>,
  { signal, progress, model }: Run & { model?: string }) {
  const upperBody = join(front, 'upper-body.png'), started = Date.now();
  const cached = await videoRecords(directory);
  const first = relative(directory, upperBody).split(sep).join('/');
  progress?.('处理抬头、低头绕轴视频，沿用左转步骤的正面裁框');
  const records = await runStepBatch(viewsY.map(view => ({
    id: view,
    async run() {
      const record = await takeVideo(directory, view, prompts[view], () => readFile(upperBody), first, generate, { signal, progress }, cached?.[view]);
      return [view, record] as const;
    },
  })));
  await atomic(join(directory, 'videos.json'), JSON.stringify({ version: 1, model: model ?? cached?.model, seconds: turnSeconds, profileAngle,
    input: { path: first }, ...(directory === front && cached?.left ? { left: cached.left } : {}), ...Object.fromEntries(records),
    elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2) + '\n');
  await clearVideoJobs(directory, viewsY);
}

export async function produceCornerVideos(directory: string, pitch: string, generate: GenerateVideo, prompts: Record<ViewY, string>,
  { signal, progress, model }: Run & { model?: string }) {
  const started = Date.now();
  const cached = await videoRecords(directory);
  progress?.('处理左上、左下转头参考视频');
  const records = await runStepBatch(viewsY.map(view => {
    const corner = `left-${view}` as const, frame = join(pitch, `${view}.png`);
    return {
      id: corner,
      async run() {
        const first = relative(directory, frame).split(sep).join('/');
        const record = await takeVideo(directory, corner, prompts[view], () => readFile(frame), first, generate, { signal, progress }, cached?.[corner]);
        return [corner, record] as const;
      },
    };
  }));
  await atomic(join(directory, 'videos.json'), JSON.stringify({ version: 1, model: model ?? cached?.model, seconds: turnSeconds, profileAngle,
    ...Object.fromEntries(records), elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2) + '\n');
  await clearVideoJobs(directory, viewsY.map(view => `left-${view}`));
}

// The reference frames are chosen by an agent from the left, up and down
// videos and recorded in selected-frames.json; views.json is written from it.
export const turnViews = ['left', ...viewsY] as const;
export type TurnView = typeof turnViews[number];
export const viewOutputs = (views: readonly string[]) => [...views.map(view => `${view}.png`), 'views.json'];
// An agent picks each frame once; frames already delivered are kept as is.
export async function runFrameSelection(directory: string, names: readonly string[], select: () => Promise<void>, videoDirectory = directory) {
  try { await checkSelectedFrames(directory, names, undefined, videoDirectory); return; }
  catch (error) { if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  await select();
  await checkSelectedFrames(directory, names, undefined, videoDirectory);
}

// Each chosen frame names its own video and the normalized <name>.png, with a
// recorded frame position and reason, at the upper body's square size.
export async function checkSelectedFrames(directory: string, names: readonly string[], size?: number, videoDirectory = directory) {
  const selected = JSON.parse(await readFile(join(directory, 'selected-frames.json'), 'utf8'));
  if (!selected || selected.version !== 1 || !selected.frames || typeof selected.frames !== 'object' || Array.isArray(selected.frames)) throw Error('selected-frames.json 需要 version:1 和 frames 对象');
  for (const name of names) {
    const frame = selected.frames[name];
    const sameFile = (value: unknown, file: string) => typeof value === 'string' && relative(resolve(directory, value), resolve(directory, file)) === '';
    if (!frame || !sameFile(frame.video, join(videoDirectory, `${name}.mp4`)) || !sameFile(frame.path, `${name}.png`) || typeof frame.reason !== 'string' || !frame.reason.trim()) throw Error(`${name}：缺少本步选帧路径或选择依据`);
    if (!(Number.isSafeInteger(frame.frameIndex) && frame.frameIndex >= 0) && !(Number.isFinite(frame.timeSeconds) && frame.timeSeconds >= 0)) throw Error(`${name}：记录实际 frameIndex 或 timeSeconds，不以估算角度代替`);
    for (const key of ['offsetX', 'offsetY']) if (frame[key] !== undefined && !Number.isSafeInteger(frame[key])) throw Error(`${name}：${key} 须为整数像素`);
    const raw = await sharp(join(directory, 'frames', `${name}.png`)).metadata();
    if (raw.format !== 'png' || !raw.width || !raw.height) throw Error(`${name}：原帧须为非空 PNG`);
    const meta = await sharp(resolve(directory, frame.path)).metadata();
    if (meta.format !== 'png' || !meta.width || meta.width !== meta.height || (size !== undefined && meta.width !== size)) throw Error(`${name}：参考帧必须保留裁框并规范化为 ${size === undefined ? '正方形' : `${size}×${size}`} PNG`);
  }
  return selected.frames as Record<string, { frameIndex?: number; timeSeconds?: number; offsetX?: number; offsetY?: number; overlay?: string; reason: string }>;
}

export async function finishViews(directory: string, angles: Record<TurnView, number>, videoDirectory = directory) {
  const task = dirname(dirname(directory)), upperBody = join(videoDirectory, 'upper-body.png');
  const { width = 0 } = await sharp(upperBody).metadata();
  const frames = await checkSelectedFrames(directory, turnViews, width, videoDirectory);
  await atomic(join(directory, 'views.json'), JSON.stringify({ version: 1, input: { path: toTaskPath(task, upperBody) },
    ...Object.fromEntries(turnViews.map(view => {
      const { frameIndex, timeSeconds, offsetX, offsetY, overlay, reason } = frames[view];
      return [view, { path: `${view}.png`, angle: angles[view], frame: { frameIndex, timeSeconds, offsetX, offsetY },
        ...(overlay ? { overlay: toTaskPath(task, resolve(directory, overlay)) } : {}), reason,
        video: { path: toTaskPath(task, join(videoDirectory, `${view}.mp4`)) } }];
    })) }, null, 2) + '\n');
}
