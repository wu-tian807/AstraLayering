import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';
import type { Diagnostic } from './sources.ts';

export type Format = 'cmo3' | 'moc3' | 'zipzi';
type Response = { error?: string; diagnostics?: (Diagnostic & { object_id?: string })[];
  model3?: string; textures?: { asset_id: string; package_path: string; width: number; height: number }[] };
const wasm = new URL('./wasm/astra_cubism_wasm.wasm', import.meta.url);
let compiled: Promise<WebAssembly.Module> | undefined;

export async function runCubismWasm<T = Response>(metadata: object, inputs: Uint8Array[] = []) {
  compiled ??= readFile(wasm).then(bytes => WebAssembly.compile(bytes)).catch(error => {
    compiled = undefined;
    throw Error('无法载入模型导出编码器', { cause: error });
  });
  const wasi = new WASI({ version: 'preview1', args: [], env: {}, preopens: {} });
  const instance = await WebAssembly.instantiate(await compiled, wasi.getImportObject() as WebAssembly.Imports);
  wasi.initialize(instance);
  const { memory, allocate, process_request: process } = instance.exports as {
    memory: WebAssembly.Memory; allocate: (size: number) => number; process_request: (ptr: number, size: number) => bigint };
  const header = Buffer.from(JSON.stringify(metadata), 'utf8');
  const size = 4 + header.length + inputs.reduce((sum, bytes) => sum + bytes.length, 0);
  const ptr = allocate(size) >>> 0;
  new DataView(memory.buffer).setUint32(ptr, header.length, true);
  const raw = new Uint8Array(memory.buffer, ptr + 4, size - 4);
  raw.set(header);
  let offset = header.length;
  for (const bytes of inputs) { raw.set(bytes, offset); offset += bytes.length; }
  const reply = process(ptr, size);
  const start = Number(reply & 0xffffffffn), count = Number(reply >> 32n);
  const buffer = Buffer.from(memory.buffer, start, count);
  const length = buffer.readUInt32LE();
  const parsed = JSON.parse(buffer.toString('utf8', 4, 4 + length)) as Response & T;
  if (parsed.error) throw Error(parsed.error);
  return { ...parsed, bytes: Buffer.from(buffer.subarray(4 + length)) };
}
