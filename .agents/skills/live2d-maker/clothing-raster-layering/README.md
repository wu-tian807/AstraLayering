# 衣服栅格分层与修画

读取[衣服分件](../clothing-part-layering/README.md)的分组、轮廓和遮挡关系。绘制和修画两步共同更新任务根目录的 `clothing.kra`，供[穿戴组装](../character-assembly/README.md)使用。

沿用同一任务名和运行根目录。模型按职责配置，默认值见[模型方案](../references/model-presets.md)。

## 单独运行本 section

需要 Node 24.12+、pnpm、已安装的 Krita，以及所配置模型对应 harness（Codex、Claude Code 或 AGV）的 CLI 与登录；`krita` 等流程工具由工作流注册。先准备同名衣服 part 的轮廓、参考、分组与深度，停止同任务总调度，再从 skill 根目录执行本 section：

```bash
pnpm clothing-raster-layering --name my-character --krita /path/to/krita --knowledge /path/to/knowledge

# 续跑沿用绘制会话；独立 section 不保存配置，仍须带 --krita 与 --knowledge
pnpm clothing-raster-layering --name my-character --krita /path/to/krita --knowledge /path/to/knowledge
```

素体未换装（`dressed: false`）时总控把本管线记为“完成（跳过）”，见 [总控](../workflow/README.md#姿态与参考)；此时上游衣服 part 没有产物，单独运行会因缺少输入而失败。

按 `--name` 从任务根目录读取 `clothing.png`、`simplified-subject.png`、`clothing-groups.json`、`clothing-occlusion.json` 和 `parts/clothing/<id>.svg`。缺少必需输入时会列出路径和上游步骤。

`--krita` 必须显式指定可执行文件，脚本只校验它，不下载安装或搜索路径。`--check-krita` 仅检查安装；`--dry-run` 检查路径和 Krita 并打印待执行提示词，不调用模型、不创建或重置任务文件。本 section 不保存配置，每次启动都要传 `--krita` 与 `--knowledge`；总入口由任务根 `run.json` 记录并传入。换输入应使用新名字。

生图按 [模型与通道](../references/model-presets.md) 选择宿主原生能力或自定义接口。订阅或 API、provider 与鉴权由所选 harness 的 CLI 配置，Claude／AGV 使用共享生图工具 `imagegen`。Krita 可执行文件由外部提供；工作流不启动 Krita，只准备私有配置、桥接插件与（Linux 无显示时）共享 Xvfb 并占用名额，agent 通过 `krita` 工具自行启动并以 Python 操作，section 结束时由工作流关闭，详见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。

## 两步制作

- **Step01 分件绘制、补全与拼装。** 画师工作区的 `reused-parts/<id>.png` 来自上游终止衣片的 `parts/clothing/<id>.png`。核对后可直接复用，需要补绘时可从三态 SVG 取得颜色参考和控制图。在 Krita 中配准、收边和修画，保存 `clothing.kra`。独立审阅者检查轮廓、画风与补绘衔接，反馈交回绘制会话。
- **Step02 边缘精修。** 继续编辑 `clothing.kra`，逐层处理锯齿、残色、过硬线条和补全接缝。保持画布、衣片归属、薄纱透明度与开口。调整层序时同步深度表，完成自检后保存工程。

纯衣服参考 `clothing.png` 是绘画标准，原穿衣角色用于理解穿插关系。单深度衣片对应一个完整绘画层，多深度 part 对应多个保持共同归属与连续性的绘画分片层，按深度排列。已有显隐设计的衣片保留所需的原生蒙版、剪贴关系与图层组。已经拆开的前后衣片保留独立图层，即使共同运动也不合并。交付衣服分层，身体装配留给组装步骤。

衣片原尺寸满足摆放要求时直接使用。在 step01 需要放大时，可用 [upscale_image](../knowledge/shared/tools/upscale_image/description.md) 等比批量处理，再配准到任务画布。此工具复用[管线准备的 Upscayl CLI](../references/setup.md#超分环境与自动安装)。

Step01 绘制和返修可调整分组与深度，Step02 可调整深度。结构工具拒绝非法输入，两个步骤结束时的额外结构诊断只记提示。必交文件和视觉审阅分别见[共同验收](../raster-layering/README.md#人物与衣服绘制的验收)及[两轮审阅与修复](../raster-layering/README.md#step01-审核与修复)。

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)

## 验证与代码入口

```bash
pnpm check
```

[steps.ts](steps.ts) 定义两步模型与输入输出，[workflow.ts](../shared/raster/workflow.ts) 顺序执行，[run-store.ts](../shared/raster/run-store.ts) 管理配置和标记，[review.ts](../shared/raster/review.ts) 调度新 reviewer 与原绘制会话。完整正文位于 [knowledge/clothing-raster-layering](../knowledge/clothing-raster-layering/)；review / repair 文件名由 `{review_round}` 给出，提示词不固定轮次。

自动测试模拟 App Server 响应，覆盖上游产物读取、路径补全、同线程续跑、两轮反馈全部修复及最终完成标记。

自定义 API 的可选图片预算见[共享网关说明](../patches/README.md#图片容量保护)。

共享安装、路径规则、工具配置和临时错误恢复见 [live2d-maker 使用说明](../SKILL.md)。所有相对输入路径从 `<运行根目录>/<name>/` 解析。

多深度与工具协议见 [共享说明](../shared/README.md#多深度与上游修正)。step01 既处理已标注区域，也处理组装中新发现的跨深度；自行拆 KRA 层并记录映射，必要时局部补画，通常只需切分现有像素。后续步骤与 reviewer 保留这些分片，不将同一 part 的多层当作重复。

step01 重点修轮廓缺口、错位和明显画风差异，可用本部件原图可见像素覆盖来拟合，不能串入其他部件；补绘和覆盖间接缝用画笔修自然。step01 的优化主要依靠 reviewer 的框选结果：reviewer 看图确认形体、画风和衔接问题，用框选工具标记位置、相关图层并生成局部对照，绘制者按编号返修。step02 先把整套衣服与参考并排看，列出衣片瑕疵、接缝不足和画风差异的清单，再逐项在所属衣片上用 Krita 修画；结论靠看图，不做像素差异比对。模型配置见 [模型与 harness](../references/model-presets.md)，各步骤预览为最新保存 KRA 的合成画面。
