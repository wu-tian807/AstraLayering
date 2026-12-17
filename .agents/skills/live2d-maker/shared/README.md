# 共享运行时与维护

默认配置统一维护在 skill 根目录的 [example.env](../example.env)，由 `shared/default-configuration.ts` 读取。管线和工作台按启动环境 → `.env` → `example.env` 逐项取非空配置。启动时不复制模板，工作台只保存改动项。WebUI 依赖 skill，独立 skill 包含完整配置与解析能力。

日常执行见 [SKILL.md](../SKILL.md)。

共享 harness 运行时按职责分为三个目录：

- `shared/harness/`：跨 harness 环境配置（`WorkflowEnvironment`）、工具定义、日志、回合校验与错误诊断。
- `shared/agents/`：跨 harness 任务分派（`dispatcher.ts`）、通用重试（`runtime.ts`）、CLI 执行器（`claude`／`agv`）、模型、provider 与生图。
- `shared/codex/`：Codex `app-server` 协议适配、模型目录、会话配置、官方 CLI 校验与按需路由。

## 注册 section

在 [section 注册表](../workflow/sections.ts) 添加入口，将收到的 `selection` 和运行选项传给 [runSection](step-section.ts)。步骤声明填写编号、名称与必需文件 `requiredFiles`，并提供具体工作函数。通用命令按注册表发现该 section，解析范围、读步骤标记并验证前置交付。若 section 要加入总路线，在总调度中声明顺序与上游依赖。

同编号分支由 section 按配置和已有记录选定后交给执行器。有回环的流程用 [createStepLoop](step-range.ts) 声明回环两端，以首个待处理轮次起算。人物与衣服共用 [layer-scheduler.ts](part/layer-scheduler.ts)，逐层执行 `step09_outline` 和 `step12_children`，整树交付后合并并规划深度。节点进度从步骤标记及产物重建，角色会话由 [role-session.ts](part/role-session.ts) 独立维护。

## 累计模型快照

原生变形模型按 [defineSnapshotChain](deformer/snapshot-chain.ts) 的声明顺序继承。每步只声明本步新增的绑定与关键形组 `forms`、负责写入的可选表 `writes`，以及需要独立编辑时的画稿文件名 `artwork`。省略画稿即沿用上一份。当前示例见 [headModels](nine-axis.ts)。

- 每步交付完整的 `deformers.json`、`parameters.json`。`physics.json`、`vtube.json` 和 `motions.json` 自首次产生起逐步随模型保存。预览和导出按所选步骤读取本地表。头部 Step04 从 Step03 直接继承脸部关键形。Step05 完成头饰后，Step06 基于颈部接点建立 Z 轴，Step07 继承三轴做头颈修补。Step08 完成头部无源物理并将快照交给身体 Step01。身体[累计快照链](../body-nine-axis/physics-stage.ts)依次编辑 X 转身、Y 俯仰、Z 侧倾、日常远近和可选的角色横移。X 建立全身姿势结构，XY 叠加修形由 Y 写入本步的 `forms/bodyY.json`。Step06 编辑画稿和姿态明暗，Step07 编辑物理，Step08 首次写入头身面捕映射。此前可直接用模型参数或工作台鼠标 X/Y 绑定预览。
- `forms/*.json` 只由创建它的步骤写入。跨步时，绑定的 `source` 和内存中的关键形索引一同改为相对任务根目录的路径。连续继承仍引用最初的文件。
- `motions.json` 列出待机与触发动画。旧快照缺少清单时按空表读取。本步的 `source` 可以是动画 ID 或 `animations/<id>.motion3.json`，后继步骤统一引用原作者步骤在任务中的完整相对路径。续跑只补缺失的清单，导出同时收集被引用的文件。
- 后继步骤用 `openSnapshotStage` 读取已完成的直接上游，从 `base` 构造初始模型并调用 `seed`。续跑先核对已存成果，只有缺失项可补齐。关键形工具只开放 `writableForms`，编辑和完成前均用 `check` 检查继承内容。修复旧表时 `repairTables` 禁止写入任何关键形。
- 交付清单用 `snapshotFiles` 同时列出本步表和依赖的画稿、关键形。引用文件属于上游，清理本步时必须保留。新增步骤须覆盖跨多步引用、丢失依赖、冲突保留和中断续跑。

### Cubism 动画

动画制作步骤在快照链声明 `writes: ['motions']`，并把 [edit_motion](../knowledge/shared/tools/edit_motion/description.md) 和本步的 `assertEdit` 一起接入。可用 `writableAnimations` 限定可写的本地文件。直接调用 `saveStepSnapshot` 首次发布空表时传入 `writeMotions: true`。未声明动画编辑的步骤沿用上游清单和曲线。

表情预设步骤在快照链声明 `writes: ['expressions']`，并把 [edit_expression](../knowledge/shared/tools/edit_expression/description.md) 与本步的 `assertEdit` 一起接入。可用 `writableExpressions` 限定可写的本地 `.exp3.json` 文件，首次发布空表时传入 `writeExpressions: true`。未声明表情编辑的步骤沿用上游清单和文件。

面捕映射步骤可通过通用工具 [edit_vtube](../knowledge/shared/tools/edit_vtube/description.md) 查询与批量维护 `vtube.json`，并用 `allowedOutputs` 与 `assertEdit` 保护上游映射与非目标参数，再通过 `view_rig` 的 `signals` 模式联合验证面捕读数、平滑与物理反馈。

Studio 和连续 `view_rig` 共用 [motion.js](deformer/motion.js)。每帧先处理面捕或直接参数输入，再应用待机和已触发的参数曲线，最后进行物理求解和变形。动画以 `parameters.json` 中的参数 ID 为目标，`add` 叠加曲线值相对参数默认值的差。标准文件里的 `Model` 和 `PartOpacity` 曲线保留供导出，本地播放器只写入 `Parameter`。

## 模型参数目录

标准参数 ID、功能分组、显示顺序和姿势对应的驱动统一维护在 [deformer/parameter-catalog.js](deformer/parameter-catalog.js)。新增标准参数时在这里登记。五官制作、头身姿势和驱动生成、面捕映射及 Studio 直接引用相应定义。

`inspect_paramaters` 的 `standard` 列出标准 ID。首次编辑或绑定时才将对应定义写入快照。自定义 ID 先用 `create_parameter` 创建，后续和标准参数共用 `set_parameter`。

`inspect_paramaters` 和 Studio 从 `buildParameterCatalog` 读取可控输入、物理输出和全部参数的分组及计数。参数是否存在及其范围、默认值取自 `parameters.json`。物理输出取自所有物理组的 `outputs`，即使同时作为下游输入也保留输出身份。外部可控项排除物理输出与本轮锁定项，物理页再从中选出物理组实际使用的输入。

`vtube.json` 按信号列出有效目标与失效原因，目标参数同时保留原功能分组。无映射时仍可查直接输入。自定义 ID 归入其他，同样参与物理和面捕关系计算。

## 工具与模型

每个步骤的 `agent.json` 声明工具，启动时一次注册。工具参数、说明和实现分别维护：

| 内容 | 位置 |
| --- | --- |
| 参数 schema | `shared/tools/<name>/schema.json`；section 可提供专用 schema |
| 共用工具说明 | `knowledge/shared/tools/<name>/description.md` |
| 管线专用说明 | `knowledge/<section>/tools/<name>/description.md` |
| 步骤专用说明 | `knowledge/<section>/<stepNN>/tools/<name>/description.md` |

启动检查核对声明、schema 和实现；`submit_part_svg`、`submit_layer_groups`、`submit_review` 等交付工具必须列入对应步骤。工具实现负责路径与写入校验。

生图能力由 `tools` 中的 `imagegen` 声明决定，`.env` 选择模型与服务。自定义生图通过共享的 `imagegen` 函数交付，原生生图沿用所选 CLI 的订阅入口，两者互斥。

Raster 的 review 使用独立 thread 和自己的工具。Repair 续接 main 的绘制 thread 与工具，单独配置提示词。模型与服务协议见 [模型方案](../references/model-presets.md)。

人物与衣服的 `step09_outline` 使用 `trace_part_alpha` 将提取 PNG 追踪并配准到原画布。用 `preview_svg` 的 `svg`、`blend` 检查独显与默认参考图叠加，按需用 `edge` 核对外缘。`crop` 只控制预览窗口。`submit_part_svg` 要求独显和叠加对应当前草稿，改稿后须重新查看。

读取与预览接受可读本地路径及符号链接，参考图沿用生图工具返回的位置。自定义生图工具 `imagegen` 的 `input_images` 与可选 `output_path` 只接受绝对路径，`output_path` 省略时使用默认生图目录；原生 Codex 生图保留自身保存位置并返回绝对 `savedPath`。两类生图返回或 agent 回复的相对 `savedPath` 直接报错，不按任何目录猜测。

Krita 的操作由 [krita 工具说明](../knowledge/shared/tools/krita/description.md) 提供，软件路径由工具内部使用。FFmpeg 同样通过 `extract_video_frame` 工具调用。私有进程、并发名额与显示环境见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。

总调度完成预检后为本次任务生成一份直接工具调用模型目录，各 section 进程只读复用。独立 section 在进程内按配置共享；连接或认证配置变更时重新准备，动态认证保留逐次加载。配置缓存放在任务目录，运行中不覆盖。

Codex 的每个回合都经 App Server（`codex app-server`）执行；工作目录、工具定义、shell 或生图开关改变时重建连接，按当前配置恢复 thread。Claude／AGV 的工具活动按长度截断后镜像到 `workflow.log`，完整记录在请求目录的 `events.jsonl`。总控并发运行的管线各在独立 worker 进程中，agent 名额由总调度统一按 `--jobs` 分配，跨进程共享。工具执行上下文在统一派发层绑定，各 CLI 共用；只有工具内部明确等待另一个模型的分支才临时释放本地与共享名额，等待结束后重新取得名额再返回工具结果。普通工具及服务退避仍保留名额，取消的父回合不重新排队等待名额。

视频读取由会话统一提供，与单步工具清单、模型名称无关。Codex 仅授权官方 Video Understanding 的 `get_metadata` 和 `video_view`，其余应用和个人插件保持关闭。新建线程时查询当前连接器的工具清单。两项可用时直接用官方连接器，读取本地视频可能上传文件。清单缺项或不可用时，将本地 [video_view](../knowledge/shared/tools/video_view/description.md) 与步骤工具一起注册到 `dynamicTools`。恢复沿用原线程声明的工具，切换工具集时通过重试新建线程。

Gemini 和 Claude Code 在首轮提供本地 `video_view` 与当前步骤工具的完整说明和参数。Claude Code 对工作流的 MCP 服务启用 `alwaysLoad`。Gemini 走 Vertex ADC、OpenAI 兼容接口或原生登录时，`agy` 对本轮每个工具启用 `eager`。自定义 GenAI 网关直接注入函数定义，工具执行仍通过本地服务，`agy` 的 MCP 清单留空。每次启动或恢复会话都按实际连接重写这份配置。

会话恢复由 CLI 适配层处理。Codex 的 `shared/codex/tool-agent.ts` 为工作流子会话关闭 `features.goals`，防止原生 goal 自动续跑抢先启动回合；恢复时若仍有活动回合，先请求 `turn/interrupt` 并等待该回合的 `turn/completed`（最多 30 秒），再提交原始输入和 outputSchema。

若提交仍遇到 `ActiveTurnOutputSchemaMismatch`，重新查询活动回合、中断后立即重试一次；仍不能安全恢复时，由共享的有界会话替换机制保留记录与产物新建 thread，不占用网络退避次数。

工具、消息、用量、错误和完成事件必须携带与当前回合匹配的 ID；缺少 ID 时明确报协议错误并结束连接，旧回合的工具与结果不能执行或结束新任务。

Claude 使用一次性 `--print --resume` 且禁用定时唤醒工具；AGV 使用 `--conversation`，按当前 user_input 边界核对终态，两者均校验恢复后的会话 ID。共享层只负责错误分类、重试预算与会话替换，不实现某个 CLI 的中断协议。

## 多深度与上游修正

`occlusion.json` v3 每个逻辑 part 只有一条：单深度使用 `level`，多深度使用 `levels: [{ level, region }]`，二者互斥。深度数值唯一，从后往前排序，可用小数插入；v2 单深度仍兼容。多深度表示同动整体跨层，不强制回 part 拆树，实际绘画分片由 raster step01 在 Krita 中实现，保持连接和归属。

step01 绘制与返修对轮廓、隐藏补全、画风和结构负责。读取结构使用内置文件工具，修改分组使用 [edit_groups](../knowledge/shared/tools/edit_groups/description.md)，修改深度使用 [edit_occlusion](../knowledge/shared/tools/edit_occlusion/description.md)。工具校验分组、全部终止节点的深度覆盖及 SVG 引用后保存；终止部件 ID 改变时同时提交完整深度表。版本、方向及上游 sourceHash 由程序管理，图层名与部件的映射写在绘画报告中，并同步对应 SVG、当前 KRA 与预览。

工具校验失败直接向当前 agent 返回具体字段路径与原因，保留原文件，修正参数后再次提交。step01 结束时的额外结构诊断记录为日志“结构检查提示”，供前端查看；这项诊断继续保留完成与后续执行，也保留原有视觉 review 轮数。完成标记表示已通过当前交付检查，结构诊断与视觉检查应分别核对。

各环节的流程工具见 [raster 工具表](../raster-layering/README.md#三步交付)：结构编辑工具仅提供给两套 raster step01 绘制／返修，reviewer 只用框选工具，step02、step03 只用 Krita；需要 Krita 的步骤中，绘制、review 与返修 agent 都另有 `krita` 工具。各 CLI 沿用共用函数工具通道和原有会话恢复能力。职责约定与受控工具校验之外没有写入沙箱：Codex 使用 `danger-full-access`，Claude／AGV 使用 `--dangerously-skip-permissions`。

### Harness 登录与会话契约

每种 harness 使用管线 `agents/` 内的独立配置和会话数据；接入新 harness 时必须同时定义原 CLI 登录来源、认证生效时机和原生会话恢复方式，不能只验证首次登录。已有会话在下一次调用前接入原 CLI 更新后的认证，保留原 thread、工作区和产物；运行中的调用不被中断。原 CLI 的认证未变化时，保留会话内 CLI 自行刷新的 token。动态认证命令按 CLI／命令自身的刷新和缓存规则取值，不复制命令结果到任务记录或日志。

当前文件型登录来源为 Codex 的 `CODEX_HOME/auth.json`、Claude Code 的 `CLAUDE_CONFIG_DIR/.credentials.json`，以及 Antigravity 的 Gemini 目录下 `oauth_creds.json`、`google_accounts.json` 和应用数据目录下 `jetski_state.pbtxt`；未指定目录时使用对应 CLI 的本机默认位置。已同步的来源文件被移除时，下一次调用移除其会话内副本。旧会话升级后第一次调用以当前原 CLI 文件为准；此后仅在来源变化时更新副本。Codex 还读取所选 provider 配置；认证变化时重启后台进程并恢复原 thread，动态 `auth.command` 在下一轮重新启动 CLI。Claude 的 `apiKeyHelper` 由 CLI 执行。macOS 下 Antigravity 复用订阅登录时，在私有 `HOME` 中仅软链宿主 `~/Library/Keychains` 供钥匙串鉴权，切换至 Vertex ADC 或自定义网关时移除该软链；继承原生 `AGY_ADC_AUTH=true` 且未显式指定 `GOOGLE_APPLICATION_CREDENTIALS` 时，在隔离 `HOME` 前解析宿主默认 gcloud ADC 文件路径。其他平台或 CLI 的系统钥匙串登录（如 macOS 下按 `CLAUDE_CONFIG_DIR` 哈希命名的 Claude Code 钥匙串项）须由对应适配器明确接入，不能假设上述文件同步涵盖它们。

新 harness 的验证必须覆盖：首次登录、同一会话更换和移除原 CLI 凭据、原 CLI 未变化时会话内 token 刷新、动态认证（如适用），并确认仍使用原会话及保留产物。真实服务验证与模拟验证分别记录，凭据不得进入提示词、日志或仓库。

raster 中断、主动重跑及已进入 raster 的总控续跑保留上游修正。独立重跑 part 会从首次分组与各步骤事实重建树；仅写在根 groups.json 的树结构调整需事先留档核对。

reviewer 逐层检查视觉效果，只提交观察确认的问题。blocked 用于输入或工具等执行障碍，不消耗正式质量审核轮数。

## 参考图后处理

新生成的 simplified、base-subject 和纯衣服参考以 `standard.png` 为统一画布。真实 alpha 直接保留，Nano 的透明请求由共享生图通道双背景差分恢复，不额外安装 Python 抠图环境；处理方式见 [生图配置](../references/model-presets.md#生图执行与透明处理)。

旧式不透明参考只做 Node 颜色键与去溢色，边缘无可靠背景时保留并记录；它不承担语义分割。不同尺寸用 Sharp 等比缩放并居中透明补边，不裁紧角色；已合格且无需缩放时保留原字节。处理前原图与报告追加保存到 `references/archive/`，归档不参与恢复或完成判断，旧任务已有参考仅校验复用，不重新处理。

## 提示词模板与动态位置

工作流自己提供的任务文字以 `knowledge/` 下的 Markdown 为来源，每步由 `agent.json` 声明拼接的文件与工具。代码不在正文后临时拼接制作要求；占位符单次替换，输入正文或 JSON 数据里的花括号不会再次求值。

九轴头发的 `main` 和 raster 的 `review.repair` 可在 `initial` 后声明可选的 `then`。每项形如 `{ "id": "finish", "prompts": ["prompts/收尾.md"] }`，组内文件按顺序拼成一次指令。各轮使用同一制作会话，进度沿用本次开始时的文件列表和轮次顺序。Raster review 每次只读取 `review.initial`，独立启动会话。多轮返修的最后一轮交付正式返修结果。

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
| `{review_round}` | 当前 review 轮次；返修据此读取对应 review 文件。 |
| `{width}`、`{height}` | 画布尺寸。 |

任务产物路径写成相对任务根目录的 `{uri:…}`，渲染为绝对路径。`{reference:…}`、`{shared_reference:…}` 指向 knowledge 自带的参考文件。Raster 返修指向对应轮次的 `review-NN.md`。

### 恢复与生图适配

`knowledge/shared/prompts/runtime/` 中的模板是恢复或外层固定句：

| 模板 | 用途 |
| --- | --- |
| `visual-context-summary.md` | 图片历史压缩辅助模型的底层维护指令；缺失或为空时快速报错。 |
| `agent-turn.md` | 所有 CLI 共用的路径约定与工作区说明，无变量。 |
| `interrupted-task.md` | 会话仍可接上时只发这一句。 |
| `raster-repair-resume.md` | 原 thread 不可用时，代码拼接原绘制任务、这一句固定提示与返修任务。 |

生图 API 的外层模板在 `shared/prompts/`：[生图请求](prompts/image-request.md)与 [Nano 纯色背景](prompts/nano-solid-background.md)（`{drawing_prompt}`、`{background_instructions}`、`{background_hex}`）保留原始绘制要求，并为 Nano 透明后处理补充独立的背景要求；[Nano 仅换背景](prompts/nano-background-replacement.md)（`{background_hex}`、`{width}`、`{height}`）在第二次请求仅附第一张原始 RGB 图，保持前景与画布，用双背景差分恢复透明 PNG。

工具说明来自 `knowledge/` 中的 `description.md`，参数来自代码中的 `schema.json`（见[工具与模型](#工具与模型)）；宿主原生工具的定义由宿主提供。模型、API 凭据和构建环境不写进这些制作提示词。

### 查阅实际请求

各请求目录的 `prompt.md` 保存展开后的正文，`request.json` 保存请求参数与输入消息（图片只以路径出现在正文中，不作为附件）。CLI 的 `prompt.md` 保存经过 CLI 外层模板展开后的实际正文。raster 阶段既有 `prompt.md`、review／repair 提示词记录也继续保留。Nano 的 `image-processing/normalization.json` 同时保存原始提示词和 provider 实际提示词。模板和实际请求可以逐项对照；不改全局或隐藏的系统提示词。

未知 agent 错误使用带随机抖动的指数退避，最多重试 10 次；明确的认证、额度、无效请求和本地操作错误直接失败。结构化终态中明确的 HTTP 4xx（408、409、429 除外）也直接失败；明确的策略拒绝保留原始诊断并停止。会话丢失、容量超限和上下文溢出分别处理。重试保留会话与已有产物。

## 维护检查

修改配置或共享调用层时，运行相关自动检查；接入新模型、CLI 或协议时，按所选路线验证工具调用与会话恢复。命令与覆盖范围见 [验证说明](VALIDATION.md)。

## 工作区与产物

各 CLI 使用同一运行目录约定：`<步骤>/workspace/` 保存中间文件，`<步骤>/` 保存完整交付、报告及报告引用的图片；工作区子目录由 agent 自行选择。CLI 当前目录为 `<步骤>/workspace/`；正文和工具结果给出绝对路径，工具参数及程序读取记录中的相对路径以任务根目录为基准。请求记录携带工作区与输出目录；同一步骤续跑或换 CLI 保留草稿，原生会话数据仍在 `agents/`。

人物和衣服分件各自使用管线目录下的 `agents/sessions/{initial,draw,groups,occlusion}.json`。直属拆分在自己的会话里跨层执行；绘制在 Depth 0 使用 `draw.json`，Depth ≥ 1 按 `(层, 一级根组)` 顺序隔离在 `agents/sessions/draw/<scope>.json` 中，被替换的会话追加到对应的 `.history.jsonl`。参考准备、绘画及后续步骤使用 `agents/steps/<步骤>/session.json` 和同目录的 `session.json.history.jsonl`。

Raster reviewer 每次新建独立会话。配置切换 harness 时，新会话按通用提示词接续已有进度。布局转换后从现有产物和步骤标记接续。

输入准备由 `shared/agents/inputs.ts` 共用：直接传入上下文的正文和图片不额外落盘；已有原图、上游产物与参考路径直接读取；程序需要生成的索引、说明与变换参考图放在 `workspace/references/`。`agents/` 下每个请求目录的 `prompt.md` 是实际请求的审计副本。工作区和部件层级路径也由共享模块解析，前端与迁移复用同一规则。

前端按工作区实际目录分组过程文件，最新 KRA 预览包含工作区保存的工程。报告引用的工作区图片随报告发布到步骤目录，链接一并更新；没有被报告引用的图片继续作为中间产物。旧任务搬迁必须先确认制作已完成并持有任务锁。
## 物理数据

[inspect_rig](../knowledge/shared/tools/inspect_rig/description.md) 查询原始图层和蒙版。[inspect_paramaters](../knowledge/shared/tools/inspect_paramaters/description.md) 与工作台共用可调输入目录，按需返回模型绑定和关键形结构。[view_rig](../knowledge/shared/tools/view_rig/description.md) 统一显示姿势与运动。独立姿势分别求稳，连续片段先映射后求解，将 WebGL 渲染的每帧写入原速视频，保留末键之后的余韵。静态对照仍直接附图。

连续预览返回完整 MP4，复看时从同一文件选段取帧。预览的 `window` 只调整物理摘要的统计区间。物理通道摘要从最终混合输出计算，使用观察区间的全部采样和完整停后尾段。视觉判断由制作者完成。

头身物理分开编辑加算关键形与[原生摆链](../knowledge/shared/tools/edit_physics/description.md)。输入标准化、权重、方向、多段摆锤、取节、弧度倍率和输出影响度直接写入原生表。多个输出依次与参数当前值混合，调整时序、权重或分组顺序不改网格。编辑网格时按投射层的局部位移重采样投影。静态关键形对照可隔离本地通道。连续预览在信号映射或物理求解之前按通道作保形三次 Hermite 插值，同向通过，起止、停留和换向处速度为零。

跨流程调用 `defineSnapshotChain` 时可传入前一段的末步作为第三个参数。只读步骤复制物理表，沿用上游关键形引用。物理编辑步骤声明 `writes: ['physics']` 和 `blendForm`，将解析后的 `stage.blendForm` 传给工具作为 source。工具直接编辑当前快照的原生组，继承的物理同样可以调整。只改输入时沿用原有关键形。

制作时的权重取值 0–1，原生表中的权重取值 0–100。发布文件是 `physics.json`（版本 2，`kind: physics3`）、`parameters.json` 和对应的本地关键形。续作、预览和导出都直接使用这些文件。工作台和工具均用 [deformer/physics.js](deformer/physics.js) 推进模拟。摆链和关键形可以各自调整数量与细节。旧版链条的拟合只在显式迁移脚本中执行。

### 参数定义与关键形

参数目录统一提供标准 ID、分组、用途和建议起点。实际范围、默认值、说明与绑定键位由 parameters.json 保存。物理输出根据当前物理组推导，未归类的自定义参数列入其他。工作台与 inspect_paramaters 使用同一份目录，view_rig 只接收当前有效输入并渲染。

快照声明中的 formGroup 指定本步可写的姿势文件，绑定名称、轴和键位由制作者决定。下游通过原步骤相对路径引用姿势。插键从当前插值生成独立姿势，多轴绑定同步补齐相交位置。工作台单轴标记取实际键值并集，二维标记仅取共同绑定中的交点。导出按受影响目标保留主形和修形的键。
