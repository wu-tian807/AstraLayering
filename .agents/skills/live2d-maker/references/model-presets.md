# 模型方案与配置

用 ChatGPT 账号登录 Codex 后，默认语言模型与原生生图可走订阅，无需创建 `.env`。请确保没有生效的 API Key 或自定义网关，并确认账号具备相应模型权限。九轴生成参考视频需要单独配置视频服务。

选择 Claude 或 Gemini 语言模型后，连接字段留空即可沿用 Claude Code 或 Antigravity 的已有订阅登录。生图配置独立。Gemini 订阅可显式选 `agy-native`，Claude Code 需要为使用生图的步骤选择 API 生图模型并配置相应服务。

完整仓库可在网页 **“管线配置 → 环境与模型”** 中选择模型、预览并保存 `.env`；界面与工作流共用配置解析器。独立 skill 或批量配置可按本页的配置键编辑文件。

语言模型和生图分别配置。`<职责>_agent_model` 选择执行任务的语言模型与思考力度，`<步骤>_image_model` 选择该步骤调用的生图模型。LLM 按职责配置，人物与衣服共用；生图按实际步骤分别配置，完整键见下方[生图模型与配置键](#生图模型与配置键)。

常规配置见下方默认配置与[生图配置键](#生图模型与配置键)；自定义接入时阅读 [CLI 与 provider](#cli-与-provider)和[生图执行](#生图执行与透明处理)，迁移或续跑时阅读[配置覆盖](#配置覆盖与旧键迁移)与[会话记录](#会话与记录)。

## 默认配置

[example.env](../example.env) 是默认配置的唯一来源，维护在 skill 内。管线和工作台每次读取配置时直接使用该文件。安装目录缺少模板或模板缺字段时，启动直接报错。按需使用的服务允许留空，执行前按本次任务检查必填项。已有 `.env` 继续保留用户配置。人物与衣服共用模型职责，返修沿用对应绘制模型。Preparation 包括主体、姿态与画风判断、标准化、简化、素体和纯衣服参考准备。

| 职责 | 模型与力度 | `.env` 配置键 |
| --- | --- | --- |
| 主体判断与参考准备 | `gpt-6.2-sol-low` | `preparation_agent_model` |
| 轮廓与补形（`part_draw`，`step09_outline`） | `gpt-6.3-astra-medium` | `part_draw_agent_model` |
| 首次分组与直属拆分（`part_groups`，`step08_initial`、`step12_children`） | `gpt-6.3-astra-high` | `part_groups_agent_model` |
| 深度规划（`part_depth`，`step14_occlusion`） | `gpt-6.3-astra-medium` | `part_depth_agent_model` |
| raster step01 绘制与返修 | `gpt-6.3-astra-xhigh` | `raster_step01_agent_model` |
| raster step01 review | `gpt-6.3-astra-high` | `raster_step01_review_agent_model` |
| raster step02 | `gpt-6.3-astra-medium` | `raster_step02_agent_model` |
| raster step03（仅人物） | `gpt-6.3-astra-medium` | `raster_step03_agent_model` |
| 穿戴组装 | `gpt-6.3-astra-high` | `assembly_agent_model` |
| 阴影 | `gpt-6.3-astra-medium` | `shadow_agent_model` |

### 九轴、五官与默认动画

四个模块共 27 步。25 步调用语言模型，身体 X、Y、Z 共用一个选择，合计 23 个配置键。同一步的多轮制作沿用该步配置。

头部 `step01_video` 使用[视频模型与服务](#九轴视频模型与服务)，三段参考视频齐全时可复用。`step06_head-roll` 由程序生成头部 Z 轴，不调用模型。

| 职责与步骤 | 模型与力度 | `.env` 配置键 |
| --- | --- | --- |
| 头部参考选帧（`step02_frames`） | `gpt-6.3-astra-medium` | `nine_axis_view_frames_agent_model` |
| 头部脸部九轴（`step03_angles`） | `gpt-6.3-astra-high` | `nine_axis_head_agent_model` |
| 头部头发九轴（`step04_hair`） | `gpt-6.3-astra-high` | `nine_axis_head_hair_agent_model` |
| 头部其他物件九轴（`step05_head-accessories`） | `gpt-6.3-astra-high` | `nine_axis_head_accessories_agent_model` |
| 头部物理（`step07_head-physics`） | `gpt-6.3-astra-high` | `nine_axis_head_physics_agent_model` |
| 头部投影与下颌线（`step08_jaw-line`） | `gpt-6.3-astra-high` | `nine_axis_head_jaw_agent_model` |
| 身体几何 X/Y/Z（`step01_body-x`、`step02_body-y`、`step03_body-z`） | `gpt-6.3-astra-high` | `body_nine_axis_xyz_agent_model` |
| 日常远近（`step04_zpos`） | `gpt-6.3-astra-high` | `body_nine_axis_zpos_agent_model` |
| 角色横移（`step05_xpos`） | `gpt-6.3-astra-high` | `body_nine_axis_xpos_agent_model` |
| 身体物理（`step06_body-physics`） | `gpt-6.3-astra-high` | `body_nine_axis_physics_agent_model` |
| 身体阴影（`step07_body-shading`） | `gpt-6.3-astra-medium` | `body_nine_axis_shading_agent_model` |
| 头身面捕（`step08_body-vtube`） | `gpt-6.3-astra-medium` | `body_nine_axis_vtube_agent_model` |
| 五官画稿补全（`step01_artwork`） | `gpt-6.3-astra-high` | `facial_rig_artwork_agent_model` |
| 五官隐藏非基础图案（`step02_clean-overlays`） | `gpt-6.3-astra-low` | `facial_rig_clean_overlays_agent_model` |
| 五官嘴部绑定（`step03_mouth`） | `gpt-6.3-astra-medium` | `facial_rig_mouth_agent_model` |
| 五官眉毛绑定（`step04_brows`） | `gpt-6.3-astra-medium` | `facial_rig_brows_agent_model` |
| 五官眼部晶体精修（`step05_eye-detail`） | `gpt-6.3-astra-high` | `facial_rig_eye_detail_agent_model` |
| 五官眼部几何绑定（`step06_eyes`） | `gpt-6.3-astra-medium` | `facial_rig_eyes_agent_model` |
| 五官眼部物理制作（`step07_eye-physics`） | `gpt-6.3-astra-high` | `facial_rig_eye_physics_agent_model` |
| 五官面捕映射（`step08_facial-vtube`） | `gpt-6.3-astra-medium` | `facial_rig_vtube_agent_model` |
| 五官基础表情预设（`step09_expressions`） | `gpt-6.3-astra-medium` | `facial_rig_expressions_agent_model` |
| 默认动画与有源物理盘点规划（`step01_plan`） | `gpt-6.3-astra-medium` | `default_motion_plan_agent_model` |
| 有源物理与默认动画制作（`step02_active-idle`） | `gpt-6.3-astra-high` | `default_motion_active_idle_agent_model` |

模板设置 `default_image_model=codex-native`，步骤覆盖键默认留空。支持原生生图的步骤可继承宿主 Codex 内置工具，但必须实际走 ChatGPT 订阅路线。人物和服装的 `step09_outline` 同样可以继承全局配置或为步骤单独配置。逐步骤键与服务配置见下方[生图表](#生图模型与配置键)。图片数 compact 留空时关闭。

启动器不创建 `.env`，工作台首次保存也只写入修改项。升级后，未设置的项自动跟随新版模板。旧版若已复制整份模板，保留自定义项，删除或留空想跟随更新的项。详见[配置覆盖与旧键迁移](#配置覆盖与旧键迁移)。

## 生图模型与配置键

### 语言模型连接与生图组合

工作台在读取、预览和保存时标记配置冲突，可以分次修改。后端以任务启动时的有效配置为准，按计划执行的步骤检查。没有声明生图工具的步骤不检查生图登录或生图密钥。

| 当前步骤实际使用的语言模型连接 | `codex-native` | `agy-native` | 独立生图 API |
| --- | --- | --- | --- |
| Codex + GPT，ChatGPT 账号登录 | 可用 | 拦截 | 可用 |
| Antigravity + Gemini，账号登录 | 拦截 | 可用 | 可用 |
| Claude Code，账号登录或 API | 拦截 | 拦截 | 可用 |
| Codex 或 Antigravity，API Key 或自定义网关 | 拦截 | 拦截 | 可用 |
| Antigravity，Vertex ADC | 拦截 | 拦截 | 可用 |

独立生图 API 需要对应生图服务的凭据。仅填写 `openai_image_*` 或 `google_image_*` 不会改变语言模型的登录方式。混用多个 CLI 时，按步骤覆盖全局生图模型。切换语言模型不会自动换生图服务，也不会在原生生图不可用时改走付费接口。

本地登录信息只能用于识别已知冲突。工作流启动时，Codex 通过 `account/read` 确认 ChatGPT 账号类型，Antigravity 通过 `agy login --status` 确认登录。实际生图会话仍检查隔离环境中的登录。这些检查无法确认套餐档位、模型授权或剩余额度。

### 可选模型与服务连接

生图模型可选择下表预设或手动输入模型 ID；思考力度后缀仅用于 LLM。自定义生图服务的连接参数也保存在同一份 `.env`，与 LLM 的 provider 分别配置。

| 生图模型 | 配套 `.env` 配置与使用条件 |
| --- | --- |
| `codex-native` | Codex + GPT，实际走 ChatGPT 订阅登录；不接受 API Key 或生效的自定义 provider |
| `agy-native` | Antigravity + Gemini，实际走 Antigravity 订阅登录，不接受 API Key、网关或 ADC |
| `gpt-image-2.5-sunburst` | `openai_image_base_url`、`openai_image_api_key`；协议固定为 OpenAI Images |
| `gpt-image-2.6-sunburst` | `openai_image_base_url`、`openai_image_api_key`；协议固定为 OpenAI Images |
| `gpt-image-2.5-flare` | 与 Sunburst 共用上述 OpenAI 生图连接配置 |
| `gpt-image-2.6-flare` | 与 Sunburst 共用上述 OpenAI 生图连接配置 |
| `gemini-nano-banana-3` | Nano Banana 3，Vertex `global`，支持原生透明 PNG |
| `gemini-nano-banana-2.1` | Nano Banana 2.1，使用下述 Google 生图连接 |
| `gemini-3.1-flash-lite-image` | Nano Banana 2 Lite，使用同一连接 |
| `gemini-3.1-flash-image` | Nano Banana 2，使用同一连接 |
| `gemini-3-pro-image` | Nano Banana Pro，使用同一连接 |
| `gemini-2.5-flash-image` | 第一代 Nano Banana，Google 将于 2027 年 3 月 15 日停用，建议切换到 2 Lite |

OpenAI 兼容服务的 base URL 通常包含 `/v1`，程序追加 `/images/generations` 或 `/images/edits`。Gemini 原生服务的 base URL 通常包含 `/v1beta`，程序追加 `/models/<模型>:generateContent`。使用 API 密钥时，按服务填写 `google_image_base_url` 和 `google_image_api_key`，并选择 `google_image_protocol=gemini` 或 `openai`。使用本机 ADC 时，选择 `google_image_protocol=vertex`。参见 [Google 生图模型列表](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/image-generation)和[模型生命周期](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/model-versions#gemini_image_models)。

选具体 API 生图模型时，三种 CLI 使用同一个工作流 `imagegen` 工具。Codex 关闭内置生图，AGY 不注册原生生图交付工具。选原生生图时，工作流不注册自定义 `imagegen`。

### 全局默认与逐步骤覆盖

步骤键有值时使用该值。留空时按[配置覆盖顺序](#配置覆盖与旧键迁移)解析，轮廓可使用已配置的 API 或符合条件的原生生图。全局值为 `codex-native` 时，已声明生图的轮廓步骤也继承它，运行时仍须通过订阅登录检查。

生图能力由各步骤 agent.json 的 tools 中是否声明 imagegen 决定，.env 只选择已授权步骤使用的模型与服务。默认 review、step02、人物 step03 和组装不声明生图，已有这些步骤的旧模型键不能开启工具。自定义 knowledge 增删 imagegen 后，下次启动按实际声明解析对应的生图模型（未填写则继承默认），无需改代码里的能力列表。

| 生图用途 | `.env` 配置键 | 默认选择 |
| --- | --- | --- |
| 全局默认 | `default_image_model` | `codex-native` |
| 主体融合与标准参考（多视图融合、姿态调整与去背景共用） | `part_standardize_image_model` | 继承默认 |
| 简化穿衣角色参考 | `part_simplify_image_model` | 继承默认 |
| 人物素体参考 | `part_base_subject_image_model` | 继承默认 |
| 纯衣服参考 | `clothing_preparation_image_model` | 继承默认 |
| 人物 `step09_outline` 轮廓提取 | `part_outline_image_model` | 留空，继承可用的默认生图模型 |
| 衣服 `step09_outline` 轮廓提取 | `clothing_outline_image_model` | 留空，继承可用的默认生图模型 |
| 人物 raster step01 绘制 | `raster_step01_image_model` | 继承默认 |
| 人物 raster step01 返修 | `raster_step01_repair_image_model` | 继承默认 |
| 衣服 raster step01 绘制 | `clothing_raster_step01_image_model` | 继承默认 |
| 衣服 raster step01 返修 | `clothing_raster_step01_repair_image_model` | 继承默认 |
| 阴影法线／深度贴图 | `shadow_maps_image_model` | 继承默认 |
| 头部九轴 `step03_angles` 单轴轮廓提取 | `nine_axis_head_image_model` | 留空，继承可用的默认生图模型 |
| 头部九轴头发轮廓（`step04_hair`） | `nine_axis_head_hair_image_model` | 继承默认 |
| 头部九轴其他物件轮廓（`step05_head-accessories`） | `nine_axis_head_accessories_image_model` | 继承默认 |
| 五官画稿补全（`step01_artwork`） | `facial_rig_artwork_image_model` | 继承默认 |
| 五官眼部晶体精修（`step05_eye-detail`） | `facial_rig_eye_detail_image_model` | 继承默认 |

这些键只选择已声明生图能力的 agent 使用的模型，实际调用按对应步骤的任务要求执行，reviewer 仍只提交反馈。姿态标准化在开启 `standard` 且判断需要调整时执行；阴影 `mask` 分支在 Krita 制作原生蒙版，`shadow_maps_image_model` 用于 `normal-depth` 分支。法线／深度按数据纹理原样返回 RGB，完成时按原画恢复 alpha。

GPT Image 2.6 的 Sunburst／Flare 沿用现有静态 PNG 生成与编辑参数（`background`、`size`、`quality`、`output_format` 和参考图片）；不改变默认模型。[生成接口](https://developers.openai.com/api/reference/resources/images/methods/generate) · [编辑接口](https://developers.openai.com/api/reference/resources/images/methods/edit)。

### 修改示例

例如，将**人物 raster step01 的绘制与返修**都改用 Flare，填写以下两个步骤键，并按上表准备 OpenAI 生图连接：

```dotenv
raster_step01_image_model=gpt-image-2.5-flare
raster_step01_repair_image_model=gpt-image-2.5-flare
```

人物 review、衣服绘制和其他步骤继续使用各自配置。调整全局默认时，已有显式步骤值继续优先；希望某一步跟随新默认时，将该步骤键留空。修改后用 `pnpm env:check` 核对每个步骤实际采用的 LLM、生图模型与服务协议。

## 自定义

以默认配置或已有配置为基础，选择要覆盖的 LLM 职责、模型和力度，或具体步骤的生图模型。仅修改选定的键；完整键与默认值见 [example.env](../example.env)，CLI、provider 与生图协议见[下方接入说明](#cli-与-provider)。其余职责沿用已有选择。

生图选 `codex-native` 的步骤必须使用 Codex + GPT 并走 ChatGPT 订阅。切换到 Antigravity + Gemini 并走订阅时可改选 `agy-native`；其他组合请选择 API 生图服务。按最终配置检查实际所需的 CLI、登录和 API；入口或凭据缺失时展示具体问题，并请用户选择安装、登录或调整模型的方案。

只在 skill 根目录的 `.env` 中写入需要自定义的项，保持每个键唯一。API URL、协议与密钥使用用户确认的服务，密钥在本地填写，不写进提示词、报告或 Git。检查生效配置时说明实际来源；不修改用户全局 CLI 配置。

调整已有配置时，只替换选定的模型与生图键；用户只要求调整语言模型时保留全部生图键。图片压缩阈值、CLI 路径、API 和显示环境沿用已有值。修改后执行 `pnpm env:check` 核对[实际生效值](../workflow/README.md#生效配置核对)；套餐调整不撤销用户已开启的图片保护。

## CLI 与 provider

| CLI | 内置模型预设 | 入口 |
| --- | --- | --- |
| Codex | `gpt-6.3-astra`、`gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-6.1-sol`、`gpt-6.1-terra`、`gpt-6-astra` | 使用固定版本 SDK 的官方 CLI；`codex_home` 或 `CODEX_HOME` 指定登录 profile 来源（均未配置时使用 `~/.codex`），复用 `auth.json` 与当前选中的 provider（含 `auth.command`）；会话历史和工作流配置保存在本管线 `agents/` 中 |
| Claude Code | `claude-fable-5-2`、`claude-sonnet-5-5`、`claude-opus-5-5`、`claude-haiku-5-5` | `claude_path`，未填则找全局 `claude` |
| Antigravity（agv） | `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-argon`、`gemini-4-hydrogen` | `agv_path`，未填则从 PATH 查找原版 `agy` |

Gemini 4 Neon 和 Hydrogen 支持 `low`、`medium`、`high`、`xhigh`。Carbon 和 Argon 支持 `low`、`medium`、`high`。工作台按模型显示可用力度，预览、保存和启动共用同一校验。模型访问权限由 CLI 登录或 provider 决定。参见 [Google 的 Gemini 思考力度表](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking)。

配置路径相对于 skill 根目录。三种 CLI 复用支持的本机登录；文件型登录改变后下一次调用同步，继续原会话。动态认证由 CLI 和认证命令自身取值，支持范围与升级行为见 [Harness 登录与会话契约](../shared/README.md#harness-登录与会话契约)。启动会报告缺失条件，由 agent 与用户确认安装、登录或改选模型的方案。

例如，将人物和衣服的轮廓与补形改为 Terra：

```dotenv
part_draw_agent_model=gpt-6.1-terra-medium
```

例如，两套 part 的分组可设置为 Argon。

```dotenv
part_groups_agent_model=gemini-4-argon-high
```

## 主模型连接与模型列表

三种 CLI 统一使用 `<codex|claude|agv>_<api_key|base_url|models>`。只有 AGV 提供 `agv_protocol` 协议选择；Codex 固定使用 Responses，Claude 自定义连接固定使用 Anthropic Messages。连接字段留空时复用已有登录和 provider；主模型与生图各自鉴权，不共用 key。具体字段如下，CLI 路径和生图连接沿用同一份 `.env`：

| CLI | API 密钥 | 服务地址 | 可用模型列表 |
| --- | --- | --- | --- |
| Codex | `codex_api_key` | `codex_base_url` | `codex_models` |
| Claude | `claude_api_key` | `claude_base_url` | `claude_models` |
| AGV | `agv_api_key` | `agv_base_url` | `agv_models` |

| CLI | 协议 | 自定义连接 | 模型列表的原生适配 |
| --- | --- | --- | --- |
| Codex | `responses` | key 必填；URL 留空为 `https://api.openai.com/v1` | 启动前校验列表，App Server 传入步骤选定模型，保留宿主模型元数据 |
| Claude Code | `anthropic`（Messages） | key 必填；URL 留空为 `https://api.anthropic.com` | 每次请求的私有 settings 中生成 `modelPicker` |
| AGV | `genai`、`openai` 或 `vertex` | 自定义网关填写 key 和 URL；`vertex` 使用本机 ADC；协议留空默认 `genai` | 网关连接映射到原生 `AGY_LLM_GATEWAY_MODELS` |

`models` 是模型归属规则，按逗号分隔；自定义内容**追加到模板默认规则**，不会替换默认列表。默认 Codex 为 `gpt-*`、Claude 为 `claude-*`、AGV 为 `gemini-*`。先从启动环境和 `.env` 中按顺序取第一个非空的自定义列表，再与默认规则合并。选择模型仍使用职责键，列表不证明账号具有权限。

只有 `*` 是通配符，可匹配零个或多个字符，`-` 按普通字符匹配。例如 `*seedance-*` 同时匹配 `doubao-seedance-2.0` 和 `seedance-2`；`*-seedance-*` 必须包含前一个连字符。允许 `gpt-*-image-*`；拒绝单独 `*`、`-*-*` 等纯符号规则及连续 `**`。Web、保存接口和管线启动共用 skill 的同一份校验。

精确 ID 优先于通配规则；多个通配规则匹配时，固定字符更多的规则优先。同等规则指向不同服务会报错。CLI 只收到实际选择的模型 ID，不将通配规则当作模型运行。

```dotenv
codex_models=my-gpt-*
part_draw_agent_model=my-gpt-v2-high
openai_image_models=my-image-*
default_image_model=my-image-v3
```

生图归属同样支持追加规则：`openai_image_models` 默认 `gpt-*`，`google_image_models` 默认 `gemini-*,nano-banana-*`。自定义生图名称必须能确定归属；API 协议、密钥与透明处理随所选 GPT／Nano 服务执行。视频模型直接输入服务支持的 ID，无需归属列表。

Claude 的已有 Bedrock／Vertex／Foundry 路由在统一连接留空时继承。填写统一连接与已启用的云平台路由冲突时明确报错。

AGV 的 `openai` 路径通过本地网关将工作流工具返回的图片附在该批工具回复之后，发送给所选的 Chat Completions 上游。上游模型需要支持图片输入，图片会计入请求用量。AGV 的图片容量保护仍需 `genai` 网关。

连接字段依次读取启动环境统一键 → 启动环境旧别名 → `.env` 统一键 → `.env` 旧别名 → `example.env`，跳过空值。未配置连接时沿用 CLI 已有的账号登录或 API 认证。

| CLI | 兼容的旧配置 |
| --- | --- |
| Codex | `custom_provider=true`、`provider_base_url`、`provider_api_key`；使用新键时直接配置连接 |
| Claude | `ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL` |
| AGV | `AGY_LLM_GATEWAY_API_KEY`、`AGY_LLM_GATEWAY_URL`、`AGY_LLM_GATEWAY_MODELS`、`AGY_LLM_GATEWAY_WIRE_PROTOCOL` |

连接配置只作用于本次 CLI 请求。显式配置 Claude key 时，本次私有配置优先使用该 key；用户的全局配置保持原样。

`pnpm env:check` 展示每个 CLI 的连接来源、地址、协议、模型列表和凭据是否填写，不输出 key／token 值。与 CLI 登录权限和版本检查一起核对，见[生效配置核对](../workflow/README.md#生效配置核对)。

AGV 的 GenAI 网关 base URL 可以包含 `/v1beta`，转发会保留供应商前缀并避免重复追加 API 路径。请求日志记录实际图片数、请求字节数、上游响应头与首条内容时间，正文与鉴权保留在原接口调用环境。

在工作台的 **Antigravity 连接协议** 中选择 **Vertex ADC**，对应 `agv_protocol=vertex`。管线启动原版 `agy` 时设置官方 ADC 开关，直接使用本机凭据。已保存的网关地址和密钥保留，选回 GenAI 或 OpenAI 兼容协议时重新生效。默认协议为 GenAI，地址和密钥均留空时沿用 `agy` 的已有鉴权，包括账号订阅和已启用的原生 ADC。图片容量保护和响应头接续适用于 GenAI 网关。若已配置 AGV 图片容量保护，切换到 Vertex ADC 时需清空 AGV 阈值并关闭去重。

若自定义 GenAI 上游迟迟不返回响应头，可开启 `agv_slow_response_redirect=true`，并按 [AGV 超时诊断](../patches/README.md#agv-自定义网关的响应超时)核对上游响应和 CLI 日志。

## 生图执行与透明处理

Nano Banana 的 `google_image_protocol` 可选择 Gemini API Key、OpenAI 兼容 API Key 或 Vertex ADC。选择 `vertex` 时，使用 Vertex 的 `generateContent` 路径，本次请求以本机 ADC 鉴权。可沿用 `GOOGLE_CLOUD_PROJECT`、`GOOGLE_CLOUD_LOCATION`（默认 `global`）和 `GOOGLE_APPLICATION_CREDENTIALS`。未明确指定项目时，可使用 ADC 文件中的项目或配额项目。配额设置由本机 Google 客户端处理。

人物、衣服或头部脸部轮廓使用 `gemini-nano-banana-3` 且未设置 Google 生图连接时，可自动读取本机 ADC。若仅给头发或头饰选择此模型并希望使用 ADC，请显式选择 `google_image_protocol=vertex`。此设置会应用到其他 Google 生图步骤。Vertex 请求使用 `global`，单张提取返回 2K 原生 RGBA PNG。 [Google Cloud Nano Banana 3](https://docs.cloud.google.com/gemini/platform/models/guides/gemini-nano-banana-3)

GPT Image API 的生成和编辑请求使用 `moderation: low`。Nano Banana 通过 Gemini 或 Vertex API 请求时，将 Google 四项可调内容过滤设为 `OFF`。通过 OpenAI 兼容协议调用 Nano Banana 时，内容过滤由网关决定。服务端内置保护继续生效。

自定义生图使用共享的 [imagegen 工具](../knowledge/shared/tools/imagegen/description.md)和[参数定义](../shared/tools/imagegen/schema.json)。工作流按步骤选择 OpenAI 或 Google 适配器，返回实际保存路径、尺寸与透明通道信息。使用自定义生图本身不会启动语言模型网关。

人物和衣服 Raster Step01 的部件参考图长边为 1024 像素，画幅跟随部件比例，部件最长边约占 85%。生图自动选画幅，配准时按实际生图尺寸等比贴回原画布。

参考图按顺序传入，生成结果保存在任务请求目录。共享函数工具返回 `hasAlpha`，原生工具路径也检查实际 PNG 的透明通道，并结合看图验收。

调用者统一提出透明 PNG 要求。GPT 图像模型直接保留返回的原生 alpha。Nano 请求透明背景时，共享适配器在生图前分析第一张目标参考的主体颜色，从纯绿、纯蓝、纯红中推荐一个背景色，并通过[纯色背景要求](../shared/prompts/nano-solid-background.md)明确传给生图模型。原绘制任务完整保留，实际生图请求使用不透明背景。第一张 RGB 图返回后，保留原图并以它作为唯一参考，按[仅换背景要求](../shared/prompts/nano-background-replacement.md)生成第二张白底或黑底图。Node／Sharp 采样两张图四周的实际背景色，通过双背景差分恢复前景颜色和透明度，最终交回一张透明 PNG。两次请求串行执行，共用原模型与协议。明确选择 `auto`／`opaque` 的请求沿用原背景要求与输出。返回真实 alpha 时直接保留。

选色仅分析第一张目标参考的主体色盘，排除透明像素的 RGB 与可识别的原背景。优先避开即使面积很小的同色细节，再比较与主体色相的分离程度；有彩色原背景时使用近不透明颜色锚点降低透色干扰。候选评分、原背景、选色理由写入 `background-selection.json`。没有图像参考时使用纯绿并记录原因；三色都有近色冲突时选综合风险最低者，并记录冲突与风险。选色是推荐，无法凭单张 RGB 图唯一恢复材料透明度。

差分使用 `C = alpha × F + (1-alpha) × B` 的已知背景公式，保留与背景同色的前景信息。仅将接近完全不透明的 alpha 收到 1；90% 和 95% 的材料仍保留半透明值。两张图的前景保持一致，第二次请求仅更换背景；生成后核对局部颜色与几何对齐。

Nano 后处理保持第一张生成图的尺寸和比例；工作流仍负责后续等比缩放与配准。原始 RGB `original.png`、换背景图 `counterpart.png`、透明结果 `transparent.png`、alpha 和处理记录保存在本次请求的 `generated/image-processing/<id>/`。第二张分辨率变化或少量画布取整时，Sharp 等比适配到第一张画布，仅用于差分；适配图另存为 `counterpart-aligned.png`，尺寸变换写入 `counterpartAlignment`。第二次请求失败或取消、实际背景不可靠、画布比例明显不同都会明确报错并指出原图路径。两张图与请求记录完整保留，恢复时沿用这套 Node／Sharp 双背景流程。

## 九轴视频模型与服务

Web 分别提供“视频模型”和“视频服务”。模型支持预设和手动输入。

只有 Step01 需要生成或接续下载参考视频时，才要求四个视频字段都有值。启动检查会列出缺项，重试时先检查再清理旧产物。三个方向的非空 MP4 都能复用、仅运行后续步骤或预览时，可不填视频接口。

| `video_provider` | 地址示例 | 首帧图生视频接口 |
| --- | --- | --- |
| `minimax`（默认） | `https://api.minimax.cn` 或 `https://api.minimax.io` | MiniMax 官方 V2 `/v2/video_generation` |
| `volcengine` | `https://ark.cn-beijing.volces.com/api/v3` | 火山原生 `/contents/generations/tasks` |
| `openrouter` | `https://openrouter.ai/api/v1` | OpenRouter `/videos` |
| `openai` | 服务提供的 `/v1` 地址 | OpenAI 视频兼容接口，包含 LiteLLM |

在 `video_base_url` 和 `video_api_key` 填写服务地址和密钥，在 `nine_axis_view_video_model` 填写模型 ID。切换服务时，请同步核对模型名。工作台提供以下预设。

| 模型系列 | 模型 ID |
| --- | --- |
| MiniMax | `MiniMax-H3`（默认） |
| 火山方舟 | `doubao-seedance-2-5-260628`、`doubao-seedance-2-0-260128`、`doubao-seedance-2-0-fast-260128`、`doubao-seedance-2-0-mini-260615` |
| OpenRouter | `minimax/hailuo-3`、`minimax/hailuo-3-max`、`bytedance/seedance-2.0` |
| Seedance 短名称（按服务支持选用） | `seedance-2.5`、`seedance-2`、`seedance-2-fast`、`seedance-2-mini` |

九轴自动按服务和模型设置 H3 的请求分辨率。下面的组合可直接填入工作台或 `.env`：

| `video_provider` | `video_base_url` | `nine_axis_view_video_model` | 请求分辨率 |
| --- | --- | --- | --- |
| `minimax` | `https://api.minimax.cn`（国内）或 `https://api.minimax.io`（国际） | `MiniMax-H3` | `768P` |
| `openrouter` | `https://openrouter.ai/api/v1` | `minimax/hailuo-3` | `2K` |
| `openrouter` | `https://openrouter.ai/api/v1` | `minimax/hailuo-3-max` | `768p` |

API易的 `MiniMax-H3` 通道要求公网 HTTPS 首帧。接入工作台前需要为九轴生成的本地首帧提供公网链接。

```dotenv
video_provider=minimax
video_base_url=https://api.minimax.cn
video_api_key=
nine_axis_view_video_model=MiniMax-H3
```

原 LiteLLM／OpenAI 兼容视频配置须显式设置 `video_provider=openai`，保留其实际模型名。适配器分别处理提交、轮询与下载，九轴统一使用首帧、5 秒参考视频。视频与生图分别鉴权，只有九轴要求视频服务（FFmpeg 由管线自动准备），见[依赖说明](../nine-axis/README.md#依赖与视频配置)。

接口依据：[火山视频生成](https://www.volcengine.com/docs/82379/1520757)、[OpenRouter 视频生成](https://openrouter.ai/docs/guides/overview/multimodal/video-generation)、[MiniMax H3 视频生成](https://platform.minimax.cn/docs/api-reference/video-generation-v2-create)。

## 配置覆盖与旧键迁移

同名变量按**启动环境 → `.env` → `example.env`** 逐项读取，跳过缺失、空字符串和纯空白值。模型、CLI 路径、服务连接、容量保护和图形环境都遵守这一顺序。

LLM 依次使用职责键 `<职责>_agent_model`、已填写的旧 `medium_model`／`high_model` 和 `example.env` 对应职责默认值。生图依次使用步骤生图键 → 全局默认生图键 → 旧生图 API 配置的兼容默认 → `example.env` 的生图默认值。修改全局默认时检查已有步骤覆盖，用 `pnpm env:check` 查看最终结果。

Web 为每个字段显示“本地 .env”“来自启动环境”或“使用默认值”。启动环境指启动工作台进程时继承的变量。密钥仅显示是否配置与来源；未配置 API 时，另外显示已有 CLI 账号认证、CLI API 认证或类型未确认。登录有效性与模型权限在 CLI 启动时确认。

安装模板缺失、字段不全、任务所需配置为空或模型规则非法时，管线在发起模型请求前报错。已有任务会记录到 `workflow.log`。恢复或重试先校验，再改动步骤产物。

配置不再读取旧 `layering_` 前缀：将 `layering_codex_api_key` 等字段改为去掉前缀的当前名称，`layering_agent_<职责>_model` 改为 `<职责>_agent_model`，`layering_<步骤>_image_model` 改为 `<步骤>_image_model`，`layering_default_image_model` 改为 `default_image_model`。旧 `layering_<小步骤>_model` 需按职责迁移到 `<职责>_agent_model`。已有旧值请在更新前迁移。

旧 `high_model` 对应两套 raster 的 step01、review／返修与 step02，`medium_model` 对应其余职责，这一兼容映射保持原有含义。

人物、衣服轮廓与头部九轴单轴轮廓分别使用 `part_outline_image_model`、`clothing_outline_image_model` 和 `nine_axis_head_image_model`。这些步骤可选择与 harness 匹配的 `codex-native` 或 `agy-native`，也可使用 API 生图。所有声明生图工具的步骤优先读取步骤专属模型，再读取全局生图模型。两处都未配置时，启动检查直接报错。未配置 Google 生图 API 时，`gemini-nano-banana-3` 可使用 Vertex ADC。

独立 raster reviewer 使用 `raster_step01_review_agent_model`；返修与绘制共用 `raster_step01_agent_model`。原 `layering_agent_raster_step02_review_model` 配置需迁移为新的 step01 键；各自独立的生图键同样从 `raster_step02_review/repair` 改为 `raster_step01_review/repair`，衣服带 `clothing_` 前缀。模型、力度和生图选择保持可自定义，见 [example.env](../example.env)。

## 会话与记录

独立会话使用 `workspace/<section>/<step>/<编号>/` 工作区。Codex、Claude 和 AGY 的请求配置、日志与原生会话保存在 `agents/<sessionId>/` 下。工作区用于分开各会话的中间文件，CLI 仍具有完全访问权限。

`agents/agent.jsonl` 按分配顺序追加会话映射，`agents/progress/<executionId>.json` 保存本次步骤的分工、请求和审阅状态。分件并行前先分配编号。请求、返修与独立会话分别计数。

Codex 恢复 thread 时按当前步骤重新注册工具。继续沿用可用会话，恢复保留产物并换新会话，重试撤回受影响的交付再重做。三种操作都保留原始会话索引和提交历史。

同一 CLI 内改变模型或力度继续恢复原会话。切换原生与自定义生图时，重新连接并恢复原 thread，已有产物保留。切换 CLI、以 `--resume`（网页“恢复”）主动更换会话或会话不可用时新建会话，旧请求记录与产物保留，ID 替换写入历史；不要手动删除会话 ID。新会话读取已有输入、产物及反馈继续。正常返回后若缺少交付或格式不正确，程序向当前会话反馈，最多追加两次修正；仍未通过时保留产物、会话和最后消息，等待继续、恢复或重试。

`codex_repair_sse=true` 只用于自定义 Responses 服务拆开发送失败与错误详情的情况，默认关闭。图片张数和请求大小预算独立配置，旧 `image_compact_threshold` 只用于 Codex。三家按需共用[本地网关](../patches/README.md#图片容量保护)，保留各自原生的上下文管理。

### Antigravity 订阅生图

将对应步骤的 agent 配为 Antigravity，例如 `part_draw_agent_model=gemini-4-argon-high` 或 `nine_axis_head_agent_model=gemini-4-argon-high`，再显式设置 `part_outline_image_model=agy-native`、`clothing_outline_image_model=agy-native` 或 `nine_axis_head_image_model=agy-native`。也可用 `default_image_model=agy-native`，应先确认继承此设置的步骤都使用 Antigravity。此模式只接受 Antigravity 上的 Gemini 模型，复用原版 `agy` 的既有订阅登录与内置 image-generator，不使用 ADC、自定义网关或按量 API 作为回退。在实际隔离的 CLI 环境用 agy login --status 确认账号登录；这不查询会员档位、剩余额度或生图权限。

`codex-native` 只允许 Codex 上的 GPT 模型，有效 provider 必须走 ChatGPT 账号登录。平台 API Key、自定义地址或网关覆盖会被拒绝；App Server 确认账号登录后才启动会话。

原生图按参考比例生成，不硬卡 K 档。轮廓步骤只接本轮实际产出且含真实透明像素的 PNG，再核对形体与配准；生成图不合格时沿用现有返修／重绘流程。
