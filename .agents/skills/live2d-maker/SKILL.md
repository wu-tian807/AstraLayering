---
name: live2d-maker
description: 任何 Live2D 工作流操作前必读，涵盖工作台使用及从配置到交付的完整流程。产物包括分层 KRA、透明 PNG、穿戴组装与阴影。
---

# Live2D Maker

**用户任务的启动、续跑和停止统一走工作台总调度。使用 CLI 时在本技能目录运行 `pnpm start`，后续操作沿用同一任务目录。**

## 执行流程

1. 新任务确认参考图、任务名、运行目录、制作范围和姿态选项。优先采用用户指定的分辨率，否则按[原图长边选择](workflow/README.md#分辨率与画布)。已有任务先查状态，沿用已保存的选择。
2. 按[安装与前置](references/setup.md)检查所需环境。涉及九轴时查阅[头部九轴](nine-axis/README.md)。
3. 后台启动并给出任务页链接，优先复用已有工作台。按[总流程](workflow/README.md)跟进执行和故障恢复。重试会清除所选步骤的产物与会话。
4. 核对合成预览和实际交付文件，给出文件与任务页入口。需要导出时查阅[导出成果](workflow/README.md#导出成果)。

## 单独运行一个 section

独立运行用于开发调试。先停止同一任务的总调度，再按[独立运行说明](workflow/README.md#单独运行一个-section)操作。

## 按需查阅

- 配置模型或服务时查阅[模型配置](references/model-presets.md)。
- 开发工具或处理产物时查阅[工具和产物约定](shared/README.md)。
