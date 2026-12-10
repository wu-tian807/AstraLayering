# clothing-part-layering

启动条件见 [安装与前置](../references/setup.md)。生图返回真实 alpha 时直接保留。使用双背景差分时由 Node／Sharp 恢复透明度。续跑沿用已有参考，后续 raster 的 Krita 前置条件由其管线检查。

运行根目录默认是 `<仓库>/.run`，独立安装时为 `<skill上一级>/.run`；`--dir <绝对路径>` 可更换根目录，显式路径不再额外套 `.run`。下文 `<运行根目录>/<name>/` 为任务目录。后续管线和续跑使用同一 `--name` 与运行根目录；相对输入从该任务目录解析。模型表列出默认值，可在 skill 根目录的 `.env` 配置。

从**简化穿衣图和同一角色的素体图**提取互补的主体衣装，再生成可独立控制的衣服 part 三态 SVG 及深度表，交给 [clothing-raster-layering](../clothing-raster-layering/README.md) 绘制分层 KRA。提取时沿用穿衣图的画布、衣装比例和位置。

调度、agent 适配及文件恢复使用 `../shared/` 的公共实现。本目录保留衣服 preparation、提示词和专项配置，不加载人物先验。各职责默认值与覆盖键以 [模型方案](../references/model-presets.md) 为准。

## 单独运行本 section

需要 Node 24.12+、pnpm，以及外部已配置好的 Codex。先准备同名人物 part 的简化穿衣图与素体图，停止同任务总调度，再从 skill 根目录执行本 section；制作结果保存在衣服 part 目录：

```bash
pnpm clothing-part-layering --name jianma --knowledge /绝对路径/knowledge

# 已有首次分组时，跑完当前层并停在子组登记
pnpm section clothing-part-layering --name jianma --knowledge /绝对路径/knowledge --from-step step09 --to-step step12 --max-recursive-counts 0
```

preparation 使用当前配置的生图工具，将两张参考按顺序放入同一次请求；模型与接口配置见[模型与生图通道](../references/model-presets.md)。工具不可用或生成结果无效时明确失败，保留输入供重试，不以原图或脚本结果冒充生图。

总调度下，本管线在人物 part 的 preparation 完成后即启动，与人物线（人物 part 逐层制作 → 人物 raster）并行，共用整次运行的 `--jobs` 名额，见 [workflow](../workflow/README.md#总入口)；素体判断为 `dressed: false` 时整条管线记为跳过。独立入口的范围与回环规则同 [人物 Part](../part-layering/README.md#单独运行本-section)。

## 参考与拆分

1. 按 `--name` 读取同名人物 part 的 `references/simplified-subject.png` 与 `references/base-subject.png`，以及用于生成后处理的 `references/standard.png`。缺少时提示上游命令及放置路径。按穿衣图的画布、比例与位置提取换装衣物，输出透明 `references/clothing.png`。保留衣料、衣服自身附件、薄纱及正常开口，补全被遮住的衣料。 [preparation 提示词](../knowledge/clothing-part-layering/step01_preparation/prompts/preparation.md)
2. `step08_initial` 查看纯衣服图与原穿衣角色，按外到内检查结构、建立顶层节点。纯衣服图是衣片轮廓与绘画标准，原角色用于判断穿插与随动关系。group 表示结构归属，绘制顺序由深度表表达。
3. 每层沿用[人物分件的两步调度](../part-layering/README.md#逐层制作)。`step09_outline` 用衣服先验与纯衣服参考交付三态 SVG，完全遮挡的衣片直接绘制待重绘范围。已配准的透明提取图与正式 SVG 形体一致时可通过 `reuseExtraction=true` 发布画布对齐的原生分辨率 `parts/<id>.png`，供衣服 Raster Step01 直接复用。`step12_children` 从已交付的 SVG 判断部件职责，登记直属子节点。绘制和拆分各自从 `main.initial` 开始，后续使用 `main.then` 的可重复 `layer` 轮次。
4. 全树完成后，`step13_merge` 将终止衣片合成 `preview.svg`，按排序后的部件 ID 分配识别色。`step14_occlusion` 为全部终止衣片逐件、逐区域检查深度，保存 `occlusion.json` 和使用同一配色的深度预览。

轮廓提取使用 `clothing_outline_image_model` 选择 API 生图模型，留空时可继承 API 类型的 `default_image_model`。Nano Banana 3 可通过 Vertex ADC 输出透明 PNG。轮廓工具可按需精确替换 `note` 中的原句，下一步读取更新后的职责说明。

**独立运动、变形、显隐与控制是拆分的核心标准。** 还要判断一个实体是否需要分处其他部件的前后：若仍是同一运动整体，可保留一个逻辑 part，用多深度区域表达，由 raster step01 拆实际绘画层。开放袖口与衣领只是例子；依据当前衣服的真实结构判断，不机械地给每个开口分两半，不套固定衣服分类。相应职责从 group 的 `note` 传递到具体 part，不能只写在父组里而遗漏具体 part 的区域说明。

单深度 part 使用 level；同动整体跨深度时使用 levels 与文本区域说明，不退回上游拆组，不要求像素分界线。实际绘画分片由 raster step01 实现，不用蒙版伪装。这里输出衣服，不制作身体装配或单独的身体插层文档。

## 输出与恢复

运行目录固定为共享任务下的本管线目录，与启动时的工作目录无关：

```text
<运行根目录>/jianma/clothing-part-layering/
  step01_preparation/          # 生图原始结果与步骤记录
  references/
    clothing.png
  groups.json                  # 归属树视图，可编辑名称与 part 职责说明
  step08_initial/groups.json
  step09_outline/<组>/         # 步骤标记与草稿 workspace/，子组嵌套为 <父>/children/<名>
  step12_children/<组>/        # children.json，使用同样的嵌套规则
  parts/<id>.svg               # 完整的三态 SVG，供绘画读取
  parts/<id>.png               # 可选：批准复用时的画布对齐原生分辨率透明提取图
  step13_merge/                # 合并步骤标记
  step14_occlusion/preview.svg
  agents/sessions/<role>.json  # initial、draw、groups、occlusion
  preview.svg
  occlusion.json               # 全部终止衣片从后到前的深度表
```

同名续跑复用输入与正式文件，不依赖最初的外部图片路径。已完成的 preparation 直接沿用，衣服图缺失时拒绝续跑并提示恢复文件或重试；上游参考重做不会让它自动重画。生成图须为统一画布尺寸且含实际透明区域的 PNG；尺寸与文件检查不代替模型的视觉判断，组装阶段负责衣装与人物的整体配准。

首次分组、绘制、直属拆分和深度各有独立角色会话。继续（`--continue`）沿用产物和会话，恢复（`--resume`）保留产物并清除对应角色会话。重试（`--retry`）按步骤清理受影响的产物与会话。轮廓重试会重做本件和后代，直属拆分重试从本件正式 SVG 重新登记子节点，两者都重做合并与深度。重试 `step01_preparation` 时，新衣服参考发布前会清理依赖旧参考的分层产物和四个角色会话。各步骤重试的具体影响见 [人物分件的恢复规则](../part-layering/README.md#输出与恢复)。

## 验证与代码入口

```bash
pnpm check
```

[run.ts](../shared/part/run.ts) 串联 [preparation.ts](preparation.ts) 与共享 [layer-scheduler.ts](../shared/part/layer-scheduler.ts)；[dispatcher.ts](../shared/agents/dispatcher.ts) 和 [tool-agent.ts](../shared/codex/tool-agent.ts) 按各步骤配置的 harness（codex／claude／agv）运行，Codex 步骤经 Codex App Server（CLI 版本由 `@openai/codex-sdk` 依赖固定），见 [模型方案](../references/model-presets.md)。

首次分组和递归拆分分别在 [initial-groups.ts](../shared/part/initial-groups.ts)、[svg-layer-agents.ts](../shared/part/svg-layer-agents.ts)。

所有衣服提示词都在 [knowledge/clothing-part-layering](../knowledge/clothing-part-layering/)，各步骤由 `agent.json` 声明拼接的文件与工具。

共享测试覆盖衣服参考准备、分组调度与失败恢复。测试范围和历史案例见 [验证记录](VALIDATION.md)。

共享安装、路径规则、工具配置和临时错误恢复见 [live2d-maker 使用说明](../SKILL.md)。所有相对输入路径从 `<运行根目录>/<name>/` 解析；本管线只管理自身目录。
