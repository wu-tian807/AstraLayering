import { execFileSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const crate = new URL('./', import.meta.url);
const target = new URL('../../.agents/skills/live2d-maker/cubism-export/wasm/', crate);
const toolchain = process.env.RUSTUP_TOOLCHAIN ? ['+' + process.env.RUSTUP_TOOLCHAIN] : [];
execFileSync('cargo', [...toolchain, 'build', '--locked', '--release', '--target', 'wasm32-wasip1'], {
  cwd: fileURLToPath(crate), stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_DIR: fileURLToPath(new URL('target/', crate)) },
});
await mkdir(target, { recursive: true });
await copyFile(new URL('target/wasm32-wasip1/release/astra_cubism_wasm.wasm', crate), new URL('astra_cubism_wasm.wasm', target));
