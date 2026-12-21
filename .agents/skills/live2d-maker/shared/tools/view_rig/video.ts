import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { installedFFmpeg } from '../../ffmpeg.ts';
import type { RigToolContext } from '../rig-context.ts';
import { previewPath } from '../rig-preview.ts';
import { fps } from './motion.ts';

// Stream every rendered frame. The bundled LGPL build may lack x264.
export async function writeVideo(context: RigToolContext, images: AsyncIterable<Buffer>, signal: AbortSignal,
  output?: string, inputCodec: 'png' | 'mjpeg' = 'png') {
  const path = await previewPath(context, output, 'motion', 'mp4');
  const ffmpeg = await installedFFmpeg();
  const { stdout } = await promisify(execFile)(ffmpeg, ['-hide_banner', '-encoders'], { signal });
  const codec = /\blibx264\b/.test(stdout) ? ['-c:v', 'libx264', '-crf', '17'] : ['-c:v', 'mpeg4', '-q:v', '2'];
  const temp = path + '.' + randomUUID() + '.tmp';
  const child = spawn(ffmpeg, ['-v', 'error', '-nostdin', '-f', 'image2pipe', '-framerate', String(fps),
    '-vcodec', inputCodec, '-i', 'pipe:0', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', ...codec, '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-f', 'mp4', temp], { signal, stdio: ['pipe', 'ignore', 'pipe'] });
  let log = '';
  child.stderr.on('data', chunk => { log = (log + chunk).slice(-1500); });
  const closed = once(child, 'close');
  try {
    const [[code]] = await Promise.all([closed, pipeline(images, child.stdin, { signal })]);
    if (code !== 0) throw Error('FFmpeg exited with ' + code);
    signal.throwIfAborted();
    await rename(temp, path);
    return path;
  } catch (error) {
    child.kill();
    await closed.catch(() => {});
    await rm(temp, { force: true });
    signal.throwIfAborted();
    if (log) throw Error(log, { cause: error });
    throw error;
  }
}
