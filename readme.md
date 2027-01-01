# <img src="web/swallow.svg" width="36" height="36" align="absmiddle" hspace="6" alt="">AstraLayering

**简体中文** · [EN](readme.en.md)

让立绘变成**灵活**的人物。

![安魂曲在角色工作台里的近景与全身同步演示](showcase/requiem/hero.gif)

[**下载工作台**](https://github.com/wu-tian807/AstraLayering/releases/latest)　·　[**在线试玩安魂曲**](https://wu-tian807.github.io/requiem-live2d/)　·　[**下载安魂曲模型**](https://github.com/wu-tian807/requiem-live2d)　·　[**制作自己的角色**](web/README.md#制作与续跑)　·　[**导出与支持**](#导出与支持)

AstraLayering 用 AI 拆分立绘、补全遮挡、绑定角色。以下动图均为**安魂曲**在角色工作台 Studio 中的实录。你也可以[在本机试玩安魂曲](demos/readme.md#试玩安魂曲)。

## 拆分

![在 Studio 逐层显示安魂曲的脸、头发和头饰，再恢复完整角色](showcase/requiem/layers.gif)

从一缕刘海到一片裙褶，打开 [Krita 工程](demos/black-pink-doll/character.kra) 就能逐层修改。

## 物理

| 眼睛 · 眨眼与视线 | 衣服 · 裙摆跟步 | 头发 · 双马尾回摆 |
| :---: | :---: | :---: |
| ![眨眼时睫毛和眼中高光的变化](showcase/requiem/physics-eyes.gif) | ![侧移时外套和裙摆的跟随](showcase/requiem/physics-clothes.gif) | ![转头停下后发梢继续摆动](showcase/requiem/physics-hair.gif) |

## 头身九轴

![真人面捕回放，安魂曲的头、肩、腰和脚随输入一起运动](showcase/requiem/tracking.gif)

只用头部面捕，安魂曲就能跟着你转身、迈步。

[**看完整演示 · 25.7 秒**](showcase/requiem/tracking.mp4)　·　[真人面捕数据](showcase/requiem/mocap/README.md)

## 表情

![在表情面板切换微笑、惊讶、委屈、害羞，再叠加微笑](showcase/requiem/expressions.gif)

不止 12 种预设表情，眉形、视线、嘴型等基础控件都能自由组合。

## 动作

![动画面板播放安魂曲完整的八秒呼吸待机](showcase/requiem/idle.gif)

一呼一吸，是动画的开始。

## 导出与支持

在[制作工作台](web/README.md#导出模型)选中已完成的任务，点击 **导出模型**，选好格式后依次点击 **预检 → 下载**。

新建、继续、恢复和重试都只支持 v2 模型。工作台按 `parameters.json` 中的版本自动加载工程。v1 模型仍可在工作台查看和导出。

| <img src="docs/icons/zipzi.svg" width="40" alt=""><br>[Zipzi 2D](https://github.com/getzipzi/zipzi-2d/releases/tag/v0.9.0-alpha.2) | <img src="docs/icons/live2d-cubism.png" width="40" alt=""><br>[Live2D Cubism](https://www.live2d.com/zh-CHS/cubism/) | <img src="docs/icons/vtube-studio.png" width="40" alt=""><br>[VTube Studio](demos/readme.md#导出到-vtube-studio) |
| :---: | :---: | :---: |
| `.zipzi` · v0.9.0-alpha.2 | `.cmo3` · Editor 5.3+ | MOC3 v5 · ZIP |
| 在一个工程里编辑变形器、物理、动作和表情 | 精修网格、变形器和参数 | 解压到 `Live2DModels` 下的角色文件夹，开启面捕 |

想拿到分层画稿？点击 [**导出成果**](web/README.md#导出成果)，用 Krita 打开包里的 `.kra`。

从 v1.0.4 起，工作台可直接导出 [Zipzi 原生工程](docs/cubism-export.md#zipzi-2d-工程)。[用安魂曲试一次](demos/readme.md#从工作台导出安魂曲)。

## 未来展望

**让基础流程在不同立绘上都能做到零交互。** 即使画风、服装和角色结构变了，也能从拆分、绑定到物理和导出全程自动完成，无需逐步确认或手动修补。

**手部捕捉工作流。** 挥挥手、比个心，或是指向屏幕一角，让角色跟着你做出同样的动作。

**用自然语言定制角色个性。** 逐步支持创作者描述自己想要的特殊表情、特殊姿态、偶发动画和触发动画。

> 发呆时偶尔揉揉眼睛，没听懂就冒个问号。点她一下，她就举起平底锅敲屏幕。

![安魂曲的姿势与表情设计参考，含持锅、番茄酱软袋、扶额、揉眼、疑惑、豆豆眼和蚊香眼](showcase/requiem/pose-references.jpg)

*安魂曲 · 特殊姿势与表情设计参考*

---

## #DeClaude · 维护者声明

[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

**我们反对 Anthropic 对外部研究者和内部团队采用双重标准。**

Anthropic 在 [2026 年 12 月 18 日的公告](https://www.anthropic.com/news/expanding-safeguards-ai-research)中表示，从下一代 Opus 开始，模型将默认拒绝协助用户开展大语言模型预训练研究。Anthropic 的内部研究模型不受这项限制。

大实验室可以用最好的工具验证和改进独立研究者公开的方法。反过来，独立研究者也应该能用同样的工具检验大实验室的成果。我们呼吁 Anthropic 撤回这项限制。

AstraLayering 的官方演示、教程和新功能适配将优先支持 Codex 和 Gemini。想换工具的创作者可以直接使用[这两套预设](.agents/skills/live2d-maker/references/model-presets.md#两套订阅预设)。

我们反对厂商替研究者做选择，也不会替创作者做选择。项目保留 Claude Code 的 CLI 适配。

## 特别感谢

感谢 [Zipzi 2D](https://github.com/getzipzi/zipzi-2d) 团队开源工程读写和模型编码模块。AstraLayering 将其中的编码器编译为 WebAssembly，用于导出 `.zipzi`、`.cmo3` 和 `.moc3`。

感谢 [Live2D](https://www.live2d.com/) 和 [VTube Studio](https://denchisoft.com/)。角色工作台的「[MOC3 对照](web/README.md#对照实际导出包)」可调用本机 VTube Studio 附带的 Live2D Cubism Core，逐帧对比导出模型与工作台预览。AstraLayering 不随包分发 Cubism Core。

也感谢 [Krita](https://krita.org/) 提供分层绘制与合成能力，[Three.js](https://threejs.org/) 支持实时预览，[Upscayl](https://github.com/upscayl/upscayl-ncnn) 提供图像超分，[FFmpeg](https://ffmpeg.org/) 和 [Playwright](https://playwright.dev/) 帮助我们制作和检查动态预览。

---

[示例工程与署名](demos/readme.md#历史案例与署名)　·　[LGPL-3.0-only](LICENSE)　·　[配套条款](COPYING)

<sub>AstraLayering 主体采用 [LGPL-3.0-only](LICENSE)。运行于 Krita 进程内的两个 Python 桥接插件（[`web/krita/astra_layers.py`](web/krita/astra_layers.py)、[`.agents/skills/live2d-maker/shared/krita/bridge/astra_bridge.py`](.agents/skills/live2d-maker/shared/krita/bridge/astra_bridge.py)）因直接调用 Krita 与 PyQt5 接口，单独以 [GPL-3.0-or-later](COPYING) 授权。Krita 本体由用户自行安装，不随本项目分发。</sub>
