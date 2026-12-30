# 衣服分件与遮挡补全

对照[人物分件](../part-layering/README.md)的简化穿衣图与素体图，按原画布、比例和位置提取衣装。输出可独立控制的衣片三态 SVG 和深度表，交给[衣服绘制](../clothing-raster-layering/README.md)。

沿用同一任务名和运行根目录。续跑复用已有参考。生图返回真实透明通道时直接保留，双背景差分时由 Sharp 恢复透明度。

[安装与前置](../references/setup.md) · [模型方案](../references/model-presets.md) · [运行目录](../workflow/README.md#输入产物与续跑)

## 单独运行本 section

需要 Node 24.12+、pnpm，以及外部已配置好的 Codex。先准备同名人物 part 的简化穿衣图与素体图，停止同任务总调度，再从 skill 根目录执行本 section；制作结果保存在衣服 part 目录：

```bash
pnpm clothing-part-layering --name my-character --knowledge /绝对路径/knowledge

# 已有首次分组时，跑完当前层并停在子组登记
pnpm section clothing-part-layering --name my-character --knowledge /绝对路径/knowledge --from-step step09 --to-step step12 --max-recursive-counts 0
```

只做当前层待办轮廓时，单独传 `--from-step step09`。已交付的轮廓会复用。想按现有分组单独重绘衣片时，用 `clothing-groups.json` 里的部件 ID。命令在独立副本中使用 `clothing.png` 和 `simplified-subject.png`，保留同组衣片，结果不写回原任务。详见[单件轮廓调试](../part-layering/README.md#单件轮廓调试)。

```sh
pnpm section clothing-part-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --redraw collar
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

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)

## 验证与代码入口

```bash
pnpm check
```

[run.ts](../shared/part/run.ts) 串联 [preparation.ts](preparation.ts) 与共享 [layer-scheduler.ts](../shared/part/layer-scheduler.ts)；[dispatcher.ts](../shared/agents/dispatcher.ts) 和 [tool-agent.ts](../shared/codex/tool-agent.ts) 按各步骤配置的 harness（codex／claude／agv）运行，Codex 步骤经 Codex App Server（CLI 版本由 `@openai/codex-sdk` 依赖固定），见 [模型方案](../references/model-presets.md)。

首次分组和递归拆分分别在 [initial-groups.ts](../shared/part/initial-groups.ts)、[svg-layer-agents.ts](../shared/part/svg-layer-agents.ts)。

所有衣服提示词都在 [knowledge/clothing-part-layering](../knowledge/clothing-part-layering/)，各步骤由 `agent.json` 声明拼接的文件与工具。

共享测试覆盖衣服参考准备、分组调度与失败恢复。测试范围和历史案例见 [验证记录](VALIDATION.md)。

共享安装、路径规则、工具配置和临时错误恢复见 [live2d-maker 使用说明](../SKILL.md)。所有相对输入路径从 `<运行根目录>/<name>/` 解析；本管线只管理自身目录。
