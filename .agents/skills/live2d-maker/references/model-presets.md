# 模型配置

[两套订阅预设](#两套订阅预设) · [关键步骤生图](#关键步骤生图) · [工作流步骤](#工作流步骤) · [模型与服务支持](#模型与服务支持) · [配置覆盖与旧键迁移](#配置覆盖与旧键迁移)

<a id="默认配置"></a>

## 两套订阅预设

| 发起制作的宿主 | 语言模型分工 | 原生生图 | 新安装如何启用 |
| --- | --- | --- | --- |
| Codex | GPT-6.2 Sol 准备参考，GPT-6.3 Astra 负责其余制作 | `codex-native` | 登录支持生图的 ChatGPT 账号，直接使用 [example.env](../example.env) 的内置默认值 |
| Antigravity（agy） | Gemini 4 Hydrogen 负责参考准备、分件轮廓等高频操作，Neon 负责分组、绘制审核、头部九轴和复杂绑定 | `agy-native` | 用原版 `agy` 登录有相应模型和生图权限的订阅账号，将 [gemini.example.env](gemini.example.env) 复制为技能根目录的 `.env` |

宿主决定首次引导时推荐的方案。管线始终读取[生效配置](#配置覆盖与旧键迁移)，不会按启动进程自动切换。用 `agy login --status` 核对登录，`agy models` 查看可用模型。Gemini 原生生图在本项目中填 `agy-native`，由 agy 选择实际图像模型。语言模型走 API Key、网关或 ADC 时不能使用这条订阅通道。

**已有 `.env` 时不要整份覆盖。** 在工作台「管线配置 → 环境与模型」或技能目录的 `.env` 合并选定的 `*_agent_model` 和 `default_image_model`，保留密钥、视频服务、路径等其他设置。逐步生图覆盖优先于全局值，切换整套方案时一并核对，只清除确定不再需要的覆盖。切回 Codex 时移除 Gemini 预设写入的模型选择即可继承内置值。配置由同一安装下的任务共用。

更改后在技能目录运行 `pnpm env:check`，[核对生效配置](../workflow/README.md#生效配置核对)中的 `models`、`imageModels` 和启动环境覆盖项。两套预设都不提供视频凭据。

## 关键步骤生图

全 Codex 方案可以只在分件补形和头部形变参考图上试用 Nano Banana。按本次范围选择下表中的行，保留全局 `default_image_model=codex-native`。Raster 绘制与返修、其他绑定仍沿用原方案。

| 用途 | 生图键 | 选择 agy 原生生图时同步设置的语言模型 |
| --- | --- | --- |
| 人物和衣服 Step09 轮廓提取与遮挡补形 | `part_outline_image_model`、`clothing_outline_image_model` | `part_draw_agent_model=gemini-4-hydrogen-medium` |
| 头部 Step02 脸部转角 | `nine_axis_head_image_model` | `nine_axis_head_agent_model=gemini-4-neon-high` |
| 头部 Step03 头发 | `nine_axis_head_hair_image_model` | `nine_axis_head_hair_agent_model=gemini-4-neon-high` |
| 头部 Step04 其他物件 | `nine_axis_head_accessories_image_model` | `nine_axis_head_accessories_agent_model=gemini-4-neon-high` |

- **用 agy 订阅**。将所选行的生图键填为 `agy-native`，同步设置右列的 Gemini 职责并核对[原生登录](#语言模型连接与生图组合)。人物与衣服共用绘制职责，两个轮廓生图键要一起切换，避免另一条线仍继承 `codex-native`。
- **保留 Codex 语言模型**。只改所选生图键，填服务支持的 `gemini-nano-banana-3` 或 `gemini-nano-banana-2.1`，配置[独立 Google 生图连接](#语言模型连接与生图组合)。走 Vertex 时显式设置 `google_image_protocol=vertex` 并核对 ADC。该路线无需安装 agy。

若用户希望覆盖整个分件阶段的生图，再加入下表中人物 03–06 和衣服 01 的[参考准备](#参考准备拆层与组装)。它们共用 `preparation_agent_model`，走 agy 订阅时将其设为 `gemini-4-hydrogen-low`，四个准备生图键一起设为 `agy-native`。

## 工作流步骤

### 按步骤修改模型

**语言模型**按职责选择，填写模型 ID 加思考力度，如 `gpt-6.3-astra-high`。人物与衣服共用同一职责的设置。同一步的多轮制作沿用该步配置。

**生图模型**只填模型 ID。步骤键留空时继承 `default_image_model`，默认是 `codex-native`。表中「—」表示默认工作流未给该步骤配置对应工具。自定义流程以 `agent.json` 实际声明的 `imagegen` 为准。

#### 参考准备、拆层与组装

| 步骤 | 语言模型键 | 生图覆盖键 |
| --- | --- | --- |
| 人物 03 主体判断与多视图融合、04 姿态调整或去背景 | `preparation_agent_model` | `part_standardize_image_model` |
| 人物 05 简化参考 | `preparation_agent_model` | `part_simplify_image_model` |
| 人物 06 素体参考 | `preparation_agent_model` | `part_base_subject_image_model` |
| 衣服 01 纯衣服参考 | `preparation_agent_model` | `clothing_preparation_image_model` |
| 分件 08 首次分组、12 子分组 | `part_groups_agent_model` | — |
| 分件 09 轮廓与补形 | `part_draw_agent_model` | 人物 `part_outline_image_model`、衣服 `clothing_outline_image_model` |
| 分件 14 遮挡与深度规划 | `part_depth_agent_model` | — |
| Raster 01 绘制 | `raster_step01_agent_model` | 人物 `raster_step01_image_model`、衣服 `clothing_raster_step01_image_model` |
| Raster 01 审核 | `raster_step01_review_agent_model` | — |
| Raster 01 返修 | `raster_step01_agent_model` | 人物 `raster_step01_repair_image_model`、衣服 `clothing_raster_step01_repair_image_model` |
| Raster 02 整体修画 | `raster_step02_agent_model` | — |
| Raster 03 仅人物 | `raster_step03_agent_model` | — |
| 穿戴组装（拆衣路线） | `assembly_agent_model` | — |
| 阴影 01 投影蒙版 | `shadow_agent_model` | — |
| 阴影 01 法线与深度（启用 `--normal-depth` 时） | `shadow_agent_model` | `shadow_maps_image_model` |

分件 13 的 SVG 合并由程序完成。关闭衣服拆分时，组装直接复制人物成果。两者均无需选模型。

#### 九轴、五官与默认动画

头部 01 按需使用[视频服务](#九轴视频模型与服务)，05 歪头由程序生成。其余步骤按下表选择。

| 步骤 | 语言模型键 | 生图覆盖键 |
| --- | --- | --- |
| 头部 02 脸部九轴与选帧 | `nine_axis_head_agent_model` | `nine_axis_head_image_model` |
| 头部 03 头发 | `nine_axis_head_hair_agent_model` | `nine_axis_head_hair_image_model` |
| 头部 04 其他物件 | `nine_axis_head_accessories_agent_model` | `nine_axis_head_accessories_image_model` |
| 头部 06 物理 | `nine_axis_head_physics_agent_model` | — |
| 头部 07 投影与下颌线 | `nine_axis_head_jaw_agent_model` | — |
| 身体 01–03 转身、俯仰与侧倾 | `body_nine_axis_xyz_agent_model` | — |
| 身体 04 远近 | `body_nine_axis_zpos_agent_model` | — |
| 身体 05 横移 | `body_nine_axis_xpos_agent_model` | — |
| 身体 06 物理 | `body_nine_axis_physics_agent_model` | — |
| 身体 07 阴影 | `body_nine_axis_shading_agent_model` | — |
| 身体 08 头身面捕 | `body_nine_axis_vtube_agent_model` | — |
| 五官 01 画稿补全 | `facial_rig_artwork_agent_model` | `facial_rig_artwork_image_model` |
| 五官 02 隐藏非基础图案 | `facial_rig_clean_overlays_agent_model` | — |
| 五官 03 嘴部 | `facial_rig_mouth_agent_model` | — |
| 五官 04 眉毛 | `facial_rig_brows_agent_model` | — |
| 五官 05 眼部晶体精修 | `facial_rig_eye_detail_agent_model` | `facial_rig_eye_detail_image_model` |
| 五官 06 眼部几何 | `facial_rig_eyes_agent_model` | — |
| 五官 07 眼部物理 | `facial_rig_eye_physics_agent_model` | — |
| 五官 08 面捕 | `facial_rig_vtube_agent_model` | — |
| 五官 09 基础表情 | `facial_rig_expressions_agent_model` | — |
| 默认动画 01 盘点与规划 | `default_motion_plan_agent_model` | — |
| 默认动画 02 有源物理与待机 | `default_motion_active_idle_agent_model` | — |

## 模型与服务支持

语言、生图、视频分别鉴权。切换服务时保留其他连接的配置。密钥只保存在本地，勿写入 Git、提示词或报告。

### 语言模型与 CLI

复用本机登录时，连接字段留空。自定义服务用下表的 CLI 配置名加 `_api_key`、`_base_url` 和 `_models`。路径相对于技能目录。登录来源和会话恢复见 [CLI 登录与会话](../shared/README.md#harness-登录与会话契约)。

| CLI 与默认模型匹配规则 | 入口 | 自定义连接 |
| --- | --- | --- |
| Codex · `gpt-*` | SDK 自带 CLI，`codex_home` 指定登录目录 | `codex`，Responses，填密钥可用默认地址 |
| Claude Code · `claude-*` | `claude_path` 或 PATH 中的 `claude` | `claude`，Messages，填密钥可用默认地址 |
| Antigravity · `gemini-*` | `agv_path` 或 PATH 中的 `agy` | `agv`，`agv_protocol` 选 `genai` 或 `openai` 时网关需地址和密钥，选 `vertex` 时使用本机 ADC |

思考力度可选 `low`、`medium`、`high`、`xhigh`，Gemini 4 Carbon 和 Argon 最高为 `high`。自定义模型用对应的 `*_models` 追加匹配规则，逗号分隔，支持 `*`。精确 ID 优先，其次选固定字符更多的规则。多个服务同等匹配时报错。步骤键填具体模型，账号权限仍由服务商决定。

**沿用 CLI 原生认证**时，工作台中对应的密钥和自定义地址留空。凭据来自启动工作台或管线的进程环境。图片容量保护与网关限制见[连接设置](../patches/README.md#图片容量保护)。

- Codex 会话继承当前配置目录里选中的服务。若 `config.toml` 的 `[model_providers.<服务名>]` 配有 `env_key = "OPENAI_API_KEY"`，Codex 从同名环境变量取密钥。也可指定其他变量名。仅设置环境变量不会替你选择服务。见 [Codex 原生认证](https://developers.openai.com/codex/auth/)。
- Claude Code 可读取 `ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL`。Antigravity 网关可读取 `AGY_LLM_GATEWAY_API_KEY`、`AGY_LLM_GATEWAY_URL`、`AGY_LLM_GATEWAY_MODELS`、`AGY_LLM_GATEWAY_WIRE_PROTOCOL`。

### 语言模型连接与生图组合

**原生生图取决于执行该步骤的 agent。** 只有声明了 `imagegen` 的角色才检查生图配置。无论生图键是单独填写还是从全局继承，都要满足下表条件。更改生图键不会切换该角色的语言模型或登录方式。

| 生图键的值 | 当前 agent 必须使用 | 启动时如何确认 | 会阻止启用的语言模型配置 |
| --- | --- | --- | --- |
| `codex-native` | Codex + GPT（`gpt-*`） | 当前 Codex 会话的 `account/read` 返回 `chatgpt` | API Key、自定义服务或地址覆盖 |
| `agy-native` | Antigravity + Gemini（`gemini-*`） | 当前环境的 `agy login --status` 确认订阅账号已登录 | API Key、自定义网关、Vertex ADC |

例如，Raster 01 绘制和返修共用语言模型，生图键各自独立。若将绘制职责改为 Gemini 订阅，绘制和返修都要选用或继承 `agy-native`，也可各自选独立生图 API。审核不生图，换审核模型不影响这两个键。

**独立生图 API** 适用于三种 CLI。Claude Code 或通过密钥、网关、ADC 使用语言模型的 agent 需要生图时，选择下列接口。单独填写生图密钥不影响语言模型的订阅登录。

| 接口 | 生图连接 | 自定义模型匹配规则 |
| --- | --- | --- |
| GPT Image | `openai_image_base_url` 和 `openai_image_api_key`，使用 Images API | `openai_image_models`，默认 `gpt-*` |
| Google | `google_image_protocol` 选 `gemini` 或 `openai` 时填写 `google_image_base_url` 和 `google_image_api_key`，选 `vertex` 时使用本机 ADC | `google_image_models`，默认 `gemini-*,nano-banana-*` |

### 生图执行与透明处理

未配置 Google 生图连接时，人物、衣服或头部脸部轮廓选用 `gemini-nano-banana-3` 可自动使用本机 Vertex ADC。仅头发或头饰需要该通道时，显式设置 `google_image_protocol=vertex`，该设置影响所有 Google 生图步骤。

[生图工具](../knowledge/shared/tools/imagegen/description.md) 保留已有透明通道。Nano 透明请求若得到不透明图，会再请求一次换背景，用两张图的差分恢复透明度。法线与深度走不透明数据贴图流程。

### 九轴视频模型与服务

需要生成、重做或接续下载 Step01 视频时，在启动制作前检查 `pnpm env:check` 的 `videoApi`。默认已有 `video_provider` 和 `nine_axis_view_video_model`，通常还需补 `video_base_url`、`video_api_key`。按 `missing` 补齐后复查服务和模型是否匹配。`configured: true` 只表示配置齐全，未验证远端权限。左转、抬头、低头的 `videos/left.mp4`、`up.mp4`、`down.mp4` 均非空且可复用时，或仅执行后续步骤时，无需视频服务。

支持 MiniMax H3、Seedance 2.x 等首帧图生视频模型。同系列的版本和别名只要兼容所选接口及请求规格即可使用。将服务商要求的完整 ID 填入 `nine_axis_view_video_model`，工作台原样发送，预设之外也可填写。

| `video_provider` | `video_base_url` | 请求分辨率 |
| --- | --- | --- |
| `minimax`（默认） | `https://api.minimax.cn` 或 `https://api.minimax.io` | `768P`，默认模型 `MiniMax-H3` |
| `volcengine` | `https://ark.cn-beijing.volces.com/api/v3` | `720p` |
| `openrouter` | `https://openrouter.ai/api/v1` | 默认 `720p`，`minimax/hailuo-3` 为 `2K`，`minimax/hailuo-3-max` 为 `768p` |
| `openai` | 兼容服务提供的地址，通常以 `/v1` 结尾 | 由服务决定 |

密钥填 `video_api_key`。服务须接受 Base64 PNG 首帧和 5 秒视频。MiniMax 与火山方舟显式发送 `ratio: "adaptive"`。这两种接口和 OpenRouter 首次提交均带 `generate_audio: false`。仅在 HTTP 400 或 422 明确拒绝其中某个字段时，移除该字段重发一次。断连后的处理见[视频重试与续跑](../nine-axis/README.md#依赖与视频配置)。

## 配置覆盖与旧键迁移

同名配置依次读取**启动环境 → `.env` → [example.env](../example.env)**，跳过空值。工作台并列显示模板默认模型和当前生效模型。预览时，“保存后”显示草稿效果。

管线继承工作台启动时的环境变量。直接指定的字段只读，步骤继承全局生图模型时仍可单独设置。要改用 `.env`，请移除对应的启动变量（包括生效的 CLI 别名），再从更新后的环境重启工作台。

新启动、续跑和后续阶段初始化时会重新读取 `.env`。已启动的阶段沿用原配置。

**下列项目旧键已停止读取。** 升级时对照迁移，再检查实际连接。工作台不会自动改写旧配置文件。

| 旧键 | 迁移方法 |
| --- | --- |
| `high_model` | 将原值按需填到 `raster_step01_agent_model`（绘制和返修）、`raster_step01_review_agent_model`（审核）和 `raster_step02_agent_model`（精修）。 |
| `medium_model` | 其余语言模型按上方工作流表中的职责键分别填写。接受默认值的职责可留空。 |
| `custom_provider`、`provider_api_key`、`provider_base_url` | 需要自定义 Codex 连接时，将密钥和地址分别改填 `codex_api_key`、`codex_base_url`。删除旧开关。 |
| `image_api_key`、`image_base_url`、`image_model` | 分别改填 `openai_image_api_key`、`openai_image_base_url`、`default_image_model`。若以前只填了连接，需显式选择生图模型才能继续走 API。 |
| `layering_` 前缀 | 对照模板改用现行键，如 `layering_agent_<职责>_model` 改为 `<职责>_agent_model`。 |
