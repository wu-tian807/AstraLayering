import { runWorkflow as runSharedWorkflow, type WorkflowOptions, type Dependencies } from '../shared/raster/workflow.ts';
import { steps } from './steps.ts';
import { partRasterSection } from '../shared/raster/part-section.ts';

export const help = `clothing-raster-layering — 按顺序执行 Krita 栅格分层流程

首次运行：pnpm clothing-raster-layering --name <任务名> --krita <可执行文件路径> --knowledge <先验知识目录>
继续运行：同上，仍须带 --krita 与 --knowledge
只查安装：pnpm clothing-raster-layering --krita <可执行文件路径> --check-krita
查看提示词：首次运行参数后加 --dry-run（检查路径和 Krita，不调用模型、不写文件）

默认任务保存在 .run/<任务名>/，--dir 指定运行根目录。独立启动每次提供 --krita 和 --knowledge。
衣服读取 parts/clothing、clothing-groups.json、clothing-occlusion.json 和衣服参考，原地更新 clothing.kra。
首次绘制与返修共用画师会话，审阅会话独立。大步骤完成后保存本地 Git 提交。
工作台或总入口的 --continue 接回原会话，--resume 保留成果交给新会话，--retry 重做选择的步骤并撤回依赖它的交付。
`;

export const section = partRasterSection({ id: 'clothing-raster-layering', inputSection: 'clothing-part-layering', steps });

export function runWorkflow(options: WorkflowOptions, dependencies: Dependencies = {}) {
  return runSharedWorkflow(section, options, dependencies);
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('clothing-raster-layering'));
