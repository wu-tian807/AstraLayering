# clothing-raster-layering

运行根目录默认是 `<仓库>/.run`，独立安装时为 `<skill上一级>/.run`；`--dir <绝对路径>` 可更换根目录，显式路径不再额外套 `.run`。下文 `<运行根目录>/<name>/` 为任务目录。后续管线和续跑使用同一 `--name` 与运行根目录；相对输入从该任务目录解析。模型在 skill 根目录的 `.env` 配置，默认值见 [example.env](../example.env) 与[模型方案](../references/model-presets.md)。

读取[衣服分件](../clothing-part-layering/README.md)交付的分组、轮廓和遮挡关系，两步共同更新根目录的 `clothing.kra`。

顺序调度、上游产物读取、会话及进度恢复使用 `../shared/raster/` 的公共实现；本目录保留衣服步骤定义和提示词。仅有两步，模型按职责读取 `.env`，默认值见 [模型方案](../references/model-presets.md)。

## 单独运行本 section

需要 Node 24.12+、pnpm、已安装的 Krita，以及所配置模型对应 harness（Codex、Claude Code 或 AGV）的 CLI 与登录；`krita` 等流程工具由工作流注册。先准备同名衣服 part 的轮廓、参考、分组与深度，停止同任务总调度，再从 skill 根目录执行本 section：

```bash
pnpm clothing-raster-layering --name jianma --krita /path/to/krita --knowledge /path/to/knowledge

# 续跑沿用绘制会话；独立 section 不保存配置，仍须带 --krita 与 --knowledge
pnpm clothing-raster-layering --name jianma --krita /path/to/krita --knowledge /path/to/knowledge
```

素体未换装（`dressed: false`）时总控把本管线记为“完成（跳过）”，见 [总控](../workflow/README.md#姿态与参考)；此时上游衣服 part 没有产物，单独运行会因缺少输入而失败。

按 `--name` 直接读取 `<运行根目录>/<name>/clothing-part-layering/` 的 parts、参考、groups.json 与 occlusion.json，不接受额外输入路径、不复制上游产物。缺失时列出具体路径，提示先执行对应上游管线或手动放置产物。

`--krita` 必须显式指定可执行文件，脚本只校验它，不下载安装或搜索路径。`--check-krita` 仅检查安装；`--dry-run` 检查路径和 Krita 并打印待执行提示词，不调用模型、不创建或重置任务文件。本 section 不保存配置，每次启动都要传 `--krita` 与 `--knowledge`；总入口由任务根 `run.json` 记录并传入。换输入应使用新名字。

生图按 [模型与通道](../references/model-presets.md) 选择宿主原生能力或自定义接口。订阅或 API、provider 与鉴权由所选 harness 的 CLI 配置，Claude／AGV 使用共享生图工具 `imagegen`。Krita 可执行文件由外部提供；工作流不启动 Krita，只准备私有配置、桥接插件与（Linux 无显示时）共享 Xvfb 并占用名额，agent 通过 `krita` 工具自行启动并以 Python 操作，section 结束时由工作流关闭，详见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。

## 两步制作

- **step01 分件绘制、补全与拼装。** 上游已发布的终止衣片 `parts/clothing/<id>.png` 会直接预置到工作区 `reused-parts/<id>.png`，可按同名文件检查后直接复用。需重绘或补绘的衣片用 `prepare_part_reference` 从三态 SVG 取得颜色参考和控制图，再用 `imagegen` 绘制。逐张检查，在 Krita 中配准、收边和修画，保存 `clothing-depth.kra`，再由独立 reviewer 检查轮廓、画风与补绘衔接，反馈交回绘制会话。
- **step02：边缘精修。** 在 `clothing.kra` 中继续，逐层处理锯齿、残色、过硬线条和补全接缝；保持画布、结构、名称、深度、薄纱透明度与开口。完成自检后交付，不另跑 reviewer。

纯衣服参考 `clothing.png` 是绘画标准，原穿衣角色用于理解穿插关系。单深度衣片对应一个完整绘画层，多深度 part 对应多个保持共同归属与连续性的绘画分片层，按深度排列，无蒙版、无子节点。已经拆开的前后衣片保留独立图层，即使共同运动也不合并。交付衣服分层，不制作身体装配或身体插层说明。

衣片原尺寸满足摆放要求时直接使用。在 step01 需要放大时，可用 [upscale_image](../knowledge/shared/tools/upscale_image/description.md) 等比批量处理，再配准到任务画布。此工具复用[管线准备的 Upscayl CLI](../references/setup.md#超分环境与自动安装)。

画师与审阅者分别使用独立的持久会话。审阅意见和证据由系统工具保存到对应请求的 `review.json`。首轮通过即结束，要求修改时由原画师逐项修复并复核。最多两轮审阅，第二轮所需修复完成后结束。阻断会暂停工作流。

步骤状态、Agent 请求和过程图见[运行目录与恢复](../workflow/README.md#输入产物与续跑)。继续保留原会话，恢复从当前进度换会话，重试只撤回目标及受影响的交付。

## 验证与代码入口

```bash
pnpm check
```

[steps.ts](steps.ts) 定义两步模型与输入输出，[workflow.ts](../shared/raster/workflow.ts) 顺序执行，[run-store.ts](../shared/raster/run-store.ts) 管理配置和标记，[review.ts](../shared/raster/review.ts) 调度新 reviewer 与原绘制会话。完整正文位于 [knowledge/clothing-raster-layering](../knowledge/clothing-raster-layering/)；review / repair 文件名由 `{review_round}` 给出，提示词不固定轮次。

自动测试模拟 App Server 响应，覆盖上游产物读取、路径补全、同线程续跑、两轮反馈全部修复及最终完成标记。

现已完成 [2026-10-19 真实实跑](https://github.com/wu-tian807/AstraLayering/blob/main/demos/jianma/clothing-raster-layering/README.md)：两步及两轮 review／修复结束，保存并重开核对 69 个普通绘画层，导出透明合成 PNG。该运行由外部交接接受前襟跨深度拆层及合理的色块修正，并使用专用 Codex 的临时图片计数压缩补丁；案例说明保留这些边界，关键 KRA 与过程图片可直接查看，LLM 中间记录保留本地。本次已接入通用多深度与 step01 拆层、写回协议；自定义 API 的可选图片预算见[共享网关说明](../patches/README.md#图片容量保护)。

共享安装、路径规则、工具配置和临时错误恢复见 [live2d-maker 使用说明](../SKILL.md)。所有相对输入路径从 `<运行根目录>/<name>/` 解析；本管线管理自身步骤目录，step01 绘制／返修通过 `edit_groups`、`edit_occlusion` 校验并保存对应上游结构，工具失败会直接反馈到当前绘制会话。

多深度与工具协议见 [共享说明](../shared/README.md#多深度与上游修正)。step01 既处理已标注区域，也处理组装中新发现的跨深度；自行拆 KRA 层并记录映射，必要时局部补画，通常只需切分现有像素。后续步骤与 reviewer 保留这些分片，不将同一 part 的多层当作重复。

step01 重点修轮廓缺口、错位和明显画风差异，可用本部件原图可见像素覆盖来拟合，不能串入其他部件；补绘和覆盖间接缝用画笔修自然。step01 的优化主要依靠 reviewer 的框选结果：reviewer 看图确认形体、画风和衔接问题，用框选工具标记位置、相关图层并生成局部对照，绘制者按编号返修。step02 先把整套衣服与参考并排看，列出衣片瑕疵、接缝不足和画风差异的清单，再逐项在所属衣片上用 Krita 修画；结论靠看图，不做像素差异比对。模型配置见 [模型与 harness](../references/model-presets.md)，各步骤预览为最新保存 KRA 的合成画面。
