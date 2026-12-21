# 依赖一览

<a id="安装方式"></a>
[下载发布包](https://github.com/wu-tian807/AstraLayering/releases)并解压，或使用 `main` 分支的[源码](../../../../web/README.md#启动)。在实际运行机器上用 `node -v` 和 `npm -v` 确认 Node.js 至少为 24.12 且 npm 可用。

- **工作台启动器**。运行对应系统的 `start-workbench`，启动器通过 npm 调用指定版本的 pnpm 安装项目依赖，不要求全局安装 pnpm。
- **直接使用 CLI**。首次运行或依赖变更后，在项目根目录执行 `pnpm install --frozen-lockfile`，再进入 `.agents/skills/live2d-maker/` 运行技能命令。若终端没有 `pnpm`，可把命令开头的 `pnpm` 换成 `npm exec --yes --package=pnpm@10.33.0 -- pnpm`。

<a id="按执行范围检查"></a>
**试玩安魂曲**，有桌面的电脑只需手动安装 Node.js 和 Krita。**制作角色**，再按[模型预设](model-presets.md#两套订阅预设)准备相应的 CLI。混用多种模型时请分别准备对应工具。

| 项目依赖 | 安装方式 | 什么时候需要 |
| --- | --- | --- |
| [Node.js](https://nodejs.org/) 24.12+（含 npm） | **手动安装** | 启动工作台或运行制作管线 |
| <a id="krita-与显示环境"></a>[Krita](https://krita.org/)（需支持 Python 脚本） | **手动安装** | 预览、制作和导出模型。在「全局设置」中选择 Krita，工作台会自动加载所需插件 |
| Xvfb | **按需手动安装** | 仅限没有桌面环境的 Linux，装好后由程序启动虚拟显示 |
| Codex App 或 Codex CLI | **手动安装**（三选一） | 默认方案。登录后管线复用账号，执行程序随项目依赖安装，无需 Rust 或 C++ 编译环境 |
| Claude Code CLI | **手动安装**（三选一） | 使用 Claude 时登录 `claude` 或配置 API。找不到命令时填写 `claude_path` |
| Antigravity CLI | **手动安装**（三选一） | 使用 Gemini 语言模型时，安装原版 `agy` 并完成认证。找不到命令时填写 `agv_path` |
| [生图服务](model-presets.md#语言模型连接与生图组合) | **按需配置** | `codex-native` 需要支持生图的 ChatGPT 订阅，`agy-native` 需要原版 agy、Gemini 职责和支持生图的订阅。也可单独配置生图 API |
| [图生视频服务](../nine-axis/README.md#依赖与视频配置) | **按需配置** | 头部九轴需要生成或接续下载转头视频时 |
| pnpm 10.33.0 和项目依赖 | **启动器自动准备**，直接用 CLI 时按上方说明准备 | 启动工作台或运行制作管线，包含官方 Codex CLI |
| Playwright 无头 Chromium | **自动安装** | 制作时渲染模型预览、检查轮廓。Linux 缺少系统库时，在项目根目录执行 `npx playwright install-deps chromium` |
| Git | **自动安装** | 首次建立任务历史时准备独立运行包，无需手动安装系统 Git |
| Python 3.12、Pillow、numpy | **自动安装** | 制作任务中的图像处理和几何计算 |
| FFmpeg | **自动安装** | 视频选帧、查看视频和录制模型动态预览 |
| <a id="超分环境与自动安装"></a>Upscayl CLI 和 Digital Art 模型 | **自动安装** | 选择 `2K` 至 `4K`、通过超分检测且本次步骤需要处理参考图或可调用超分工具时。支持 macOS 12+（Metal）和 Windows 10+ x64（Vulkan） |

完整版预带 Git、Python、FFmpeg 和无头 Chromium，macOS 和 Windows 还带 Upscayl 及其模型。便携版按需下载。两版首次启动都需要联网安装项目依赖。

总调度和独立阶段每次启动或续跑时，都会按待执行步骤集中准备依赖。例如，只生成转头视频时无需准备 Chromium 和 FFmpeg，选帧需要 FFmpeg，动态预览两者都需要。

各版本优先使用 `.agents/skills/live2d-maker/data/chromium/` 里的浏览器，再查找 Playwright 缓存中的匹配版本。两处都缺失时，环境准备会下载到项目目录。制作工具运行中只查找已安装的依赖，缺失时直接报错。
