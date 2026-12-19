# AstraLayering

让立绘变成**灵活**的人物。

![安魂曲在角色工作台里的近景与全身同步演示](showcase/requiem/hero.gif)

[**下载工作台**](https://github.com/wu-tian807/AstraLayering/releases/latest)　·　[**试玩安魂曲**](demos/readme.md#试玩安魂曲)　·　[**制作自己的角色**](web/README.md#制作与续跑)　·　[**导出到 VTube Studio**](demos/readme.md#导出到-vtube-studio)

AstraLayering 用 AI 拆分立绘、补全遮挡、绑定角色。下面的演示都来自**安魂曲**和角色工作台 Studio。

## 拆分

![在 Studio 逐层显示安魂曲的脸、头发和头饰，再恢复完整角色](showcase/requiem/layers.gif)

从一缕刘海到一片裙褶，打开 [Krita 工程](demos/black-pink-doll/character.kra) 就能逐层修改。

## 物理

| 眼睛 · 眨眼与视线 | 衣服 · 裙摆跟步 | 头发 · 双马尾回摆 |
| :---: | :---: | :---: |
| ![眨眼时睫毛和眼中高光的变化](showcase/requiem/physics-eyes.gif) | ![侧移时外套和裙摆的跟随](showcase/requiem/physics-clothes.gif) | ![转头停下后发梢继续摆动](showcase/requiem/physics-hair.gif) |

## 头身九轴

![真人面捕回放，安魂曲的头、肩、腰和脚随输入一起运动](showcase/requiem/tracking.gif)

点头、侧倾，再往旁边挪一步。看头、肩、腰和脚怎样接力。

[**看完整演示 · 25.7 秒**](showcase/requiem/tracking.mp4)　·　[真人面捕数据](showcase/requiem/mocap/README.md)

## 表情

![在表情面板切换微笑、惊讶、委屈、害羞，再叠加微笑](showcase/requiem/expressions.gif)

12 种表情，单独切换，也能叠加。试试让她害羞地笑一下。

## 动作

![动画面板播放安魂曲完整的八秒呼吸待机](showcase/requiem/idle.gif)

一呼一吸，肩膀起伏，发丝和衣料也跟着轻轻动起来。

---

[工作台指南](web/README.md)　·　[模型与服务](.agents/skills/live2d-maker/references/model-presets.md)　·　[示例工程与署名](demos/readme.md)　·　[LGPL-3.0-only](LICENSE) / [配套条款](COPYING)

## 未来展望

**让基础流程在不同立绘上都能做到零交互。** 即使画风、服装和角色结构变了，也能从拆分、绑定到物理和导出全程自动完成，无需逐步确认或手动修补。

**用自然语言定制角色个性。** 逐步支持创作者描述自己想要的特殊表情、特殊姿态、偶发动画和触发动画。

> 害羞时抿起嘴，把双手背在身后。发呆时偶尔晃晃脑袋，收到礼物就踮起脚挥手。
