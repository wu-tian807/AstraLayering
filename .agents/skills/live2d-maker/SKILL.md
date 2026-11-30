---
name: live2d-maker
description: 任何 Live2D 工作流操作前必读，涵盖工作台使用及从配置到交付的完整流程。产物包括分层 KRA、透明 PNG、穿戴组装与阴影。
---

# Live2D Maker

**用户任务的启动、续跑和停止统一走工作台总调度。使用 CLI 时在本技能目录运行 `pnpm start`，后续操作沿用同一任务目录。**

## 执行流程

1. 新任务确认参考图、任务名、运行目录、制作范围和姿态选项。优先采用用户指定的分辨率，否则按[原图长边选择](workflow/README.md#分辨率与画布)。已有任务先查状态，沿用已保存的选择。
2. 按[安装与前置](references/setup.md)检查所需环境。首次配置或更换服务时，运行 `pnpm env:check`。涉及九轴时查阅[头部九轴](nine-axis/README.md)。
3. 后台启动并给出任务页链接，优先复用已有工作台。按[总流程](workflow/README.md)跟进执行和故障恢复。重试会清除所选步骤的产物与会话。
4. 核对合成预览和实际交付文件，给出文件与任务页入口。需要导出时查阅[导出成果](workflow/README.md#导出成果)。

## 常用启动参数

在本技能目录执行，替换示例中的任务名、路径和档位。

```sh
pnpm start --name my-character --image "/绝对路径/角色.png" --krita "/绝对路径/krita" --size 2K --background
pnpm start --name my-character --status --json
pnpm start --name my-character --continue --background
pnpm start --name my-character --stop
```

| 参数 | 用途 |
| --- | --- |
| `--name`、`--image`、`--krita` | 任务名、原图、Krita 可执行文件。续跑沿用已保存的原图和 Krita 路径。 |
| `--dir` | 自定义运行根目录。查询、续跑和停止时传同一个值。 |
| `--size`、`--background` | 选择 `1K` 至 `4K` 的制作档位并在后台执行。续跑省略 `--size` 时沿用原档位。 |
| `--from`、`--to`、`--live` | 指定制作范围。默认从人物分块做到阴影，`--live` 在阴影后继续九轴，显式指定的范围优先。 |
| `--standard` | 开启姿态标准化，默认保持原图姿态。 |

需要更换会话或重做步骤时，查看[恢复方式](workflow/README.md#恢复方式)。

## 单独运行一个 section

独立运行用于开发调试。先停止同一任务的总调度，再按[独立运行说明](workflow/README.md#单独运行一个-section)操作。

## 按需查阅

- 配置模型或服务时查阅[模型配置](references/model-presets.md)。
- 开发工具或处理产物时查阅[工具和产物约定](shared/README.md)。
