# 共享网关与官方 CLI 验证

在 skill 目录安装固定依赖后运行以下检查。测试使用本地模拟上游，真实 CLI 仅连接回环地址。

```sh
pnpm check
pnpm test:agents
node patches/codex/native-image-smoke.ts
```

- `shared/tests/gateway.test.ts` 检查三种协议共用监听器、路由隔离、关闭与取消、分段错误、超时及摘要检查点。
- `shared/tests/codex-runtime.test.ts` 验证旧缓存清理范围、锁和继承的 provider 配置。
- `native-image-smoke.ts` 启动官方 Codex App Server，验证禁用生图、返修、动态生图与编辑、真实错误读取、52 张工具图片的预算和恢复。可传 `--case disabled|repair|openai|gemini|sse|budget` 单独运行。
- 安装了对应 CLI 时，可运行 `node patches/shared/cli-visual-smoke.ts --harness claude` 或 `--harness agv`。详见[网关说明](README.md)。
- 模拟接口只能验证请求、文件与会话行为。订阅权限、线上服务限制及实际出图质量需另行核对。
