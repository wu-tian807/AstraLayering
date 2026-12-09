import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shadowMode, type ShadowMode } from '../shared/shadow.ts';
import { shadowStep } from '../shared/step-paths.js';
import { runWorkflow as runSharedWorkflow, type KritaSection, type WorkflowOptions, type Dependencies } from '../shared/raster/workflow.ts';
import { assemblyStep, inputDirectories, isShadowInput, resolveShadowInput, fileHash, type ShadowInput } from './input.ts';
import { buildPrompt, stepsFor } from './steps.ts';
import { prepareMaps, validateDelivery } from './delivery.ts';
import { prepareMaskReferences } from './preparation.ts';
import { createInspectionTool } from './inspection.ts';

export const help = `shadow — 制作 Live2D 投影阴影蒙版
pnpm shadow --name <任务名> --krita <可执行文件> --knowledge <先验知识目录> [--dir <绝对运行根目录>]
--dry-run 检查输入和 Krita，并展示提示词。
产物位于 shadow/step01_mask/。总入口用 --from shadow --to shadow 单独执行。
`;
export const normalDepthHelp = `normal-depth — 生成整图法线和深度贴图
pnpm section normal-depth --name <任务名> --knowledge <先验知识目录> [--dir <绝对运行根目录>]
读取同名 character-assembly 的产物，单独验收并发布贴图到 lighting/。
总入口用 --normal-depth 随蒙版一起生成，或用 --from normal-depth --to normal-depth 单独执行。
`;
export function makeSection(mode: ShadowMode): KritaSection<ShadowInput> {
  const steps = stepsFor(mode);
  return { id: mode === 'mask' ? 'shadow' : 'normal-depth', steps,
    resolveInput: resolveShadowInput, validateInput: isShadowInput,
    inputDirectories, buildPrompt,
    upstreamStep: assemblyStep,
    ...(mode === 'normal-depth' ? { prepareDelivery: async (output, input, step) => { if (step.id === shadowStep(mode)) await prepareMaps(output, input); } } : { prepareStep: prepareMaskReferences }),
    // The mask agent inspects its own work in the section's Krita whenever it chooses.
    ...(mode === 'mask' ? { tools: (output, _input, _step, _phase, krita) => krita?.reserved ? [createInspectionTool(output, krita)] : [] } : {}),
    upstreamKra: input => input.characterKra,
    validateDelivery: (output, input) => validateDelivery(output, input, mode),
    publishDelivery: (output, input) => publishDelivery(output, input, mode) };
}
async function atomicFile(path: string, bytes: Uint8Array | string) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, bytes);
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}
async function publishDelivery(output: string, input: ShadowInput, mode: ShadowMode) {
  const directory = dirname(output);
  const selection = { version: 1, mode, sourceKraHash: await fileHash(input.characterKra),
    sourceColorHash: await fileHash(input.characterColor), updatedAt: new Date().toISOString(),
    ...(mode === 'normal-depth' ? { normalEncoding: 'rgb-xyz', normalY: 'up', depthEncoding: 'white-near-black-far', dataColorSpace: 'linear' } : {}) };
  if (mode === 'normal-depth') {
    for (const name of ['normal.png', 'depth.png']) {
      await atomicFile(join(dirname(directory), 'lighting', name), await readFile(join(output, name)));
    }
  }
  await atomicFile(join(output, 'source.json'), JSON.stringify(selection, null, 2) + '\n');
  await atomicFile(join(directory, 'selection.json'), JSON.stringify(selection, null, 2) + '\n');
}
export async function runWorkflow(options: WorkflowOptions & { shadowMode?: ShadowMode }, dependencies: Dependencies = {}) {
  return runSharedWorkflow(makeSection(shadowMode(options.shadowMode)), options, dependencies);
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('shadow'));
