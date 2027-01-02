# 人物分件与遮挡补全

从立绘准备标准参考、简化图和换装素体。逐层生成部件轮廓 SVG 与遮挡深度表，交给[人物绘制](../raster-layering/README.md)。需要拆衣时，[衣服分件](../clothing-part-layering/README.md)复用简化图和素体。

[安装与前置](../references/setup.md) · [模型与默认力度](../references/model-presets.md)

## 单独运行本 section

从 skill 根目录执行。正式产物保存在任务根目录 `<dir>/<name>/`。

```sh
pnpm part-layering --name my-character --image /绝对路径/角色.png --knowledge /绝对路径/knowledge --no-standard
# 已有首次分组时，制作当前待处理层并登记子组
pnpm section part-layering --name my-character --knowledge /绝对路径/knowledge --from-step step09 --to-step step12 --max-recursive-counts 0
```

`--jobs`／`-j`（别名 `--agents`／`-a`）设置实际 agent 并发上限，默认 3。首次准备须明确指定 `--standard` 或 `--no-standard`，续跑沿用已保存的选项。通用范围规则见[独立 section](../workflow/README.md#单独运行一个-section)。

回环次数从首个待制作层计算。`0` 停在当前层，`1` 允许再做一层。停点在 `step09` 到 `step12` 时默认回环零次。允许回环时，`step09` 和 `step12` 都须在选定范围内。

### 单件轮廓调试

**试画指定部件**。停止源任务的调度后，从 skill 根目录运行分件 Section 的独立命令。用 `groups.json` 里的完整 ID 指定部件，例如 `head_accessories` 或 `head/pin`。同一深度可以重复传入 `--redraw`。

```sh
pnpm section part-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --redraw head_accessories
```

每次在 `<dir>/.redraw/<任务名>-<随机后缀>/` 新建副本，保留当前分组、参考图和其他部件的正式稿，只略过指定件的 SVG 和可选 PNG。Step09 把头饰列为 `todo`，把同组已有轮廓列为 `submitted`。重绘子件需要直属父稿来校验边界，其他组可以尚未拆分。指定父组时也只画它自身。

命令打印新 SVG 的路径。只在副本中查看结果，原任务的分组、交付、会话和 Git 历史保持不变。重绘不运行拆分、合并或其他下游。此选项仅供分件 Section CLI 使用，不能和步骤范围、继续、恢复或重试一起使用。

**继续原任务的当前层**。只传 `--from-step step09` 会复用已交付的轮廓，处理当前层所有待画件。如果头饰和身体都没画完，两者都会派发。

```sh
pnpm section part-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --from-step step09
```

## 参考准备

所有正式参考图保存在任务根目录。`selection.json` 和 `subject.png` 记录主体选择结果，后续生成 `standard.png`、`simplified-subject.png`、`base-subject.png` 和 `dressup.json`。

新任务在 `step03_subject` 判断输入。单一视图用 `reuse_reference` 复制原图。同一主体的多视图由同一个 agent 直接使用原图，调用一次生图生成正面。两种方式都在交付 `subject.png` 前按任务档位等比处理尺寸。选择 `2K` 至 `4K` 时，低于档位起点的主体图最多用 Upscayl 放大一次，再适配目标长边。标准参考直接复用主体图时沿用该尺寸。主体无法唯一确认时，agent 返回 `block: true`，程序将原因写入 `selection.json` 并阻断后续。已绑定标准参考的旧任务继续使用现有输入或交付。判断共用 `preparation_agent_model`，多视图融合共用 `part_standardize_image_model`。

- `--standard` 开启时，agent 判断是否需要调整为标准姿态。需要调整时开启透明背景生图，姿态合适时调用 `reuse_reference`。原图外圈透明时工具直接复制，否则返回去背景提示词，由同一个 agent 调用生图工具。
- `--no-standard` 保留原图姿态。程序直接检查透明背景，能复用就复制，否则调用生图工具去背景。

复用原图或取得生图工具交付的 PNG 后，程序按需在右边和下边补透明像素，让宽和高成为 16 的倍数，再保存为 `standard.png`。继续未完成的标准参考时，先读取已有标准图或工具已保存的 PNG。宽高已对齐就直接交付，否则补边后交付。没有可用图才重新制作。标准姿态与去背景共用 `part_standardize_image_model`。GPT 走原生透明输出，Nano Banana 复用双背景差分。之后依次制作简化和素体参考，拆分从 `step08_initial` 接续。素体保留手套、鞋袜和各自饰件，主体衣装以纯白基础打底替换。

简化与自动素体准备分别由 agent 判断。素体阶段使用 `reuse_reference` 沿用简化参考，交付时将复用理由记为无需拆分衣服；需要独立制作衣服时生成换装参考。关闭衣服拆分时，仍按相同规则准备人物素体。简化 agent 另收到画风参考 [简化参考图片.png](../knowledge/part-layering/step05_simplified/references/简化参考图片.png)（只比较画法）；素体 agent 只读取已简化的角色参考图，按角色体型选用对应的纯文本运动打底提示词直接换装（女角色默认优先超短平角 + 微V运动抹胸，遇审核拦截时改用纯中性平角运动打底兜底一次；男角色使用无上衣 + 紧凑短款平角运动短裤）。图1已有适合制作的插画画风时，简化 agent 直接复用，包括厚涂、手绘和晕染，只在现实照片或高度写实的 3D 渲染时转换；当前画幅没有主体衣装、角色已是素体或已有合适的简洁贴身打底时，素体 agent 直接复用。两个阶段都通过 `reuse_reference` 复用，工具绑定当前参考与输出位置，PNG 原样复制，其他格式统一转为 PNG；需要转换或换装时调用本步骤配置的生图工具。两份完整提示词为 [2-简化图片.md](../knowledge/part-layering/step05_simplified/prompts/2-简化图片.md)、[3-素体参考.md](../knowledge/part-layering/step06_base/prompts/3-素体参考.md)。

工作台使用已验收请求的末次回复作为摘要。只有素体步骤完成后，`dressup.json` 才能决定是否启动衣服分支。

preparation 完成后，总控同时推进人物线（本管线逐层制作 → raster）与衣服线（[clothing-part-layering](../clothing-part-layering/README.md) → 衣服 raster），两线共用同一 `--jobs` agent 名额，见 [workflow](../workflow/README.md#总入口)。已完成的参考与选项直接沿用；选项切换与重试规则见 [workflow](../workflow/README.md#姿态与参考)。生成图后处理见 [shared](../shared/README.md#参考图后处理)。

## 逐层制作

人物轮廓使用 `part_outline_image_model` 选择生图模型。留空时继承 `default_image_model`。Nano Banana 3 可用 Google 生图 API 或 Vertex ADC 输出透明 PNG。绘制、分组和深度分别使用 `part_draw_agent_model`、`part_groups_agent_model` 和 `part_depth_agent_model`。

`step08_initial` 从素体参考识别顶层结构。一级 `face` 包含脸型、五官和双耳，下一层可单独登记 `face/ears`。之后每层执行相同的两步。

1. `step09_outline` 为待办节点制作完整三态 SVG。第一层整批绘制，后续按直属父组分批。同层不同根组可并发，同一根组按序复用会话。蓝色保留原图，橙色标出待补全的形体，透明处留空。可沿父稿的现有边界裁取简单部件，或追踪透明提取图后局部修形。
2. `step12_children` 登记直属节点。可继续拆分的节点标为 `group`，终止节点标为 `part`。当前组已是最小制作单元时，登记空的子节点列表与终止依据。已标为 `part` 的节点无需再拆。完成本层后按执行范围与回环次数处理下一层。

人物与衣服共用 [Paper.js 矢量裁切](../shared/tools/vector-regions.ts)。编辑时将路径及祖先的变换换算到原画布，按填充规则处理自交和孔洞。区域读取和边缘预览按路径的 `data-region` 区分保留与补全，沿用 SVG 的继承变换。绘画参考、复用图和合并预览都保持部件在原画布上的位置。

[`submit_part_svg`](../knowledge/shared/tools/submit_part_svg/description.md) 可用 `reuseExtraction=true` 附带透明提取图。工具核对追踪稿、提取图指纹与配准记录，确认保留区没有新增形体。只擦掉杂点时按最终保留区裁净，按原画布比例对齐且不放大。人物绘制 Step01 把终止部件的同名 PNG 预置到画师工作区的 `reused-parts/<id>.png`。需要补画时可从三态 SVG 生成[绘画参考和控制图](../knowledge/shared/tools/prepare_part_reference/description.md)。

两步分别在自己的角色会话中运行。`agent.json` 的 `main.initial` 用于首次调用，后续使用可重复的 `layer` 轮次。两种提示都在 `"@priors"` 处按 `main.priors` 匹配本轮待办节点，每个先验文件每轮载入一次。轮次中更换会话时，用通用初始规则恢复上下文，部位先验随当前轮次提供。路径与参考见 [人物分件先验](../knowledge/part-layering/README.md)。

## 输出与恢复

| 步骤 | 产物 |
| --- | --- |
| `step08_initial` 首次分组 | `groups.json` |
| `step09_outline` 轮廓与补形 | `parts/character/<id>.svg`、按需复用的同名 PNG 和更新说明后的 `groups.json` |
| `step12_children` 直属拆分 | 原地更新 `groups.json` |
| `step13_merge` 合并 | `preview.svg` |
| `step14_occlusion` 深度 | `occlusion.json`、`occlusion.svg` |

每层的执行记录按 `depthNN` 区分。例如 `step09_outline/depth01` 和 `step12_children/depth01` 分别交付第一层轮廓和第一层直属拆分。工作单元记录本次派发的批次和成员，同一步骤内的部件共用一次 Git 交付。重试已完成的深度步骤会重做该层对应步骤和受影响的下游。

人物、衣服与其他同时执行的管线共用总调度的 `--jobs` 名额。设为 `1` 时串行绘制。一个根组失败后，停止派发新的根组，等已启动的根组收尾后报告失败，保留已提交的节点。全部轮廓完成后才开始本层直属拆分。

### 人物与衣服的共同验收

工具保存前校验候选数据。每轮结束，[checkedTurn](../shared/harness/checked-turn.ts) 的 `validators` 从正式文件重读本轮数据，脚本直写的结果也按同一规则检查。`check` 确认本轮目标齐全。数据问题和缺件在同一工作单元合计最多返修两次，工具报错直接返回当前会话，不扣次数。步骤汇总各批交付，不再追加返修。

| 数据 | 提交和轮末共用的规则 |
| --- | --- |
| [分组树](../shared/part/groups.ts) | `validateGroupTree` 检查 ID 唯一、直属路径、节点类型和 `hiddenInReference` 的布尔值。首次分组只含非空的一层 snake_case 组。直属拆分不允许用父组包装唯一一个 `part`。 |
| [轮廓与可选 PNG](../shared/part/outline.ts) | `validateOutline` 检查 SVG 的画布、当前组绑定和可见矢量形体。默认检查子件是否在直属父轮廓内。确需伸出时，描边 Agent 可在首次提交时传 `outOfParent=true`。提交、轮末和恢复只认当前 SVG 根元素上的 `data-out-of-parent="true"`，分组树中的旧标记不生效，也不迁移。`hiddenInReference=true` 的节点全为补全，不能含保留路径或附带 PNG。正式 PNG 须有透明通道，SVG 中不能有可见补全区。 |
| [遮挡表](../shared/part/occlusion-plan.ts) | `validateOcclusionPlan` 检查表结构、全部终止节点的覆盖和当前输入指纹。 |

轮廓返修只重新开放缺失或损坏的待办节点，保留同批合格稿。中断后继续沿用原会话，恢复由新会话接手未完成的节点及其草稿和提取记录。已交付层的轮廓缺失或损坏时，按提示重试相应步骤。未完成的遮挡规划可复用有效深度表，过期或损坏时重新规划。

若状态为 `saving` 且尚无对应 Git 提交，调度器复查必交文件和该步声明的数据规则，合格后补交，不重新派发 Agent。已有对应提交时只补完成状态。回归用例见[分件交付测试](../shared/tests/part-delivery.test.ts)。

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)

合并只渲染终止部件，保留逻辑分组并隔离 SVG 资源 ID。合并预览、深度候选和最终深度预览都按排序后的终止部件 ID 分配识别色，同一组部件在三张预览中颜色一致。绘画控制 SVG 使用三态配色。

## 深度规划

preview 完成后 `propose_occlusion` 提交全表，按原图、完整部件和可见轮廓核对候选与多深度区域，确认无误后 `submit_occlusion` 发布。组树表示包含关系，深度表表达绘制前后。

当前输出 v3，方向为 `back-to-front`。每个终止部件占一行，在 `note` 中说明依据。单深度用 `level`，跨层同动整体用 `levels: [{ level, region }]` 描述至少两个区域。深度值非负、全表唯一，越大越靠前，可用小数插层。仍可读取 v2 单深度表。实际跨层像素由 Raster Step01 拆分，详见[多深度与上游修正](../shared/README.md#多深度与上游修正)。

深度预览按每件最靠后的深度叠放完整 SVG。多深度件的穿插依据原图和各区域说明检查，像素分层在 Raster Step01 完成。完整交付包含合并预览、深度预览与通过检查的深度表。

未完成的规划用 `sourceHash` 核对分组树、SVG、参考、合并预览和规划提示词。已提交的表可随后续绘制更新。重新进入已完成的分件流程时，检查表结构和当前终止部件的覆盖情况，保留原规划指纹。更新提示词不会让已提交的深度表失效。
