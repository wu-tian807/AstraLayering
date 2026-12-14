# 人物分件与遮挡补全

从参考图准备标准参考、简化图和换装素体，逐层生成部件控制 SVG 与遮挡深度表，交给 [raster-layering](../raster-layering/README.md) 绘制 KRA。模型与默认力度统一见 [模型方案](../references/model-presets.md)，首次安装见 [setup](../references/setup.md)。

## 单独运行本 section

从 skill 根目录执行，数据位于 `<dir>/<name>/part-layering/`：

```sh
pnpm part-layering --name my-character --image /绝对路径/角色.png --knowledge /绝对路径/knowledge --no-standard
# 已有首次分组时，制作当前待处理层并登记子组
pnpm section part-layering --name my-character --knowledge /绝对路径/knowledge --from-step step09 --to-step step12 --max-recursive-counts 0
```

`--jobs`／`-j`（别名 `--agents`／`-a`）设置实际 agent 并发上限，默认 3。首次准备须明确指定 `--standard` 或 `--no-standard`，续跑沿用已保存的选项。通用范围规则见[独立 section](../workflow/README.md#单独运行一个-section)。

回环次数从首个待制作层计算。`0` 停在当前层，`1` 允许再做一层。停点在 `step09` 到 `step12` 时默认回环零次。允许回环时，`step09` 和 `step12` 都须在选定范围内。

## 参考准备

输出 `references/standard.png`、`simplified-subject.png`、`base-subject.png`。原图保留在任务 `input/`。标准参考由 `step04_standard` 交付。姿态判断与调整在这一步完成。

新任务在 `step03_subject` 判断输入。单一视图用 `reuse_reference` 复制原图。同一主体的多视图由同一个 agent 直接使用原图，调用一次生图生成正面。两种方式都在交付 `references/subject.png` 前按任务档位等比处理尺寸。选择 `2K` 至 `4K` 时，低于档位起点的主体图最多用 Upscayl 放大一次，再适配目标长边。标准参考直接复用主体图时沿用该尺寸。主体无法唯一确认时，agent 返回 `block: true`，程序将原因写入 `selection.json` 并阻断后续。已绑定标准参考的旧任务继续使用现有输入或交付。判断共用 `preparation_agent_model`，多视图融合共用 `part_standardize_image_model`。

- `--standard` 开启时，agent 判断是否需要调整为标准姿态。需要调整时开启透明背景生图，姿态合适时调用 `reuse_reference`。原图外圈透明时工具直接复制，否则返回去背景提示词，由同一个 agent 调用生图工具。
- `--no-standard` 保留原图姿态。程序直接检查透明背景，能复用就复制，否则调用生图工具去背景。

复用原图或取得生图工具交付的 PNG 后，程序按需在右边和下边补透明像素，让宽和高成为 16 的倍数，再保存为 `standard.png`。继续未完成的标准参考时，先读取已有标准图或工具已保存的 PNG。宽高已对齐就直接交付，否则补边后交付。没有可用图才重新制作。标准姿态与去背景共用 `part_standardize_image_model`。GPT 走原生透明输出，Nano Banana 复用双背景差分。之后依次制作简化和素体参考，拆分从 `step08_initial` 接续。素体保留手套、鞋袜和各自饰件，主体衣装以纯白基础打底替换。

简化与自动素体准备分别由 agent 判断。素体阶段使用 `reuse_reference` 沿用简化参考，交付时将复用理由记为无需拆分衣服；需要独立制作衣服时生成换装参考。关闭衣服拆分时，仍按相同规则准备人物素体。简化 agent 另收到画风参考 [简化参考图片.png](../knowledge/part-layering/step05_simplified/references/简化参考图片.png)（只比较画法）；素体 agent 只读取已简化的角色参考图，按角色体型选用对应的纯文本运动打底提示词直接换装（女角色默认优先超短平角 + 微V运动抹胸，遇审核拦截时改用纯中性平角运动打底兜底一次；男角色使用无上衣 + 紧凑短款平角运动短裤）。图1已有适合制作的插画画风时，简化 agent 直接复用，包括厚涂、手绘和晕染，只在现实照片或高度写实的 3D 渲染时转换；当前画幅没有主体衣装、角色已是素体或已有合适的简洁贴身打底时，素体 agent 直接复用。两个阶段都通过 `reuse_reference` 复用，工具绑定当前参考与输出位置，PNG 原样复制，其他格式统一转为 PNG；需要转换或换装时调用本步骤配置的生图工具。两份完整提示词为 [2-简化图片.md](../knowledge/part-layering/step05_simplified/prompts/2-简化图片.md)、[3-素体参考.md](../knowledge/part-layering/step06_base/prompts/3-素体参考.md)。

简化与素体步骤各自直接保存最终图片及步骤完成记录。简化的选择理由只保存在 agent 调用日志；素体步骤另写 `step06_base/decision.json`（`{ version, dressed, reason }`）。`dressed: false` 时总控跳过两条衣服管线，组装沿用人物 KRA，阴影照常运行；没有 decision.json 的旧任务按简化图与素体像素是否相同判断，完整规则见 [workflow](../workflow/README.md#姿态与参考)。复制结果原样交付，生图结果在准备函数内部完成后处理；续跑依据已有图片与步骤记录复用。旧任务已完成的图片继续沿用，缺图时按当前单次 agent 流程制作。

preparation 完成后，总控同时推进人物线（本管线逐层制作 → raster）与衣服线（[clothing-part-layering](../clothing-part-layering/README.md) → 衣服 raster），两线共用同一 `--jobs` agent 名额，见 [workflow](../workflow/README.md#总入口)。已完成的参考与选项直接沿用；选项切换与重试规则见 [workflow](../workflow/README.md#姿态与参考)。生成图后处理见 [shared](../shared/README.md#参考图后处理)。

## 逐层制作

人物轮廓使用 `part_outline_image_model` 选择生图模型。留空时继承 `default_image_model`。Nano Banana 3 可用 Google 生图 API 或 Vertex ADC 输出透明 PNG。绘制、分组和深度分别使用 `part_draw_agent_model`、`part_groups_agent_model` 和 `part_depth_agent_model`。

`step08_initial` 从素体参考识别顶层结构。一级 `face` 包含脸型、五官和双耳，下一层可单独登记 `face/ears`。之后每层执行相同的两步。

1. `step09_outline` 制作本层各待办节点的完整三态 SVG（Depth 0 整层处理，Depth ≥ 1 按父组分批，同层不同一级根组可并发绘制，同一根组内按序执行）。蓝色表示保留原图，橙色表示待绘制的形体，透明表示空白。父稿已画出主要外轮廓的简单切分（左右分离对件、单条关节线分段）可直接从父稿裁取，完全遮挡的形体全部标为待绘制。需要生图提取时，`imagegen` 提取透明 PNG（小部件先用 `view_bitmap` 局部裁剪再传 `crop` 给 `trace_part_alpha` 自动回贴原画布），`edit_part_svg` 修正草稿。用 `update_group_note` 可修订本组职责。
2. `step12_children` 在本层轮廓交付后用 `submit_layer_groups` 登记直属节点。能够继续拆分的节点标为 `group`，终止节点标为 `part`。提交空列表可终止当前组，已标为 `part` 的节点由程序写入空的子节点记录。完成本层后按执行范围与回环次数处理下一层。

`submit_part_svg` 要求可见件完成 `svg` 独显与 `edge` 双色边线对照（全遮挡件看 `svg` 与 `blend`），并校验父边界。明确标注 `outOfParent` 的子节点可以超出父轮廓。不含待补全区且保留区未超出已配准提取图时（含纯 `erase` 清理杂点）可提交 `reuseExtraction=true`，程序在不放大的前提下将提取图按原画布比例裁齐、按最终 `preserve` 掩膜裁净并发布为 `parts/<id>.png`。Raster Step01 启动时按文件存在性把终止部件的 `parts/<id>.png` 直接预置到 `step01/workspace/reused-parts/<id>.png`（无额外清单 JSON）；需要重绘时，可随时用 `prepare_part_reference` 从正式三态 `parts/<id>.svg` 直接生成绘画参考图与控制图。

两步分别在自己的角色会话中运行。`agent.json` 的 `main.initial` 用于首次调用，后续使用可重复的 `layer` 轮次。两种提示都在 `"@priors"` 处按 `main.priors` 匹配本轮待办节点，每个先验文件每轮载入一次。轮次中更换会话时，用通用初始规则恢复上下文，部位先验随当前轮次提供。路径与参考见 [人物分件先验](../knowledge/part-layering/README.md)。

## 输出与恢复

| 步骤 | 产物 |
| --- | --- |
| `step08_initial` 首次分组 | `step08_initial/groups.json` |
| `step09_outline` 轮廓与补形 | 正式三态 `parts/<id>.svg`、批准复用时的画布对齐原生分辨率 `parts/<id>.png`（草稿与提取中间文件位于 `step09_outline/<组>/workspace/`） |
| `step12_children` 直属拆分 | `step12_children/<组>/children.json` |
| `step13_merge` 整树合并 | 管线根目录的 `preview.svg` |
| `step14_occlusion` 深度与逐件检查 | 管线根目录的 `occlusion.json`、`step14_occlusion/preview.svg` |

子组步骤目录按 `<父>/children/<名>` 嵌套。每个节点的轮廓和直属拆分各自记录 `.running` 或 `.completed`。正式树由这些交付重建，根 `groups.json` 保留可编辑的名称和说明。轮廓工作区可保存 `outline.draft.svg`、待追踪的 `extracted.incoming.png`、已追踪的 `extracted.png` 与配准记录。续跑优先核对已保存的交付，校验通过后可补记完成。

首次分组、绘制、直属拆分、深度分别使用 `agents/sessions/{initial,draw,groups,occlusion}.json`。`groups` 跨层复用；`draw` 在 Depth 0 使用 `draw.json`，Depth ≥ 1 按层和一级根组隔离会话，保存在 `agents/sessions/draw/<scope>.json`。被替换的会话写入对应的 `.history.jsonl`。

人物、衣服与其他同时执行的管线共用总调度的 `--jobs` 名额。设为 `1` 时串行绘制。一个根组失败后，停止派发新的根组，等已启动的根组收尾后报告失败，保留已提交的节点。全部轮廓完成后才开始本层直属拆分。

- 继续（`--continue`）沿用会话与产物，补做待办节点。
- 恢复（`--resume`）保留产物并清除所选步骤对应的角色会话，下次在新会话中继续。
- 重试（`--retry`）轮廓时重做该节点的 SVG、直属拆分及全部后代。重试直属拆分时从本组已交付的 SVG 重新登记子节点并制作后代。两种操作都即时更新树、保留兄弟分支，清除合并与深度交付，并为 `draw`、`groups`、`occlusion` 换新会话。重试首次分组会重建整棵树并清除四个角色会话。重试合并会重做合并和深度，重试深度只重做深度，两种操作均清除 `occlusion` 会话。

合并只渲染终止部件，保留逻辑分组并隔离 SVG 资源 ID。合并预览、深度候选和最终深度预览都按排序后的终止部件 ID 分配识别色，同一组部件在三张预览中颜色一致。绘画控制 SVG 使用三态配色。

## 深度规划

preview 完成后 `propose_occlusion` 提交全表，按原图、完整部件和可见轮廓检查候选，`check_occlusion_part` 确认每件与每个区域，最后 `submit_occlusion` 发布。组树表示包含关系，深度表表达绘制前后。

当前输出 v3、back-to-front，每个逻辑 part 对应一行：单深度为 `level`，跨层同动整体用 `levels: [{ level, region }]`。数值唯一、越大越靠前，可用小数插层；每个区域带说明与检查依据，v2 单深度表兼容读取。实际跨层像素由 raster step01 拆分，完整协议见 [shared](../shared/README.md#多深度与上游修正)。

深度预览按每件最靠后的深度叠放完整 SVG。多深度件的穿插依据原图和各区域说明检查，像素分层在 Raster Step01 完成。`sourceHash` 绑定树语义、SVG、参考、合并预览和规划提示词，供恢复未完成的深度步骤时校验已有深度表。完整交付包含合并预览、深度预览与通过检查的深度表。
