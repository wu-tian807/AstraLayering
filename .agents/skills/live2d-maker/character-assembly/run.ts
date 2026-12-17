import { runWorkflow as runSharedWorkflow, type KritaSection, type WorkflowOptions, type Dependencies } from '../shared/raster/workflow.ts';
import { inputDirectories, isAssemblyInput, resolveAssemblyInput, type AssemblyInput } from './input.ts';
import { buildPrompt, steps } from './steps.ts';
import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import { copyDelivery } from '../shared/raster/passthrough.ts';

export const help = `character-assembly — 单 agent 组装人物与衣服 KRA

首次运行：pnpm character-assembly --name <任务名> --krita <可执行文件路径> --knowledge <先验知识目录>
继续运行：同上，仍须带 --krita 与 --knowledge（独立 section 不保存配置；knowledge 完整替换 skill 自带的 knowledge/）
--dir <绝对路径> 指定运行根目录，默认是 skill 上一级。
--dry-run 检查输入和 Krita 并展示提示词，不调用模型、不写任务文件。
--check-krita --krita <可执行文件路径> 只检查指定的 Krita。

从任务根目录读取 base-character.kra、simplified-subject.png 和换装时需要的 clothing.kra。
交付 character.kra 和 character.png。无需换装时直接沿用素体。使用 assembly_agent_model。
通过总入口或工作台继续原会话、恢复到新会话或重试本步。
`;

export const section: KritaSection<AssemblyInput> = {
  id: 'character-assembly', steps,
  // No clothing lane ran: the character KRA is the assembled result.
  passthrough: async (output, input) => input.clothingKra !== null ? undefined
    : copyDelivery(output, input.copyReason || '没有衣服需要组装', [
      [input.characterKra, kraFileNames.characterAssembled],
      [companionPngPath(input.characterKra), companionPngPath(kraFileNames.characterAssembled)],
    ]),
  inputs: input => [input.characterKra, input.clothingKra ?? companionPngPath(input.characterKra), input.simplifiedCharacter],
  resolveInput: resolveAssemblyInput, validateInput: isAssemblyInput, inputDirectories, buildPrompt,
};

export function runWorkflow(options: WorkflowOptions, dependencies: Dependencies = {}) {
  return runSharedWorkflow(section, options, dependencies);
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('character-assembly'));
