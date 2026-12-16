import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { previewFFmpeg } from '../../ffmpeg.ts';
import { toolDefinition } from '../../harness/tool-config.ts';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { labeledSheet } from '../../preview-layout.ts';
import { fromTaskPath } from '../../task-paths.ts';

const pageSize = 16, edge = 480;
type Args = { path: string; start?: number; end?: number; fps?: number };

// Keep source presentation times across seeks. Select the first real frame of
// each interval, including for variable-rate sources and requests above source FPS.
async function sample(file: string, start: number, end: number | undefined, fps: number, signal: AbortSignal) {
  const bucket = (t: string) => 'floor((' + t + '-' + start + ')*' + fps + '+0.000001)';
  const filter = [
    // A trim directly at a fractional end can round down to the previous frame.
    ...(end === undefined ? [] : ['trim=end=' + Math.ceil(end)]),
    "select='gte(t+1e-9," + start + ")*" + (end === undefined ? '' : 'lt(t+1e-9,' + end + ')*') +
      "if(isnan(prev_selected_t),1,gt(" + bucket('t') + ',' + bucket('prev_selected_t') + "))'",
    "scale='min(iw," + edge + ")':'min(ih," + edge + ")':force_original_aspect_ratio=decrease",
    'format=rgb24', 'showinfo',
  ].join(',');
  const count = pageSize + 1;
  const ffmpeg = await previewFFmpeg(signal);
  const extract = (...sync: string[]) => promisify(execFile)(ffmpeg, [
    '-hide_banner', '-nostdin', '-nostats', '-protocol_whitelist', 'file', '-copyts', '-start_at_zero',
    '-ss', String(Math.floor(start)), '-i', file, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', filter, ...sync, '-frames:v', String(count), '-f', 'rawvideo', 'pipe:1',
  ], { signal, encoding: 'buffer', maxBuffer: count * edge * edge * 3 });
  // Keep exactly one RGB frame per showinfo entry, including across gaps in variable-rate video.
  const { stdout, stderr } = await extract('-fps_mode', 'passthrough').catch(error => {
    if (!/^Unrecognized option 'fps_mode'\./m.test(String(error.stderr))) throw error;
    return extract('-vsync', '0');
  });
  const log = stderr.toString();
  const base = /showinfo.*config in time_base:\s*(\d+)\/(\d+)/.exec(log);
  const frames = Array.from(log.matchAll(/showinfo.*\bn:\s*\d+\s+pts:\s*(-?\d+).*?\bs:(\d+)x(\d+)/g)).slice(0, count);
  if (!frames.length) throw Error('该时段没有视频帧，请核对起止秒数');
  const width = Number(frames[0][2]), height = Number(frames[0][3]), bytes = width * height * 3;
  if (!base || stdout.length !== frames.length * bytes || frames.some(m => Number(m[2]) !== width || Number(m[3]) !== height)) {
    throw Error('无法将视频帧与时间戳配对');
  }
  const timestamps = frames.map(m => Number(m[1]) * Number(base[1]) / Number(base[2]));
  const more = timestamps[pageSize];
  const nextStart = more === undefined ? undefined : start + Math.floor((more - start) * fps + 1e-6) / fps;
  const times = timestamps.slice(0, pageSize);
  const images = await Promise.all(times.map((_, i) =>
    sharp(stdout.subarray(i * bytes, (i + 1) * bytes), { raw: { width, height, channels: 3 } }).png().toBuffer()));
  const sheet = await labeledSheet(images, times.map(t => t.toFixed(3) + ' s'), [width, height]);
  return { times, nextStart, sheet };
}

export function createVideoViewTool(): FunctionTool {
  return {
    ...toolDefinition('video_view'),
    async execute(value, signal, context) {
      const { path, start = 0, end, fps = 4 } = value as Args;
      if (!Number.isFinite(start) || start < 0 || (end !== undefined && (!Number.isFinite(end) || end <= start))
        || !Number.isFinite(fps) || fps <= 0) throw Error('需要递增的非负时间范围和正数 fps');
      if (!path || typeof path !== 'string') throw Error('需要本地视频路径');
      const file = fromTaskPath(context?.root ?? process.cwd(), path);
      if (!(await stat(file)).isFile()) throw Error('需要本地视频文件');
      const { times, nextStart, sheet } = await sample(file, start, end, fps, signal);
      signal.throwIfAborted();
      const result = textResult({ timestamps: times, nextStart });
      result.contentItems.push({ type: 'inputImage', imageUrl: 'data:image/png;base64,' + sheet.toString('base64') });
      return result;
    },
  };
}
