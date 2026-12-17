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

1. 在任务根读取 `simplified-subject.png` 和 `base-subject.png`，发布 `clothing.png`。
2. `step08_initial` 查看纯衣服图与原穿衣角色，按外到内检查结构、建立顶层节点。纯衣服图是衣片轮廓与绘画标准，原角色用于判断穿插与随动关系。group 表示结构归属，绘制顺序由深度表表达。
3. 每层沿用[人物分件的两步调度](../part-layering/README.md#逐层制作)。`step09_outline` 用衣服先验与纯衣服参考交付三态 SVG，完全遮挡的衣片直接绘制待重绘范围。已配准的透明提取图与正式 SVG 形体一致时可通过 `reuseExtraction=true` 发布画布对齐的原生分辨率 `parts/<id>.png`，供衣服 Raster Step01 直接复用。`step12_children` 从已交付的 SVG 判断部件职责，登记直属子节点。绘制和拆分各自从 `main.initial` 开始，后续使用 `main.then` 的可重复 `layer` 轮次。
4. 所有衣片完成后合并为 `clothing-preview.svg`，再生成 `clothing-occlusion.json` 和 `clothing-occlusion.svg`。

轮廓提取使用 `clothing_outline_image_model` 选择生图模型，留空时继承 `default_image_model`。Nano Banana 3 可通过 Vertex ADC 输出透明 PNG。轮廓工具可按需精确替换 `note` 中的原句，下一步读取更新后的职责说明。

**独立运动、变形、显隐与控制是拆分的核心标准。** 还要判断一个实体是否需要分处其他部件的前后：若仍是同一运动整体，可保留一个逻辑 part，用多深度区域表达，由 raster step01 拆实际绘画层。开放袖口与衣领只是例子；依据当前衣服的真实结构判断，不机械地给每个开口分两半，不套固定衣服分类。相应职责从 group 的 `note` 传递到具体 part，不能只写在父组里而遗漏具体 part 的区域说明。

单深度 part 使用 level；同动整体跨深度时使用 levels 与文本区域说明，不退回上游拆组，不要求像素分界线。实际绘画分片由 raster step01 实现，不用蒙版伪装。这里输出衣服，不制作身体装配或单独的身体插层文档。

## 输出与恢复

衣服分组保存在 `clothing-groups.json`。各层更新同一份树，正式轮廓与复用图位于 `parts/clothing/<id>.svg` 和同名 PNG。工作台按当前执行索引聚合各层的请求进度和草稿。

步骤状态、Agent 请求和过程图见[运行目录与恢复](../workflow/README.md#输入产物与续跑)。继续保留原会话，恢复从当前进度换会话，重试只撤回目标及受影响的交付。

## 验证与代码入口

```bash
pnpm check
```

[run.ts](../shared/part/run.ts) 串联 [preparation.ts](preparation.ts) 与共享 [layer-scheduler.ts](../shared/part/layer-scheduler.ts)；[dispatcher.ts](../shared/agents/dispatcher.ts) 和 [tool-agent.ts](../shared/codex/tool-agent.ts) 按各步骤配置的 harness（codex／claude／agv）运行，Codex 步骤经 Codex App Server（CLI 版本由 `@openai/codex-sdk` 依赖固定），见 [模型方案](../references/model-presets.md)。

首次分组和递归拆分分别在 [initial-groups.ts](../shared/part/initial-groups.ts)、[svg-layer-agents.ts](../shared/part/svg-layer-agents.ts)。

所有衣服提示词都在 [knowledge/clothing-part-layering](../knowledge/clothing-part-layering/)，各步骤由 `agent.json` 声明拼接的文件与工具。

共享测试覆盖衣服参考准备、分组调度与失败恢复。测试范围和历史案例见 [验证记录](VALIDATION.md)。

共享安装、路径规则、工具配置和临时错误恢复见 [live2d-maker 使用说明](../SKILL.md)。所有相对输入路径从 `<运行根目录>/<name>/` 解析；本管线只管理自身目录。
