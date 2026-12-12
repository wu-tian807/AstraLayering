# 安装与前置

## 依赖一览

| 软件 | 何时需要 |
| --- | --- |
| Node.js 24.12+、Git | 工作台和制作管线 |
| Python 3.12（含 Pillow、numpy） | 制作管线图像与几何辅助脚本；任务启动时自动准备到 `data/python/` |
| Krita | 人物／衣服绘制、组装、阴影和九轴 |
| Codex 登录认证或 API 配置 | 默认模型方案；补丁版 CLI 由管线准备 |
| C/C++ 编译工具 | 构建 Codex 补丁：macOS 用 Xcode Command Line Tools，Windows 用 Visual Studio Build Tools 的 C++ 桌面开发组件，Ubuntu／Debian 用 build-essential |
| Xvfb | Linux 无桌面环境 |
| 首帧图生视频服务 | 九轴 |
| FFmpeg（LGPL） | 九轴启动时自动准备 |
| Upscayl CLI | `2K` 至 `4K` 任务启动时自动准备 |

Claude、Gemini、GPT Image 和 Nano Banana 的配置见[模型方案](model-presets.md)。按用户选择准备所需软件，复用已有安装和配置。

需要另行安装系统依赖或变更模型服务时，说明缺少的条件和实际安装或配置方案，等用户确认后执行。已有针对当前机器和方案的授权直接沿用。启动器和管线已有的自动依赖准备见下文。

## 安装方式

首次安装或更新时，先确认用户要使用正式发布版还是开发主分支。用户已指定版本或渠道时直接沿用。正式版从 [Releases](https://github.com/wu-tian807/AstraLayering/releases) 获取，源码开发使用 `main`。

正式发布提供两类压缩包：

- **完整版（按平台）**：`AstraLayering-vX.Y.Z-full-<platform>.zip`（如 `darwin-arm64`、`win32-x64`、`linux-x64`），已预带当前平台的补丁版 Codex、Python、FFmpeg 及 Upscayl（macOS / Windows）运行环境，解压后开箱即用。
- **便携版（跨平台轻量）**：`AstraLayering-vX.Y.Z-portable.zip`，体积轻量、不含预构建二进制，首次运行时由管线按需自动安装所需运行环境。

发布包解压后，双击系统对应的 `start-workbench` 文件。启动器会准备 pnpm 10.33.0、项目依赖和默认 `.env`（macOS 上同时自动清理内置运行环境的隔离属性），并打开工作台；已有 `.env` 保留。

在 macOS 终端解压时，使用 `ditto -x -k "AstraLayering-vX.Y.Z-full-darwin-arm64.zip" "目标目录"`（便携版替换为 `-portable.zip`），以保留中文文件名、符号链接和启动脚本的执行权限。

只安装 skill 时，复制完整的 `.agents/skills/live2d-maker/` 目录。首次配置把 `example.env` 复制为 `.env`，已有配置继续使用，然后执行：

```sh
npm exec --yes --package=pnpm@10.33.0 -- pnpm install --frozen-lockfile
pnpm env:check
```

工作台启动与连接见[总流程](../workflow/README.md#工作台启动与连接)。

## 按执行范围检查

新建任务准备参考图、任务名和运行根目录。绘制、组装、阴影配置 Krita；九轴再配置视频服务，抽帧所需 FFmpeg 由管线自动准备。[九轴配置](../nine-axis/README.md#依赖与视频配置)。

网页全局设置是新任务默认值，已有任务在“执行参数”中修改 Krita、knowledge 和制作选项。总调度保存本任务参数并在启动 section 时传入。

**独立 section 启动无状态。** 每次执行都传 `--dir`、`--knowledge` 和所需软件路径：

```sh
pnpm character-assembly --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --krita /绝对路径/krita
```

默认制作目录是 `.run/`，导出案例放在 `demos/`。相对路径以任务目录为基准，绝对路径直接使用。自定义 knowledge 使用完整目录；启动时检查必要文件，缺失或空文件会直接报错。

## 超分环境与自动安装

macOS 12+（Metal）和 Windows 10+ x64（Vulkan 计算）通过检测后可用 `2K` 至 `4K`。Linux 或检测未通过时使用 `1K`。远程工作台以服务器的检测结果为准。

任务启动时，管线自动将独立 Python 3.12（含 Pillow 与 numpy）准备到 `.agents/skills/live2d-maker/data/python/` 并注入 agent 子进程；启动 `2K` 至 `4K` 任务时自动准备 Upscayl。也可以提前运行 `pnpm build:python` 预装托管 Python。进度见“运行环境准备”，失败原因见 `workflow.log`。

## 模型 CLI 与生图

默认方案使用 GPT-6.2 Astra low 负责轮廓与补形，其余职责使用 GPT-6.2 Sol。默认生图使用 Codex 内置工具，人物与衣服轮廓需配置 API 生图模型。配置已有登录认证或 API，再运行 `pnpm env:check` 核对模型、CLI 路径和生图配置。

### CLI 准备与补丁构建

首次使用或升级后，下次运行到需要 Codex 的步骤时，程序按固定版本准备补丁。新版本通过验证后自动清理同平台的旧成品和对应的临时构建目录。被锁定的旧缓存会留到后续运行再清理。构建期间需临时容纳新旧两份文件。Rust 1.99.1 自动准备，C/C++ 工具链按上表安装。Claude 和 Antigravity 使用各自已登录的 CLI。

### Codex 补丁构建与恢复

也可以提前构建：

```sh
pnpm build:codex
pnpm build:codex --source /绝对路径/codex-source --jobs 4
```

构建进度和日志路径显示在 `workflow.log`。失败时保留本次下载和构建文件，修复错误后点“继续”即可复用。构建细节见[补丁说明](../patches/README.md)。

## Krita 与显示环境

在全局设置中浏览或扫描 Krita，也可以用 `--krita` 指定可执行文件。

| 系统 | 常见入口 |
| --- | --- |
| macOS | `/Applications/krita.app/Contents/MacOS/krita` |
| Windows | `C:\Program Files\Krita (x64)\bin\krita.exe` |
| Linux | 已安装的 `krita`、AppImage 或解包后的 `AppRun` |

每个 section 使用一个私有 Krita 实例；本机并发上限由 `krita_max_instances` 设置，默认 4，满额时排队。agent 通过 `krita` 工具操作，section 结束后清理实例。

Linux 使用当前显示环境；无桌面时安装 Xvfb，程序启动共享虚拟显示。macOS 和 Windows 使用当前桌面。缺少显示依赖时按错误提示补齐，再继续任务。

## 按需功能

[模型与生图配置](model-presets.md) · [网页原生图层配置](../../../../web/README.md#原生合成服务配置) · [工作台、巡检与恢复](../workflow/README.md)
