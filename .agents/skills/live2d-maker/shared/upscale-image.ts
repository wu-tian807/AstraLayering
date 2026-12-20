import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { ensureUpscayl } from './upscayl.ts';
import { ensureModel, model, modelDirectory, type UpscaleOptions } from './upscale-model.ts';

export type UpscaleFactor = 2 | 3 | 4;

async function runUpscayl(executable: string, input: string, output: string, jobs: string, scale: UpscaleFactor,
  { signal }: UpscaleOptions) {
  signal?.throwIfAborted();
  const models = modelDirectory(executable);
  await ensureModel(models, { signal, installedOnly: true });
  // Upscayl builds the model path in a fixed-length native buffer.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ['-i', input, '-o', output, '-m', 'models', '-n', model,
      '-z', '4', '-s', String(scale), '-f', 'png', '-j', jobs], { cwd: dirname(models), signal, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let tail = '', failure: Error | undefined;
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { tail = (tail + chunk).slice(-4096); });
    child.once('error', error => { failure = error; });
    child.once('close', (code, termination) => {
      if (signal?.aborted) return reject(signal.reason);
      if (failure) return reject(new Error(`Upscayl 启动失败：${failure.message}`, { cause: failure }));
      if (code === 0) return resolve();
      const detail = tail.trim().split(/[\r\n]+/).at(-1) || termination || code;
      reject(new Error(`Upscayl 超分失败：${detail}`));
    });
  });
}

export function upscaleImageDirectory(executable: string, input: string, output: string, scale: UpscaleFactor,
  options: UpscaleOptions = {}): Promise<void> {
  // Let the native CLI overlap image I/O and use up to two Vulkan compute queues.
  return runUpscayl(executable, input, output, '1:2:2', scale, options);
}

export type PngGeometry = { width: number; height: number; hasAlpha: boolean };

export async function checkUpscaledPng(output: Buffer | string, source: PngGeometry, scale: UpscaleFactor = 4) {
  const metadata = await sharp(output).metadata();
  if (metadata.format !== 'png' || metadata.width !== source.width * scale || metadata.height !== source.height * scale
    || metadata.hasAlpha !== source.hasAlpha) throw new Error('Upscayl 未交付预期尺寸和透明通道的 PNG。');
  return metadata;
}

export async function upscaleReferenceImage(bytes: Buffer, options: UpscaleOptions = {}): Promise<Buffer> {
  options.signal?.throwIfAborted();
  const scratch = await mkdtemp(join(tmpdir(), 'astra-upscale-'));
  try {
    const input = join(scratch, 'input.png'), output = join(scratch, 'output.png');
    const source = await sharp(bytes).metadata();
    await writeFile(input, bytes);
    options.progress?.(`Upscayl 超分参考图（${source.width} × ${source.height}）`);
    const executable = await ensureUpscayl({ signal: options.signal, installedOnly: true });
    await runUpscayl(executable, input, output, '1:1:1', 4, options);
    const result = await readFile(output);
    await checkUpscaledPng(result, source);
    return result;
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 3 }); }
}
