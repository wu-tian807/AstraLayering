import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { shadowMode, type ShadowMode } from '../shared/shadow.ts';
import { runWorkflow as runSharedWorkflow, type KritaSection, type WorkflowOptions, type Dependencies } from '../shared/raster/workflow.ts';
import { assemblyStep, inputDirectories, isShadowInput, resolveShadowInput, type ShadowInput } from './input.ts';
import { buildPrompt, stepsFor } from './steps.ts';
import { prepareMaps, validateDelivery } from './delivery.ts';
import { prepareMaskReferences } from './preparation.ts';
import { createEditShadowsTool } from '../shared/tools/edit_shadows/index.ts';
import { createInspectRigTool } from '../shared/tools/inspect_rig/index.ts';
import { kraFileNames } from '../shared/kra-paths.ts';

export const help = `shadow — 制作 Live2D 投影阴影蒙版
pnpm shadow --name <任务名> --krita <可执行文件> --knowledge <先验知识目录> [--dir <绝对运行根目录>]
--dry-run 检查输入和 Krita，并展示提示词。
在任务根目录更新 character.kra、character.png 和 shadows.json。总入口用 --from shadow --to shadow 单独执行。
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
    inputs: input => [input.characterColor, input.characterKra, input.simplifiedCharacter, ...input.structureFiles],
    ...(mode === 'normal-depth' ? {
      prepareStep: async (_session, input) => { await mkdir(join(dirname(input.simplifiedCharacter), 'lighting'), { recursive: true }); },
      prepareDelivery: async (output, input) => prepareMaps(join(output, 'lighting'), input),
    } : { prepareStep: prepareMaskReferences }),
    ...(mode === 'mask' ? { tools: (output) => [
      createInspectRigTool({ document: join(output, kraFileNames.characterShadowed) }), createEditShadowsTool(output),
    ] } : {}),
    validateDelivery: (output, input) => validateDelivery(mode === 'mask' ? output : join(output, 'lighting'), input, mode) };
}

export async function runWorkflow(options: WorkflowOptions & { shadowMode?: ShadowMode }, dependencies: Dependencies = {}) {
  return runSharedWorkflow(makeSection(shadowMode(options.shadowMode)), options, dependencies);
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('shadow'));
