# CLI 与共享网关

默认订阅配置直接使用官方 CLI。Codex 从固定版本 SDK 取得当前平台的程序。工作流只在需要处理请求时启动[本地网关](shared/gateway.ts)。同一工作进程内，三种 CLI 共用一个回环监听端口。每个会话单独注册随机路径、上游及处理逻辑。会话结束即释放路径，最后一个会话结束即关闭监听。并行管线的独立 worker 各自按需管理监听器。

| 连接 | 何时经过网关 | 处理范围 |
| --- | --- | --- |
| Codex 自定义 HTTP Responses | 设置图片预算或启用 `codex_repair_sse` | 仅该子会话改用本地 HTTP 入口。能读取当前选择的自定义 provider，保留原鉴权。 |
| Claude Code Messages | 设置图片预算或开启去重 | 按会话改写 Messages 请求中的历史图片。 |
| Antigravity 自定义 GenAI | 选择需要工具适配的 GenAI 路由 | 对接工具调用，可选图片预算、去重或慢响应接续。 |
| Antigravity OpenAI 兼容 | 配置 OpenAI 兼容网关 | 只在 Chat Completions 请求中补回工作流工具返回的图片。 |

选择自定义生图模型时注册共享 `imagegen` 工具，关闭 Codex 内置生图。选择 `codex-native` 或 `agy-native` 时使用对应订阅能力。生图 API 和主模型走各自配置，自定义生图本身无需代理。

OpenAI 兼容路径将工作流工具返回的内联图片保存在会话私有的 `cli-data/tool-images/` 中，续跑复用。网关核对工具调用 ID、工具名和图片摘要后，在整批工具回复之后附上一条只含图片的 `user` 消息。消息中的文件路径、`read_file` 和其他 MCP 服务的输出保持原样。

## 分段错误兼容

默认 `codex_repair_sse=false`。仅当自定义接口先返回空的 `response.failed`，随后用独立 `error` 发送详情时，在工作台「模型连接 → 自定义 API 高级选项」开启此项。网关只暂存这条空失败，最多等待 1.5 秒。紧随的有效错误补入原有响应，否则保留原失败。完整失败、成功流及 HTTP 错误直接传递。网关不因此重发请求。若上游已吞掉错误，见[可选的 LiteLLM 回调](#responses-错误透传)。

## 图片容量保护

各 CLI 分别使用 `<codex|claude|agv>_image_compact_threshold` 和 `<codex|claude|agv>_request_compact_mib`，留空关闭。旧 `image_compact_threshold` 只用于 Codex，专用键优先。Codex 订阅直连时，分段错误开关不生效，两个预算请留空。显式配置与接口不兼容时，启动检查会提示调整。

AGV 的保护需要已配置的 GenAI 网关，Claude 支持 Messages 路由（包括已有自定义 base URL），保留原鉴权及原生自动压缩。未支持的 AGV 协议或 Claude Bedrock／Vertex／Foundry 路由启用保护时明确报错，不静默忽略 `.env`。

- 原生上下文管理继续由 CLI 负责。[视觉摘要](shared/visual-context.ts)按实际内联图片数或 JSON 字节数触发，分批请求同一模型，会消耗上游额度。尽量保留最近四张，至少保留最新一张。必要输入仍超限时报告失败。
- 只在发往上游的请求副本里替换已成功摘要的旧图。保留文字、工具调用及结果配对。Codex 要求完整的 Responses input 历史，拒绝仅靠远端会话 ID 或外部图片引用进行估算。
- 每批拿到完整终态及非空摘要后，在会话的 `cli-data/visual-context/` 写入摘要、图片标识和检查点。续跑复用成功批次。Codex 原图沿用本地 thread 记录，避免重复存储。
- Claude 和 AGY 可以独立开启 `claude_image_deduplicate=true` 或 `agv_image_deduplicate=true`。仅在图片字节和已知位置、裁剪、倍率与模式一致时合并旧副本，保留最新原图。

## 错误与恢复

断流和临时服务错误由调用层按原有重试策略处理。会话丢失、协议无法恢复、上下文超限或单次输入超限时，调度器按现有进展和次数限制决定是否从已有产物接续。明确的内容策略拒绝保留原会话和错误详情，停止当前调用。恢复过程中不自动修改被拒绝的历史图片，也不为拒绝切换模型、账号或会话。

## AGV 自定义网关的响应超时

工作流通过 `agv_path` 或 PATH 启动用户安装的原版 `agy`。旧配置如果仍指向任务目录中的 AGV 补丁副本，将路径改为原版 `agy`，或留空使用 PATH。已有会话与产物可以继续使用。

原版 AGV 的 HTTP 响应头期限由 CLI 控制。已验证的构建中，上游 60 秒内未返回响应头会触发超时。项目的 GenAI 网关收到上游响应头即转发，随后逐段转发 SSE。真实 HTTP 状态与 CLI 超时原因进入原有诊断和重试逻辑。调试时对照 `workflow.log` 中同一请求的准备完成、响应头和首段正文时间。

在自定义 GenAI 网关中，可以开启 `agv_slow_response_redirect=true`。当流式 POST 等了 45 秒还没有响应头，项目的本地网关用同源 HTTP 307 交给 CLI 继续等待。重定向只接续同一次请求，真实的成功状态、HTTP 错误和 SSE 由网关转发。最多接续 7 次，超出后返回 504。需要原版 CLI 支持跟随 307 并重发 POST。此项默认关闭，生成和续接均使用已安装的原版 CLI。

已验证构建的 `sir_flash_lite` 是 CLI 内置的安全预检查：在工具执行前查看近期推理和待执行操作，判断是否需要进一步安全审查。它不承担分层绘制或图像 review；嵌入配置为 `LOG` 模式、8 秒期限。实测中其 MINIMAL 请求报错后，主回合仍可完成，但检查本身失败，并产生额外请求和等待。这与主请求 60 秒响应头期限分别诊断，不关闭监视、不延长其专用期限，也不因这类内部日志重开已经成功交付的会话。

## Responses 错误透传

这是外部 LiteLLM Proxy 的可选兼容回调，不是工作流运行依赖；不安装或替用户启动 LiteLLM。已在 LiteLLM 1.106 实测。接口缺少所需钩子时，启动明确报错。

工作流共享调用层已经为 Codex、Claude Code 和 AGV 保留实际收到的错误详情，在 `workflow.log`、请求失败记录和最终诊断中展示，不依赖 LiteLLM。本回调补的是代理在更早一层吞掉错误事件的问题；若代理或 CLI 只返回通用消息，共享层无法还原它没有收到的字段。

有些 API 先返回 `response.failed` 且 `response.error=null`，随后才返回带具体原因的 `error`。代理若立即在前一事件抛异常，就会把真实原因改成 `server_error / Response API in-stream error`。本回调只暂存这一条空失败事件，用紧随的错误补齐，再沿用代理原有异常处理。普通成功、完整失败、重试及 fallback 配置不变；EOF 或后续成功不会把失败变成成功，也不引入等待超时。

代理异常映射后，仍保留上游 `code`、`type`、`message`、`param` 和其他错误字段。日志只记录错误详情，保留代理原有脱敏，不记录整份上下文或图片。

把 `responses_compat.py` 和 `responses_error_events.py` 放到代理自己的可导入目录，在原有 YAML 的 `litellm_settings.callbacks` **追加**：

```yaml
litellm_settings:
  callbacks:
    - responses_compat.proxy_handler
```

保留已有 callbacks，确保该目录在代理 `PYTHONPATH` 中，再正常重启代理。已有请求应先完成，或用服务器原生的优雅退出让它们自然结束；不要为了应用回调中断其他 agent。

从 skill 根目录运行纯 Python 检查（不需要安装 LiteLLM）：

```sh
python3 -m unittest discover -s patches/litellm/tests
```

排查时区分原始 API、本机二次代理、Codex 和调度器。透传恢复后以实际错误为准，不把 `response stream error` 本身当作网络故障的证据。不要重复发送已经明确拒绝的原请求来测试；可将保存的 SSE 交给本地模拟上游验证。
