import { spawn } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';

export const videoFrameBackground = 128;

function run(ffmpeg: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let log = ''; child.stderr.on('data', chunk => { log = (log + chunk).slice(-20_000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(log) : reject(new Error(`ffmpeg 退出码 ${code}：${log.slice(-1500)}`)));
  });
}
// The agent chooses an actual frame or time after viewing candidates.
export async function extractVideoFrame(ffmpeg: string, video: string, output: string,
  position: { frameIndex?: number; timeSeconds?: number }, signal?: AbortSignal) {
  const filter = position.frameIndex !== undefined ? ['-vf', `select=eq(n\\,${position.frameIndex})`] : ['-ss', String(position.timeSeconds)];
  await mkdir(dirname(output), { recursive: true });
  await rm(output, { force: true });
  await run(ffmpeg, ['-y', '-i', video, ...filter, '-frames:v', '1', '-update', '1', output], signal);
}

// A frame comes back at the video's size; it is brought to the requested square.
export async function normalizeView(path: string, size: number): Promise<Buffer> {
  const grey = { r: videoFrameBackground, g: videoFrameBackground, b: videoFrameBackground };
  return sharp(await sharp(await readFile(path)).flatten({ background: grey }).png().toBuffer())
    .resize(size, size, { fit: 'contain', background: grey }).removeAlpha().png().toBuffer();
}

export async function translateFrame(frame: Buffer, x: number, y: number): Promise<Buffer> {
  if (!x && !y) return frame;
  const { data, info: { width, height } } = await sharp(frame).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const shifted = Buffer.alloc(data.length, videoFrameBackground), row = width * 3;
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
