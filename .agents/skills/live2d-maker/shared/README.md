# 共享运行时与维护

默认配置统一维护在 skill 根目录的 [example.env](../example.env)，由 `shared/default-configuration.ts` 读取。管线和工作台按启动环境 → `.env` → `example.env` 逐项取非空配置。启动时不复制模板，工作台只保存改动项。WebUI 依赖 skill，独立 skill 包含完整配置与解析能力。

日常执行见 [SKILL.md](../SKILL.md)。

共享 harness 运行时按职责分为三个目录：

- `shared/harness/`：跨 harness 环境配置（`WorkflowEnvironment`）、工具定义、日志、回合校验与错误诊断。
- `shared/agents/`：跨 harness 任务分派（`dispatcher.ts`）、通用重试（`runtime.ts`）、CLI 执行器（`claude`／`agv`）、模型、provider 与生图。
- `shared/codex/`：Codex `app-server` 协议适配、模型目录、会话配置、官方 CLI 校验与按需路由。

## 注册 section

模型 Section 可以先独立开发，确定要自动运行时再接入总调度。

1. 在 [模型登记表](model-sections.ts) 中用 ID 登记名称、步骤列表、交付文件、逐步交付检查和执行模块。步骤列表直接引用模块自己的定义。末步完成且交付齐全后才能复用。
2. 通过 `pnpm section <id> --help` 查看独立入口，用 `--dry-run` 检查范围。通用入口从登记表加载模块，独立运行仍要满足该模块的输入要求。工作台会展示已有执行记录。
3. 要接入 `--live`，将 ID 放进 [工作流图](workflow-graph.ts) 的 `liveRoute`。第一项接在阴影后，其余项依次读取上一阶段的模型。最后一项是默认终点。单独登记不会改变总调度的范围和依赖。

人物、服装和组装等并行分支在 [工作流图](workflow-graph.ts) 声明依赖，在[执行入口](../workflow/sections.ts) 绑定各自的运行方式。

在已有 Section 添加普通步骤时，局部声明四项内容。

1. `id` 和 `number` 确定标识和先后。同号分支由 Section 先选定一个，`branch` 可记录实际执行的分支。
2. `inputs` 给出消费方所需文件、来源和可选的内容校验。指定版本输入通过 `sources` 关联执行 ID。
3. `outputs` 给出任务根目录内必须交付的文件，动态清单可在交付时计算。`optionalOutputs` 可提前登记可能改写的文件。仅存在的可选文件随提交保存。
4. `step` 返回执行函数。内部自行安排轮次、分工和验收。使用 [runSection](step-section.ts) 协调开工检查、进度和提交。新文件类型需要专用预览时再扩展展示层。

## 轮次与数据校验

制作、审阅、返修共用 [checkedTurn](harness/checked-turn.ts)。[工作单元](agents/work.ts) 用 `unit` 标识本轮结果，用 `owner` 关联会话。同一会话可以负责多轮。每次收到或复用答复后，调度器依次执行业务声明的 `validators`，把返回值按顺序传给 `check`。没有额外数据规则时只提供 `check`。

以[头部角度](../nine-axis/run.ts)为例，`modelValidator` 读取并校验模型，`checkHeadParameters` 核对本轮需要的参数。

```ts
await checkedTurn({
  agents, task, work: { owner: 'author', unit: round.id },
  validators: [modelValidator(scope)],
  check: (_, [snapshot]) => asCheck('invalid-output', () => checkHeadParameters(snapshot)),
})
```

工具检查入参、版本、操作可行性及本次操作特有的证据，再用数据层规则校验候选。轮末从正式路径重读数据，覆盖 Shell 脚本和原生编辑器直接写入的结果。相同数据和输入应得到相同结论。规则由业务显式选用，独立于 `outputs` 和 `optionalOutputs`。程序不拦截 CLI 调用、不监听文件变化，也不按 Git 差异判定合法性。

- **模型**　[工具保存](deformer/snapshot.js)和[轮末验收](agents/model-validation.ts)共用 [validateModel](deformer/model-validation.js)。[loadRigMaterials](deformer/materials.ts) 提供同一份 KRA 画布和实际图层边界。模型规则只依赖数据及格式，与步骤、角色、目录无关。
- **分件**　人物和服装共用 [validateOutline](part/outline.ts)。分组树记录 `hiddenInReference`。提交、轮末和恢复均检查正式轮廓、父级边界和可选透明 PNG。只有当前 SVG 根元素的 `data-out-of-parent="true"` 可放宽父级边界。`reuseExtraction` 的追踪哈希和配准记录由[提交工具](part/svg-layer-agents.ts)核对。首轮分组、直属拆分和遮挡分别重读正式分组树或深度表。未完成批次可以只补交问题节点。
- **阴影**　`edit_shadows`、阴影交付和带投影表的建模轮次共用 [validateProjectionLayers](projection-validation.ts)，核对原生图层引用、透明度继承和受影裁切底层。阴影交付还用 `validateMaskStructure` 核对原部件和既有蒙版。

`validators` 保留已标记的 `CheckFailure`，其余异常按 `invalid-output` 反馈。`check` 可抛出 `CheckFailure` 或用 `asCheck` 标记可修复的问题，其他异常直接上抛。每个工作单元的两类检查共享最多两次自动返修，工具错误不占次数。步骤检查最终交付完整性，不再开启返修循环。遇到未提交的 `saving` 时，用 `validateSaved` 复查本步适用的数据规则，详见[提交与恢复](../workflow/README.md#git-与完成状态)。

## 累计模型快照

当前模型保存在任务根目录。同一路径在不同提交中形成连续的版本。使用 [defineSnapshotChain](deformer/snapshot-chain.ts) 声明有序模型步骤和必要表。`snapshotFiles` 列出累计输入，严格模式还检查文件是否存在且非空。`modelDeliveryOutputs` 把当前绑定的形状文件并入本步交付。动作、Studio、普通导出和 Cubism 通过当前执行记录查找版本。

- `character.kra` 的原生 UUID 是图层依据。`deformers.json` 和 `parameters.json` 保留累计几何与参数，读取时只应用一次上游变形。
- 关键形文件放在 `forms/`，由制作者按形变应用自由命名、创建和编辑（推荐一个形变应用一个独立 `forms/<id>.json`），不按步骤预设固定文件白名单。
- `motions.json`、`expressions.json` 分别列出 `animations/` 和 `expressions/` 的资源。切换提交时按同一版本读取参数、图层、关键形和资源。
- 编辑权限取决于当前模型与步骤提供的能力。[任务 Git 历史](../workflow/README.md#git-与完成状态)用于版本追溯与恢复。禁止从历史、开工快照和创建者推断编辑或删除权限。

### Cubism 动画

动画制作步骤在快照链声明 `writes: ['motions']`，接入 [edit_motion](../knowledge/shared/tools/edit_motion/description.md)。直接调用 `saveStepSnapshot` 首次发布空表时传入 `writeMotions: true`。未声明动画编辑的步骤沿用上游清单和曲线。

表情预设步骤在快照链声明 `writes: ['expressions']`，接入 [edit_expression](../knowledge/shared/tools/edit_expression/description.md)，首次发布空表时传入 `writeExpressions: true`。未声明表情编辑的步骤沿用上游清单和文件。

面捕映射步骤可通过通用工具 [edit_vtube](../knowledge/shared/tools/edit_vtube/description.md) 查询与批量维护 `vtube.json`，再通过 `view_rig` 的 `signals` 模式联合验证面捕读数、平滑与物理反馈。

Studio 和连续 `view_rig` 共用 [motion.js](deformer/motion.js)。直接参数作为基线，每帧先运行待机，再写入当前有跟踪信号的参数。仅配置映射不会屏蔽待机。Studio 在跟踪之后混入触发动作。两处均在表情混合后求解物理，再更新变形。表情使用[共享播放器](deformer/expression.js)，同一参数最近激活的覆盖项接管前一项，再应用乘算和加算。

参数曲线以 `parameters.json` 中的 ID 为目标，`add` 叠加曲线值相对参数默认值的差。模型曲线支持 `EyeBlink`、`LipSync` 与 `Opacity`。`PartOpacity` 按 KRA 组 UUID 对应的公开部件 ID 作用于该组及其后代。模型和部件透明度属于绘制状态，不参与物理输入。

## 模型参数目录

标准参数 ID、功能分组、显示顺序和姿势对应的驱动统一维护在 [deformer/parameter-catalog.js](deformer/parameter-catalog.js)。新增标准参数时在这里登记。五官制作、头身姿势和驱动生成、面捕映射及 Studio 直接引用相应定义。

`inspect_paramaters` 的 `standard` 列出标准 ID。首次编辑或绑定时才将对应定义写入快照。自定义 ID 先用 `create_parameter` 创建，后续和标准参数共用 `set_parameter`。

`inspect_paramaters` 和 Studio 从 `buildParameterCatalog` 读取可控输入、物理输出和全部参数的分组及计数。参数是否存在及其范围、默认值取自 `parameters.json`。物理输出取自所有物理组的 `outputs`，即使同时作为下游输入也保留输出身份。外部可控项排除物理输出，物理页再从中选出物理组实际使用的输入。制作轮次和图层显隐不改变可控参数。

`vtube.json` 按信号列出有效目标与失效原因，目标参数同时保留原功能分组。无映射时仍可查直接输入。自定义 ID 归入其他，同样参与物理和面捕关系计算。

## 工具与模型

每个步骤的 `agent.json` 声明工具，启动时一次注册。工具参数、说明和实现分别维护：

| 内容 | 位置 |
| --- | --- |
| 参数 schema | `shared/tools/<name>/schema.json`；section 可提供专用 schema |
| 共用工具说明 | `knowledge/shared/tools/<name>/description.md` |
| 管线专用说明 | `knowledge/<section>/tools/<name>/description.md` |
| 步骤专用说明 | `knowledge/<section>/<stepNN>/tools/<name>/description.md` |

启动检查核对声明、schema 和实现。`submit_part_svg`、`submit_layer_groups` 等业务工具由步骤声明。系统负责按角色和请求注入阻断、审阅及读取反馈的工具。工具说明规定调用方式，工具实现校验路径和写入内容。

生图能力由 `tools` 中的 `imagegen` 声明决定，`.env` 选择模型与服务。自定义生图通过共享的 `imagegen` 函数交付，原生生图沿用所选 CLI 的订阅入口，两者互斥。

Raster 的 review 使用独立 thread 和自己的工具。Repair 续接 main 的绘制 thread 与工具，单独配置提示词。模型与服务协议见 [模型方案](../references/model-presets.md)。

人物与衣服的 `step09_outline` 使用 `trace_part_alpha` 将提取 PNG 追踪并配准到原画布。用 `preview_svg` 的 `svg`、`blend`、`edge` 核对轮廓与原图叠加，`crop` 控制预览窗口；确认后调用 `submit_part_svg` 发布正式 SVG（按需附带配准后的提取 PNG）。

读取与预览接受可读本地路径及符号链接，参考图沿用生图工具返回的位置。自定义生图工具 `imagegen` 的 `input_images` 与可选 `output_path` 只接受绝对路径，`output_path` 省略时使用默认生图目录；原生 Codex 生图保留自身保存位置并返回绝对 `savedPath`。两类生图返回或 agent 回复的相对 `savedPath` 直接报错，不按任何目录猜测。

Krita 的操作由 [krita 工具说明](../knowledge/shared/tools/krita/description.md) 提供，软件路径由工具内部使用。FFmpeg 同样通过 `extract_video_frame` 工具调用。私有进程、并发名额与显示环境见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。

总调度完成预检后为本次任务生成一份直接工具调用模型目录，各 section 进程只读复用。独立 section 在进程内按配置共享；连接或认证配置变更时重新准备，动态认证保留逐次加载。配置缓存放在任务目录，运行中不覆盖。

每轮按当前任务组装工具，绑定工作区，生成对外声明和本地执行表。工具变更本身不会触发会话替换。工具调用失败时把错误交给 Agent，Agent 可自行使用仍可用的工具或 Shell。工作流不自动执行替代命令。

Codex 通过 App Server（`codex app-server`）执行。工作目录、工具定义或生图开关改变时会重连原线程。Codex 保留创建线程时的动态工具声明，新增工具和修改后的参数定义在新线程中生效。旧线程按名称调用当前实现，已移除的工具会返回未注册错误。

Claude／AGV 的工具活动按长度截断后镜像到 `workflow.log`，完整记录在请求目录的 `events.jsonl`。总控并发运行的管线各在独立 worker 进程中，agent 名额由总调度统一按 `--jobs` 分配，跨进程共享。只有工具内部明确等待另一个模型的分支才临时释放本地与共享名额，等待结束后重新取得名额再返回工具结果。普通工具及服务退避仍保留名额，取消的父回合不重新排队等待名额。

每个分区首次新建 Codex 会话时确认一次视频查看能力，后续会话复用结果，并发启动也只查询一次。分区独立启动和总调度启动的行为一致。不同分区各自确认，结果只留在当前进程内。

查询使用当前 App Server。查询时只允许官方 Video Understanding 的 `video_view`，通过 `app/installed` 刷新可调用状态。正式会话仍授权 `get_metadata` 和 `video_view`，其余应用和个人插件保持关闭。使用官方工具时，本地视频可能上传。只有明确缺失、停用或不可调用时才提供本地 [video_view](../knowledge/shared/tools/video_view/description.md) 并记录选择。查询失败时记录提示，保留原生配置并继续。响应快慢和模型网关不决定选择。续接时只给原有本地声明接回当前工作区的实现。原线程只提供官方视频工具时，即使后来失去访问权限，也不会自动补入本地工具。

Claude Code 和 `agy` 启动或续接时都按本轮工具重写配置，包括本地 `video_view`。Claude Code 对工作流的 MCP 服务启用 `alwaysLoad`。`agy` 走 Vertex ADC、OpenAI 兼容接口或原生登录时，对本轮每个 MCP 工具启用 `eager`。自定义 GenAI 网关保留请求中的原生声明，仅为该请求实际补入的函数转发本地调用。同名原生工具沿用原生处理。该模式下 `agy` 的 MCP 清单留空。

会话恢复由 CLI 适配层处理。Codex 的 `shared/codex/tool-agent.ts` 为工作流子会话关闭 `features.goals`，防止原生 goal 自动续跑抢先启动回合；恢复时若仍有活动回合，先请求 `turn/interrupt` 并等待该回合的 `turn/completed`（最多 30 秒），再提交原始输入和 outputSchema。

若提交仍遇到 `ActiveTurnOutputSchemaMismatch`，重新查询活动回合、中断后立即重试一次；仍不能安全恢复时，由共享的有界会话替换机制保留记录与产物新建 thread，不占用网络退避次数。

工具、消息、用量、错误和完成事件必须携带与当前回合匹配的 ID；缺少 ID 时明确报协议错误并结束连接，旧回合的工具与结果不能执行或结束新任务。

Claude 使用一次性 `--print --resume` 且禁用定时唤醒工具；AGV 使用 `--conversation`，按当前 user_input 边界核对终态，两者均校验恢复后的会话 ID。共享层只负责错误分类、重试预算与会话替换，不实现某个 CLI 的中断协议。

## 多深度与上游修正

`occlusion.json` v3 每个逻辑 part 只有一条：单深度使用 `level`，多深度使用 `levels: [{ level, region }]`，二者互斥。深度数值唯一，从后往前排序，可用小数插入；v2 单深度仍兼容。多深度表示同动整体跨层，不强制回 part 拆树，实际绘画分片由 raster step01 在 Krita 中实现，保持连接和归属。

人物和服装的 step01 绘制与返修可用 [edit_groups](../knowledge/shared/tools/edit_groups/description.md) 修改分组，用 [edit_occlusion](../knowledge/shared/tools/edit_occlusion/description.md) 修改深度。两条线的 step02 也都提供 `edit_occlusion`。step01 审阅者可用框选工具标注问题。各角色使用的工具见[绘制流程](raster/part-section.ts)和相应步骤的 `agent.json`。

[结构工具](raster/structure-tools.ts)保存前核对分组树、全部终止节点的深度覆盖和 SVG 引用。写回时保留 `hiddenInReference` 与拆分依据，分组工具不改 SVG。终止部件 ID 改变时同时提交完整深度表。版本、方向和上游 `sourceHash` 由程序管理。校验失败会保留原文件并向当前 Agent 返回原因。

两条绘制线在 step01、step02 结束时通过 `deliveryWarnings` 记录额外的“结构检查提示”。这些提示保留步骤完成状态和原有视觉审阅轮数。需要 Krita 的步骤中，绘制、审阅与返修 Agent 均有 `krita` 工具。各 CLI 沿用共用函数工具通道和原有会话恢复能力。Codex 使用 `danger-full-access`，Claude 和 agy 使用 `--dangerously-skip-permissions`。

### Harness 登录与会话契约

各 CLI 的原生会话位于任务 `agents/<sessionId>/`。接入新的 harness 必须定义登录来源、认证生效时机和原生上下文恢复方式。续跑时按会话分配和已保存的 harness 定位原生会话。

当前文件型登录来源为 Codex 的 `CODEX_HOME/auth.json`、Claude Code 的 `CLAUDE_CONFIG_DIR/.credentials.json`，以及 Antigravity 的 Gemini 目录下 `oauth_creds.json`、`google_accounts.json` 和应用数据目录下 `jetski_state.pbtxt`；未指定目录时使用对应 CLI 的本机默认位置。已同步的来源文件被移除时，下一次调用移除其会话内副本。旧会话升级后第一次调用以当前原 CLI 文件为准；此后仅在来源变化时更新副本。Codex 还读取所选 provider 配置；认证变化时重启后台进程并恢复原 thread，动态 `auth.command` 在下一轮重新启动 CLI。Claude 的 `apiKeyHelper` 由 CLI 执行。macOS 下 Antigravity 复用订阅登录时，在私有 `HOME` 中仅软链宿主 `~/Library/Keychains` 供钥匙串鉴权，切换至 Vertex ADC 或自定义网关时移除该软链；继承原生 `AGY_ADC_AUTH=true` 且未显式指定 `GOOGLE_APPLICATION_CREDENTIALS` 时，在隔离 `HOME` 前解析宿主默认 gcloud ADC 文件路径。其他平台或 CLI 的系统钥匙串登录（如 macOS 下按 `CLAUDE_CONFIG_DIR` 哈希命名的 Claude Code 钥匙串项）须由对应适配器明确接入，不能假设上述文件同步涵盖它们。

新 harness 的验证必须覆盖：首次登录、同一会话更换和移除原 CLI 凭据、原 CLI 未变化时会话内 token 刷新、动态认证（如适用），并确认仍使用原会话及保留产物。真实服务验证与模拟验证分别记录，凭据不得进入提示词、日志或仓库。

绘制和修复共享画师上下文，审阅者另行分配并保留原生会话。系统按角色注入提交与读取工具，职责和调用约束在工具 description 中维护。

## 参考图后处理

新生成的 simplified、base-subject 和纯衣服参考以 `standard.png` 为统一画布。真实 alpha 直接保留，Nano 的透明请求由共享生图通道双背景差分恢复，不额外安装 Python 抠图环境；处理方式见 [生图配置](../references/model-presets.md#生图执行与透明处理)。

旧式不透明参考只做 Node 颜色键与去溢色，边缘无可靠背景时保留并记录；它不承担语义分割。不同尺寸用 Sharp 等比缩放并居中透明补边，不裁紧角色；已合格且无需缩放时保留原字节。处理前原图与报告追加保存到 `references/archive/`，归档不参与恢复或完成判断，旧任务已有参考仅校验复用，不重新处理。

## 提示词模板与动态位置

工作流自己提供的任务文字以 `knowledge/` 下的 Markdown 为来源，每步由 `agent.json` 声明拼接的文件与工具。代码不在正文后临时拼接制作要求；占位符单次替换，输入正文或 JSON 数据里的花括号不会再次求值。

`initial` 可配合有序的 `then` 定义多轮任务，每轮的 `prompts` 顺序拼装。保存工作单元与会话分配，续跑时按已完成的连续前缀选择下一轮。审阅和修复由 [review.ts](raster/review.ts) 安排。

人物和衣服的轮廓、直属拆分步骤以及单上下文动态回环步骤用 `main.initial` 开始角色会话，可在 `main.then` 中一个或多个轮次上设置 `repeat: true` 声明可重复的阶段轮次（`review.repair.then` 不支持 `repeat`）。可选的 `main.priors` 由 `{ "match": ["arms/*/hand/*_finger"], "prompts": ["prompts/priors/fingers.md"] }` 这样的规则组成。规则中的任一模式命中本轮任一待办 ID 时，`"@priors"` 在声明位置按规则和文件顺序插入对应先验，同一文件路径每轮只插入一次。

模式完整匹配节点 ID，`/` 分隔层级，`*` 仅匹配同一段内的零个或多个字符。`"@priors"` 可放在 `main.initial` 或 `main.then[].prompts` 中，并与 `main.priors` 配套声明。启动时检查所有声明的文件及其固定参考引用。没有待办 ID 时展开为空，恢复上下文因此只带通用初始规则。九轴仍可用 `prompts/groups/<组 ID>/` 为单组提供覆盖文件。

每次调用绑定启动时的知识目录；同进程的其他调用不能改变它。Web 全局设置只提供新任务默认值，总控在任务根 run.json 保存本任务的 knowledge、Krita 等参数，已有任务可单独修改，section 每次接收这些启动值。

### 动态位置

步骤提示词只使用以下变量：

| 变量 | 含义 |
| --- | --- |
| `{input}` | 用户上传的原图（扩展名不固定）。 |
| `{group_id}` | 方向或单组作用域步骤的当前标识（如头部九轴的方向名）。 |
| `{layer_depth}` | 分层循环当前层号（如 `01`、`02`）。 |
| `{layer_todo}` | 本轮轮廓或直属拆分的待处理节点 ID 列表。 |
| `{layer_groups}` | 本层各节点的明细列表（种类、状态标记、note 及相关路径）。 |
| `{review_round}` | 当前审阅或修复轮次。 |
| `{width}`、`{height}` | 画布尺寸。 |

任务产物使用 `{uri:…}`，相对任务根目录解析。`{reference:…}`、`{shared_reference:…}` 解析为先验随附的素材。访问固定版本时由步骤绑定实际文件位置。`workspace` 内的临时文件由工具或会话当前目录定位。

### 恢复与生图适配

`knowledge/shared/prompts/runtime/` 中的模板是恢复或外层固定句：

| 模板 | 用途 |
| --- | --- |
| `visual-context-summary.md` | 图片历史压缩辅助模型的底层维护指令；缺失或为空时快速报错。 |
| `agent-turn.md` | 所有 CLI 共用的路径约定与工作区说明，无变量。 |
| `interrupted-task.md` | 会话仍可接上时只发这一句。 |

生图 API 的外层模板在 `shared/prompts/`：[生图请求](prompts/image-request.md)与 [Nano 纯色背景](prompts/nano-solid-background.md)（`{drawing_prompt}`、`{background_instructions}`、`{background_hex}`）保留原始绘制要求，并为 Nano 透明后处理补充独立的背景要求；[Nano 仅换背景](prompts/nano-background-replacement.md)（`{background_hex}`、`{width}`、`{height}`）在第二次请求仅附第一张原始 RGB 图，保持前景与画布，用双背景差分恢复透明 PNG。

工具说明来自 `knowledge/` 中的 `description.md`，参数来自代码中的 `schema.json`（见[工具与模型](#工具与模型)）；宿主原生工具的定义由宿主提供。模型、API 凭据和构建环境不写进这些制作提示词。

### 查阅实际请求

每次请求保存在 `agents/<sessionId>/requests/<requestId>/`。`prompt.md` 保存实际正文。`request.json` 的 `promptBindings` 记录匹配的模板文件、摘要、占位符、实际值和适用的任务相对路径、读写用途与输入版本。`result.json` 的 `finalResponse` 用作已验收请求的摘要。图像后处理记录放在相应请求的 `image-processing/` 中。

未知 agent 错误使用带随机抖动的指数退避，最多重试 10 次；明确的认证、额度、无效请求和本地操作错误直接失败。结构化终态中明确的 HTTP 4xx（408、409、429 除外）也直接失败；明确的策略拒绝保留原始诊断并停止。会话丢失、容量超限和上下文溢出分别处理。重试保留会话与已有产物。

## 维护检查

修改配置或共享调用层时，运行相关自动检查；接入新模型、CLI 或协议时，按所选路线验证工具调用与会话恢复。命令与覆盖范围见 [验证说明](VALIDATION.md)。

## 工作区与产物

[运行目录与恢复](../workflow/README.md#输入产物与续跑)定义持久文件布局。`agents/agent.jsonl` 追加分配，重启从索引恢复每个步骤的编号。并行任务先分配再执行，编号与完成顺序无关。`workspace/<section>/<step>/<编号>/` 是会话工作目录。`agents/progress/<executionId>.json` 关联执行、工作单元、分配与当前请求。

[轮次验收](#轮次与数据校验)耗尽返修次数时优先显示 Agent 的最后解释。所有 Agent 自动获得 `report_blocker`。工具确认阻断后在请求目录原子写入 `blocker.json` 并停止。

审阅者自动获得 `submit_review`。工具校验并原子保存一份 `review.json`，结论为 `pass`、`revise` 或 `blocked`。修复时通过 `read_review` 读取原提交。预览按请求索引读取同一份结论和证据，无需生成 Markdown 报告。工具说明统一维护在 [system-tools.ts](agents/system-tools.ts)，无需写入步骤的 `agent.json` 或重复进制作提示词。

## 物理数据

[inspect_rig](../knowledge/shared/tools/inspect_rig/description.md) 查询原始图层和蒙版。[inspect_paramaters](../knowledge/shared/tools/inspect_paramaters/description.md) 与工作台共用可调输入目录，按需返回模型绑定和关键形结构。[view_rig](../knowledge/shared/tools/view_rig/description.md) 统一显示姿势与运动。独立姿势分别求稳，连续片段先映射后求解，将 WebGL 渲染的每帧写入原速视频，保留末键之后的余韵。静态对照仍直接附图。

`view_rig`、流程页和 Studio 共用[全身与半身取景](deformer/preview-frame.js)。按模型的关键形范围、父级变换及整模移动预留空间，镜头不依赖本次动作。全身允许越过原画边缘，半身按默认姿势估算腰线和头顶留白。手动缩放、局部坐标、配准和导出保留各自的坐标。

连续预览返回完整 MP4，复看时从同一文件选段取帧。仅为 `physicsStats.params` 点名的物理输出计算混合后轨迹及其各来源的限幅数据。`physicsStats.window` 可缩小统计区间，停后衰减仍依据整段停留计算。视觉判断由制作者完成。

头身物理分开编辑加算关键形与[原生摆链](../knowledge/shared/tools/edit_physics/description.md)。输入标准化、权重、方向、多段摆锤、取节、弧度倍率和输出影响度直接写入原生表。多个输出依次与参数当前值混合，调整时序、权重或分组顺序不改网格。投射部件和影层通过共同的父变形器继承姿势与摆动。影层的独立关键形修正落点、形状和浓淡。投影表只记录关系，编辑局部网格不会改写其他层。物理和阴影制作均能隔离物理通道查看静态关键形。连续预览在信号映射或物理求解之前按通道作保形三次 Hermite 插值，同向通过，起止、停留和换向处速度为零。

跨流程调用 `defineSnapshotChain` 时可传入前一段的末步作为第三个参数。物理编辑步骤声明 `writes: ['physics']`。`edit_physics` 按 ID 编辑和删除当前模型中的物理组，沿用的组和新建的组规则相同。`inspect_physics` 按当前输出绑定展示分组。只改输入时沿用原有关键形。

`edit_physics` 和原生表的输入、输出 `weight` 都是 0–100 的百分比。同组同类型输入的权重合计最多 100。输出按组顺序依次混合，权重 100 会覆盖当前值。发布文件是 `physics.json`（版本 2，`kind: physics3`）、`parameters.json` 和对应的本地关键形。续作、预览和导出都直接使用这些文件。工作台和工具均用 [deformer/physics.js](deformer/physics.js) 推进模拟。摆链和关键形可以各自调整数量与细节。

### 参数定义与关键形

参数目录统一提供标准 ID、分组、用途和建议起点。实际范围、默认值、说明与绑定键位由 `parameters.json` 保存，内置标准参数不可删除。物理输出根据当前物理组推导，未归类的自定义参数列入其他。工作台与 `inspect_paramaters` 使用同一份目录，`view_rig` 只接收当前有效输入并渲染。

每个对象持有自己的关键形表和 BlendShape。制作者决定几何文件名、轴和键位。插键从当前插值生成独立姿势，多轴表同步补齐相交位置。工作台单轴标记取实际键值并集，二维标记仅取同一张表中的交点。

制作工作流只接受 v2 的 `parameters.json`，包括新建、继续、恢复和重试。制作读取使用 `loadAuthoringSnapshot`，跨步骤继承与保存只接受 `ObjectSnapshot`。`deformers.json` 和形状文件独立版本化，分别使用版本 3 和版本 1。

- `parameters` 保存参数定义，`objects` 以变形器 ID、画层 UUID 或 Glue ID 为键。制作、预览和导出直接读取对象的表。
- `forms/<source>.json` 按 `poses[姿势名][对象 ID]` 保存几何和外观。多个对象可以共用文件和姿势名，未被对应对象的表引用的草稿不会参与求值。表操作的 `targetIds` 只在工具层批量选取对象，无需持久化组 ID。
- `kind: "ordinary"` 是普通参数。每个对象有至多一张 `grid`，含 `source`、`axes` 和 `keyforms`，可以含多条轴，默认值可以非零。X、Y 共同决定肩部形状时，直接修改肩部的联合关键形。
- `kind: "blend_shape"` 是有独立输入的增量。`objects[对象 ID].blendShapes[参数 ID]` 保存 `source`、非零键的 `deltas` 和可选的 `constraints`。零点固定无增量。其他普通参数或 BlendShape 可以限权，多条曲线取最小值。限制只衰减已有输入，不能驱动该参数。导出采样完整增量，运行时只应用一次权重。画层和变形器支持几何、透明度、正片叠底色和滤色，画层另支持绘制顺序。显隐开关、反射和 Glue 强度使用普通表。
- 在普通 X 表上扩展 Y 时，新行共享原姿势。对单格编辑会分离共享引用。两轴基准交叉处是 B，对应单轴局部形状是 X 和 Y。合成起稿按 X + Y − B 组合点、旋转原点和角度，缩放按 X × Y ÷ B 组合。结果写入普通关键形，不额外保存运行时修正量。显式原形、已有独立几何和外观保留，指定覆盖槽位时只重建所选几何。反射需单独制作。
- 扩维、合成和覆盖都由制作者发起。`dryRun` 可预览本批的新增定义、姿势增删、合成交点和表规模。按交点编辑时回执列出原姿势和实际保存的姿势。同一姿势也可按名字整体编辑。换表和解绑保留本地草稿，交付仍只包含被引用的形状文件。
- 共同运动可放在父级，局部组合只在需要它的节点上展开。数量反馈按实际目标分别统计本层和全部父级展开后的普通表，独立增量单列。计数包含导出需要的默认键与端点，省略没有动态轴的常量。规模估算和角落覆盖信息供创作判断，不触发自动拆表、加键或改层级。
- `deformers.json` 中的 Warp 以 `divisions: [列数, 行数]` 保存分割数。默认 2 × 2 格有 9 个控制点。普通关键形、BlendShape 和未绑定草稿使用同一个 Warp 的分割数。带几何的姿势按行保存 `(列数 + 1) × (行数 + 1)` 个点，省略 `cols` 和 `rows`。Mesh 姿势仍用这两个字段声明局部网格。主动调整 Warp 分割数时，所有来源的形状同时重采样，报告原控制点处的最大偏移。
- v2 的嵌套 Warp 先将子层控制点移到父层变形后的位置，再在子格内插值。每个子层在休止和运动中都使用自己的分割数。父层不会替子层加密。旋转关节跟随父层的轴心位置和局部朝向，后代绕关节转动。制作端正逆变换、浏览器和默认混合导出共享此约定。Glue 接缝和不支持的层级仍可能烘焙到画层，导出报告列出受影响的变形器。

### 几何校验

制作时检查当前模型中的所有局部形状，包括 `forms/` 下未绑定的草稿。网格按单元检查方向，计入显式镜像后，雅可比行列式须为有限正值。压缩比例没有额外下限。

[运动检查](deformer/motion-geometry.js)按实际绑定、父子关系和 Glue 接缝选择相关对象。在声明的键位间抽查四分之一、中点和四分之三位置，覆盖单轴和双轴插值，并抽查普通形、BlendShape、限权与父子变形的相关键位组合。阶跃段只取键位。有限采样可发现部分中途翻折或退化，无法证明连续参数域内每个姿势都安全。校验只报告问题，如何修形由制作者决定。

### 工作台读取与旧工程兼容

磁盘读取 `loadStepSnapshot` 和工作台的 `readDisplayModel` 均由 [model-reader.js](deformer/model-reader.js) 按当前快照的 `parameters.json.version` 选择解析器。v2 使用 [object-model.js](deformer/object-model.js)。缺失版本号、未知版本或混用两种表结构都会报错。

v1 仅支持加载、工作台展示和导出。[只读解析器](deformer/legacy-v1.js) 处理旧绑定、对象归属推断和连续场嵌套。[旧版导出](../cubism-export/legacy-v1.ts) 负责旧绑定的联合采样与约束转换。读取时保留原格式，切换工程或历史提交时重新按所选快照识别。

预览和 Studio 从 [browser-modules.ts](deformer/browser-modules.ts) 共享浏览器模块清单。增加浏览器依赖时同时检查入口导入图和工作台 HTTP 路由，持久化依赖仅在 Node 端加载。
