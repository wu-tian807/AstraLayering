import { activeExecution, stepDraft } from '../workflow/executions.ts';
import { selectedHeadFrames } from '../shared/head-references.ts';
import { readFile, rm } from 'node:fs/promises';
import { savedVideoBytes } from './video-inputs.ts';
import { nineAxisAngleRounds } from '../shared/nine-axis.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import sharp from 'sharp';
import { headOutlines, portraitCrop, type HeadOutlines, type Box } from '../shared/portrait.ts';
import { kraContents } from '../shadow/delivery.ts';
import { readStep, type ChainStep } from '../shared/step-chain.ts';
import { runStepBatch } from '../shared/step-dispatch.ts';
import { taskDirectory } from '../shared/paths.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/part/groups.ts';
import { videoFrameBackground as background } from '../shared/tools/extract_video_frame/frame.ts';
import type { VideoApi } from '../shared/harness/environment.ts';
import { sha256 } from './internal.ts';
import { exists } from './source.ts';
export { ffmpegPath } from '../shared/ffmpeg.ts';
export { extractVideoFrame, normalizeView, translateFrame } from '../shared/tools/extract_video_frame/frame.ts';

// Video production and frame selection have separate step directories. Left crops
// the front once; pitch and corners reuse that registration without recropping.
const profileAngle = 90, turnSeconds = '5';
const terminal = new Set(['completed','succeeded','failed','cancelled','expired']);
const atomicWriteOptions = { cleanupTemporary: false };

export type TurnInput = { color: string; document?: string; source: ChainStep; parts: string[] };
export type { Box } from '../shared/portrait.ts';

export async function resolveTurnInput(name: string, root: string): Promise<TurnInput> {
  const task = taskDirectory(name, root);
  const optional = [headOutlines.hair, headOutlines.accessories].map(file => join(task, file));
  const shadowed = (await readStep(join(task, 'shadow/step01_mask'))).status === 'completed';
  const source = { id: shadowed ? 'shadow/step01_mask' : 'character-assembly/step01', directory: task };
  return { document: join(task, 'character.kra'), color: join(task, 'character.png'), source,
    parts: [join(task, headOutlines.face), ...(await Promise.all(optional.map(async path => await exists(path, { ignoreErrors: true }) ? path : ''))).filter(Boolean)] };
}

// The turn reference ends at the shoulders, half a face below the chin.
export async function upperBodyCrop(input: TurnInput, width: number, height: number): Promise<{ box: Box; axis: number }> {
  const [face, ...rest] = input.parts;
  const parts: HeadOutlines = { face: await readFile(face) };
  for (const path of rest) parts[basename(path) === 'hair.svg' ? 'hair' : 'accessories'] = await readFile(path);
  const crop = await portraitCrop(parts, width, height, 0.5);
  if (!crop) throw new Error(`脸部形状为空：${face}`);
  return crop;
}

export async function upperBodyBox(input: TurnInput, width: number, height: number): Promise<Box> {
  return (await upperBodyCrop(input, width, height)).box;
}

// Outside the canvas and behind the character is plain grey, as the prompt says.
export async function cropUpperBody(color: string | Uint8Array, box: Box): Promise<Buffer> {
  const image = sharp(typeof color === 'string' ? await readFile(color) : color), { width = 0, height = 0 } = await image.metadata();
  const left = Math.max(0, box.x), top = Math.max(0, box.y);
  const right = Math.min(width, box.x + box.size), bottom = Math.min(height, box.y + box.size);
  if (right <= left || bottom <= top) throw new Error('上半身裁切框落在画布之外');
  const part = await image.extract({ left, top, width: right - left, height: bottom - top }).png().toBuffer();
  return sharp({ create: { width: box.size, height: box.size, channels: 3, background: { r: background, g: background, b: background } } })
    .composite([{ input: part, left: left - box.x, top: top - box.y }]).removeAlpha().png().toBuffer();
}

const redact = (text: string, api: VideoApi) => text.replaceAll(api.apiKey, '[redacted]').slice(-2000);
type OptionalVideoField = 'generate_audio' | 'ratio';

// Only remove a named, optional field. An unsupported value (e.g. a bad
// aspect ratio) or a generic validation failure is not a field rejection.
function rejectedVideoField(detail: string): OptionalVideoField | undefined {
  let message = detail;
  try {
    const response = JSON.parse(detail);
    if (response?.task_id || response?.id) return;
    const error = response?.error ?? response;
    if (['unsupported_parameter', 'unknown_parameter', 'unsupported_field', 'unknown_field'].includes(error?.code ?? error?.type)) {
      const field = error.param ?? error.field;
      if (field === 'generate_audio' || field === 'ratio') return field;
    }
    message = typeof error === 'string' ? error : error?.message;
  } catch { /* Some gateways return plain text. */ }
  if (typeof message !== 'string') return;
  const text = message.replace(/['"`“”‘’]/g, '').trim();
  const name = text.match(/\b(?:unsupported|unknown|unrecognized|unexpected)\s+(?:field|parameter|argument)\s*:?\s*([\w.\[\]]+)/i)?.[1]
    ?? text.match(/(?:不支持的?|未知)(?:字段|参数)\s*[:：]?\s*([\w.\[\]]+)/)?.[1]
    ?? text.match(/^(?:(?:field|parameter|argument|字段|参数)\s*)?(generate_audio|ratio)\s*(?:(?:is\s+)?(?:not supported|unsupported|not allowed)|不支持)/i)?.[1];
  const field = name?.replace(/\.$/, '');
  if (field === 'generate_audio' || field === 'ratio') return field;
}
class VideoHTTPError extends Error {
  readonly status: number;
  readonly rejectedField?: OptionalVideoField;
  constructor(message: string, status: number, rejectedField?: OptionalVideoField) {
    super(message);
    this.status = status;
    this.rejectedField = rejectedField;
  }
}
class IncompleteVideo extends Error {}
const connectionFailures = new Set(['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT']);
const readFailures = new Set(['ECONNRESET','ETIMEDOUT','EPIPE','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET']);
const videoRetries = 5;
function videoRetryReason(error: unknown, submitting: boolean): string | undefined {
  if (error instanceof VideoHTTPError) {
    if (!submitting && [408,429,500,502,503,504].includes(error.status)) return `HTTP ${error.status}`;
    return;
  }
  if (error instanceof IncompleteVideo) return error.message;
  if (!error || typeof error !== 'object') return;
  const { code, syscall, socket, cause } = error as NodeJS.ErrnoException & { socket?: { bytesWritten?: number } };
  if (!code) return videoRetryReason(cause, submitting);
  // Replaying a paid POST is safe only when the connection failed before transmission.
  if (connectionFailures.has(code) || (code === 'ETIMEDOUT' && syscall === 'connect')
    || (code === 'UND_ERR_SOCKET' && socket?.bytesWritten === 0) || (!submitting && readFailures.has(code))) return code;
}
async function retryVideoRequest<T>(request: () => Promise<T>, stage: '提交' | '查询' | '下载', signal: AbortSignal,
  progress: ((message: string) => void) | undefined, retryDelay: number): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await request(); }
    catch (error) {
      if (signal.aborted) throw error;
      const reason = videoRetryReason(error, stage === '提交');
      if (!reason) {
        if (stage === '提交' && !(error instanceof VideoHTTPError)) {
          throw new Error('生视频提交结果未知，未收到任务 ID。为避免重复计费，未自动重发。请先核对服务商任务记录再继续。', { cause: error });
        }
        throw error;
      }
      if (attempt >= videoRetries) {
        progress?.(`生视频${stage}重试 ${videoRetries} 次后仍失败（${reason}）`);
        throw error;
      }
      const wait = retryDelay * 2 ** attempt;
      progress?.(`生视频${stage}失败（${reason}），${wait / 1000} 秒后重试 ${attempt + 1}/${videoRetries}`);
      await delay(wait, undefined, { signal });
    }
  }
}
async function call(api: VideoApi, method: string, path: string, signal: AbortSignal | undefined, body?: unknown) {
  const response = await fetch(api.baseUrl.replace(/\/+$/, '') + path, { method, signal,
    // Keep job receipts readable through gateways that truncate gzip bodies.
    // A POST receipt must be read once so its job ID can be checkpointed.
    headers: { authorization: `Bearer ${api.apiKey}`, 'accept-encoding': 'identity', ...(body ? { 'content-type': 'application/json' } : {}) },
    // A connection failure on a redirect says nothing about the original POST.
    ...(body ? { body: JSON.stringify(body), redirect: 'error' } : {}) });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const field = method === 'POST' && [400, 422].includes(response.status) ? rejectedVideoField(detail) : undefined;
    throw new VideoHTTPError(`生视频 ${method} ${path} HTTP ${response.status}：${redact(detail, api)}`, response.status, field);
  }
  return response;
}

type VideoResult = { id: string; status: Record<string, unknown>; bytes: Buffer };
export type VideoJob = { version: 1; id: string; requestHash: string };
export type VideoJobStore = { read: () => Promise<VideoJob | undefined>; write: (job: VideoJob) => Promise<void> };
type VideoGenerationOptions = { signal?: AbortSignal; progress?: (message: string) => void;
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
  const requestBody=(ratio?: 'adaptive' | '1:1', resolution=routerResolution)=>{
    if (volc || minimax) return {model:api.model,content:[{type:'text',text:prompt},
      {type:'image_url',image_url:{url:dataUrl},role:'first_frame'}],duration:Number(turnSeconds),
      resolution:minimax?'768P':'720p',...(ratio?{ratio}:{}),generate_audio:false};
    if (router) return {model:api.model,prompt,duration:Number(turnSeconds),resolution,
      ...(ratio==='1:1'?{aspect_ratio:ratio}:{}),generate_audio:false,
      frame_images:[{type:'image_url',image_url:{url:dataUrl},frame_type:'first_frame'}]};
    return {model:api.model,prompt,seconds:turnSeconds,input_reference:dataUrl};
  };
  const hashRequest=(body:ReturnType<typeof requestBody>)=>sha256(JSON.stringify({provider:api.provider??'openai',baseUrl:api.baseUrl.replace(/\/+$/,''),body}));
  // Hash the initial request so a job accepted after negotiation resumes without another POST.
  const body=requestBody(volc || minimax ? 'adaptive' : undefined), requestHash=hashRequest(body);
  const job=checkVideoJob(await checkpoint?.read());
  const reuse = job && (job.requestHash === requestHash
    || ((volc || minimax) && job.requestHash === hashRequest(requestBody()))
    || ((volc || router) && job.requestHash === hashRequest(requestBody('1:1')))
    // A submitted OpenRouter job must still be recoverable after its default changes.
    || (router && routerResolution !== '720p' && ([undefined, '1:1'] as const).some(ratio =>
      job.requestHash === hashRequest(requestBody(ratio, '720p')))));
  const query=(id:string)=>retryVideoRequest(async()=>{
    const response = await (await call(api,'GET',`${queryPath}/${encodeURIComponent(id)}`,signal)).json() as Record<string,unknown>;
    if (!minimax) return response;
    const task = response?.task as Record<string,unknown> | undefined;
    if (typeof task?.status !== 'string') throw new Error(`生视频查询没有返回任务状态：${redact(JSON.stringify(response),api)}`);
    return task;
  },'查询',signal!,progress,retryDelay);
  let id: string, status: Record<string,unknown>;
  if(reuse){
    id=job.id;progress?.(`续接生视频 ${id}（${api.model}）`);status=await query(id);
  }else{
    const payload: Record<string, unknown> = { ...body };
    let receipt: Response;
    for (;;) {
      try {
        receipt = await retryVideoRequest(() => call(api,'POST',path,signal,payload),'提交',signal,progress,retryDelay);
        break;
      } catch (error) {
        const field = error instanceof VideoHTTPError && error.rejectedField;
        if (!field || !Object.hasOwn(payload, field) || signal.aborted) throw error;
        delete payload[field];
        progress?.(`视频服务不支持参数 ${field}，移除该参数后重新提交`);
      }
    }
    // Once the server responded, a truncated receipt must never trigger a second POST.
    try { status = await receipt.json() as Record<string,unknown>; }
    catch (error) {
      signal.throwIfAborted();
      throw new Error('生视频提交回执读取失败，任务可能已创建。请先核对服务商任务记录再继续。', { cause: error });
    }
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
    const bytes=await retryVideoRequest(async()=>{
      const response=await download(),bytes=Buffer.from(await response.arrayBuffer()),length=Number(response.headers.get('content-length'));
      if(!bytes.length)throw new IncompleteVideo('下载没有产出视频内容');
      if(length&&bytes.length!==length)throw new IncompleteVideo(`下载不完整（${bytes.length}/${length} 字节）`);
      return bytes;
    },'下载',signal,progress,retryDelay);
    return {id,status,bytes};
  }catch(error){throw new Error(`生视频 ${id} 下载失败`,{cause:error});}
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

export async function frameOverlay(frame: Buffer, task: string, size: number): Promise<Buffer> {
  const video = join(task, 'videos');
  const [cropText, front] = await Promise.all([
    readFile(join(video, 'crop.json'), 'utf8'),
    readFile(join(video, 'upper-body.png')),
  ]);
  const { box, axis } = JSON.parse(cropText) as { box: Box; axis: number };
  const axisX = Math.round(axis - box.x);
  if (!Number.isFinite(axis) || !Number.isFinite(axisX) || axisX < 0 || axisX >= size) throw Error('视频 crop.json 须提供裁框内的固定中轴');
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

async function videoJobs(directory: string) {
  const current = activeExecution.getStore();
  return current ? stepDraft(join(current.root, 'nine-axis'), 'step01_video') : directory;
}

// One video saved as <video>.mp4 in the step directory; the record's paths are
// relative to it.
async function takeVideo(directory: string, video: string, prompt: string, image: () => Promise<Buffer>, first: string, generate: GenerateVideo, { signal, progress }: Run, previous?: VideoRecord): Promise<VideoRecord> {
  const mp4 = join(directory, `${video}.mp4`);
  const checkpointFile = join(await videoJobs(directory), `${video}.job.json`);
  const checkpoint: VideoJobStore = {
    read: async () => {
      try { return checkVideoJob(JSON.parse(await readFile(checkpointFile, 'utf8'))); }
      catch (error) { if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    },
    write: job => writeAtomic(checkpointFile, JSON.stringify(job, null, 2) + '\n', atomicWriteOptions),
  };
  const bytes = await savedVideoBytes(mp4);
  if (bytes > 0) {
    progress?.(`${video}：沿用本步已产出的视频`);
    const job = await checkpoint.read();
    return { ...previous, path: `${video}.mp4`, bytes, first: previous?.first ?? first,
      prompt: previous?.prompt ?? prompt, ...(previous?.videoId ? {} : job ? {videoId:job.id} : {}) };
  }
  await rm(mp4, { force: true });
  const result = await generate(prompt, await image(), { signal, checkpoint, progress: message => progress?.(`${video}：${message}`) });
  if (!result.bytes.length) throw new Error(`${video} 没有产出视频内容`);
  await writeAtomic(mp4, result.bytes, atomicWriteOptions);
  const { url: _url, ...status } = result.status;
  progress?.(`${video} 视频已完成`);
  return { path: `${video}.mp4`, bytes: result.bytes.length, first, prompt, videoId: result.id, status };
}

// Keep each checkpoint until the aggregate metadata is durable. A sibling may
// fail after this video's MP4 is saved; continue can then recover its job ID.
async function clearVideoJobs(directory: string, names: readonly string[]) {
  const jobs = await videoJobs(directory);
  await Promise.all(names.map(name => rm(join(jobs, `${name}.job.json`), { force: true })));
}

export const viewsY = ['up', 'down'] as const;
export type ViewY = typeof viewsY[number];
export const cornerViews = viewsY.map(view => `left-${view}` as const);
type VideoName = TurnView | typeof cornerViews[number];
export type VideoPrompts = { turn: string } & Record<ViewY, string>;

// Left owns the original crop, video and reference frame. Each video record
// names its first frame relative to the video step directory.
export async function produceLeftVideo(directory: string, loadInput: () => Promise<TurnInput>, generate: GenerateVideo, prompt: string,
  { signal, progress, model }: Run & { model?: string }) {
  const upperBody = join(directory, 'upper-body.png'), crop = join(directory, 'crop.json');
  if (!await exists(crop, { ignoreErrors: true }) || !await exists(upperBody, { ignoreErrors: true })) {
    const input = await loadInput(), task = dirname(directory);
    const source = toTaskPath(task, input.document ?? input.color);
    const composite = input.document === undefined ? await readFile(input.color) : kraContents(await readFile(input.document)).merged;
    const { width = 0, height = 0 } = await sharp(composite).metadata();
    const { box, axis } = await upperBodyCrop(input, width, height);
    await writeAtomic(upperBody, await cropUpperBody(composite, box), atomicWriteOptions);
    await writeAtomic(crop, JSON.stringify({ version: 1, source, ...(input.document ? { sourceDocument: source } : {}),
      parts: input.parts.map(path => toTaskPath(task, path)), canvas: [width, height], box, axis, background }, null, 2) + '\n', atomicWriteOptions);
  }
  const { box } = JSON.parse(await readFile(crop, 'utf8')) as { box: Box };
  const run = { signal, progress }, started = Date.now();
  progress?.(`头部裁切 ${box.size}×${box.size}，处理向左转头视频`);
  const cached = await videoRecords(directory);
  const left = await takeVideo(directory, 'left', prompt, () => readFile(upperBody), 'upper-body.png', generate, run, cached?.left);
  await writeAtomic(join(directory, 'videos.json'), JSON.stringify({ version: 1, model: model ?? cached?.model, seconds: turnSeconds, profileAngle,
    input: { path: 'upper-body.png' }, ...(cached ? { up: cached.up, down: cached.down } : {}), left,
    elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2) + '\n', atomicWriteOptions);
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
  await writeAtomic(join(directory, 'videos.json'), JSON.stringify({ version: 1, model: model ?? cached?.model, seconds: turnSeconds, profileAngle,
    input: { path: first }, ...(directory === front && cached?.left ? { left: cached.left } : {}), ...Object.fromEntries(records),
    elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2) + '\n', atomicWriteOptions);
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
  await writeAtomic(join(directory, 'videos.json'), JSON.stringify({ version: 1, model: model ?? cached?.model, seconds: turnSeconds, profileAngle,
    ...Object.fromEntries(records), elapsedSeconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2) + '\n', atomicWriteOptions);
  await clearVideoJobs(directory, cornerViews);
}

// The reference frames are chosen by an agent from the left, up and down
// videos and recorded in selected-frames.json; views.json is written from it.
export const turnViews = nineAxisAngleRounds;
type TurnView = typeof turnViews[number];
// An agent picks each frame once; frames already delivered are kept as is.
export async function runFrameSelection(directory: string, names: readonly string[], select: () => Promise<void>, videoDirectory = directory, size?: number) {
  try { await checkSelectedFrames(directory, names, size, videoDirectory); return; }
  catch (error) { if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  await select();
  await checkSelectedFrames(directory, names, size, videoDirectory);
}

export async function checkSelectedFrames(directory: string, names: readonly string[], size?: number, videoDirectory = directory) {
  const frames = await selectedHeadFrames(directory, names);
  for (const name of names) {
    const main = frames[name];
    for (const frame of [main, ...main.references ?? []]) {
      if (typeof frame.video !== 'string' || relative(resolve(directory, frame.video), resolve(videoDirectory, name + '.mp4')) ||
          typeof frame.reason !== 'string' || !frame.reason.trim()) throw Error(name + '：缺少本步视频路径或选择依据');
      const { frameIndex, timeSeconds } = frame;
      if (frameIndex === undefined ? (timeSeconds === undefined || !Number.isFinite(timeSeconds) || timeSeconds < 0)
        : (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || timeSeconds !== undefined)) {
        throw Error(name + '：记录实际 frameIndex 或 timeSeconds');
      }
      for (const key of ['offsetX', 'offsetY'] as const) if (frame[key] !== undefined && !Number.isSafeInteger(frame[key])) {
        throw Error(name + '：' + key + ' 须为整数像素');
      }
      const raw = await sharp(join(directory, 'frames', frame.path)).metadata();
      if (raw.format !== 'png' || !raw.width || !raw.height) throw Error(name + '：原帧须为非空 PNG');
      const meta = await sharp(join(directory, frame.path)).metadata();
      size ??= meta.width;
      if (meta.format !== 'png' || !meta.width || meta.width !== meta.height || meta.width !== size) {
        throw Error(frame.path + '：参考帧必须保留裁框并规范化为等大正方形 PNG');
      }
    }
  }
  return frames;
}

export async function finishViews(directory: string, videoDirectory = directory) {
  const task = dirname(directory), upperBody = join(videoDirectory, 'upper-body.png');
  const { width = 0 } = await sharp(upperBody).metadata();
  const frames = await checkSelectedFrames(directory, turnViews, width, videoDirectory);
  // Keep the selection portable when the agent used absolute tool receipts.
  for (const view of turnViews) {
    const main = frames[view];
    for (const item of [main, ...main.references ?? []]) {
      item.video = relative(directory, join(videoDirectory, view + '.mp4')).split(sep).join('/');
      if (item.overlay) item.overlay = relative(directory, resolve(directory, item.overlay)).split(sep).join('/');
    }
  }
  await writeAtomic(join(directory, 'selected-frames.json'), JSON.stringify({ version: 1, frames }, null, 2) + '\n', atomicWriteOptions);
  await writeAtomic(join(directory, 'views.json'), JSON.stringify({ version: 1, input: { path: toTaskPath(task, upperBody) },
    ...Object.fromEntries(turnViews.map(view => {
      const { frameIndex, timeSeconds, offsetX, offsetY, overlay, reason, references } = frames[view];
      return [view, { path: `${view}.png`, references, frame: { frameIndex, timeSeconds, offsetX, offsetY },
        ...(overlay ? { overlay: toTaskPath(task, resolve(directory, overlay)) } : {}), reason,
        video: { path: toTaskPath(task, join(videoDirectory, `${view}.mp4`)) } }];
    })) }, null, 2) + '\n', atomicWriteOptions);
}
