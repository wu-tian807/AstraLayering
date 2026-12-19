# 首页演示维护

[首页](../readme.md)使用[安魂曲只读工程](../demos/black-pink-doll/)。演示文件放在 [showcase/requiem](../showcase/requiem/)。[安装包](releasing.md)只用其中的 `package-readme.md` 作为离线指南。

## 安魂曲录制清单

本组素材对应 `215e7fa8e` 的 Studio 和 `demos/black-pink-doll`。该目录的 Git tree 为 `3719cc62399477b3a566dbfa9f22f6d271a983c6`。录制前用 `git rev-parse HEAD:demos/black-pink-doll` 核对版本，并确认工作区没有未提交的模型修改。

在 Studio 打开 `black-pink-doll`，等分层贴图、模型、物理和面捕加载完成。下表的秒数相对于[综合录制 1](../showcase/requiem/mocap/take-1.csv)，各段按原速剪接。

| 文件 | 取景与操作 |
| --- | --- |
| [hero.gif](../showcase/requiem/hero.gif) | 同一帧近景和全身并排。转头 21.1–24.7 秒、歪头 42.45–45.45 秒、横移 47.55–50.15 秒，另加眨眼和视线 |
| [layers.gif](../showcase/requiem/layers.gif) | 左侧「快速显隐」依次选脸、脸加头发、脸加头发和头饰，重按最后一项恢复。每种状态停留一秒 |
| [physics-eyes.gif](../showcase/requiem/physics-eyes.gif) | 给双眼开合与视线单独输入，三秒内眨眼两次。检查睫毛、眼内高光与视线 |
| [physics-clothes.gif](../showcase/requiem/physics-clothes.gif) | 横移 52.6–56.8 秒，保留腰、袖口、裙摆 |
| [physics-hair.gif](../showcase/requiem/physics-hair.gif) | 转头 21.1–24.9 秒，保留发根与双马尾 |
| [tracking.gif](../showcase/requiem/tracking.gif) | 全身与「模型参数 → 面捕信号」同屏。依次取 28.6、42.4、52.8 秒起的 39、37、44 帧，每秒 12 帧 |
| [expressions.gif](../showcase/requiem/expressions.gif) | 单选微笑、惊讶、委屈、害羞，再切多选叠加微笑，清除表情 |
| [idle.gif](../showcase/requiem/idle.gif) | 「动画」仅开「舒缓的全身呼吸」，先运行一轮，再取完整八秒 |
| [tracking.mp4](../showcase/requiem/tracking.mp4) | 双机位全片。18.8–24.8、28.6–32、42.4–45.5、47.5–56.7、60–64 秒，另加眨眼和视线。1280 × 720，30 fps |

## 回放与检查

1. [面捕原始数据](../showcase/requiem/mocap/README.md)只含头部角度与位置。当前映射使用三路角度、横移与远近。身体、脚步和衣摆由角色模型产生。录像里的眨眼和视线来自独立控制信号。
2. 录制使用 Playwright 和 Chromium，直接读取 Studio 渲染画布或截取画布及相邻面板。以 60 Hz 按时间线性插值，跳过未绑定通道。各片段重置映射与物理，提前回放 0.8 秒。调用 Studio 的 [VTS 映射](../.agents/skills/live2d-maker/shared/deformer/vtube.js)、[动画](../web/studio/rig-panel.js)和[物理](../web/studio/physics-panel.js)后再取帧。CSV 用于离线回放，工作台无需导入它即可手动试玩。
3. GIF 使用 FFmpeg 生成全片色板并循环。检查首帧、回正、眨眼、呼吸接缝和按钮状态。九轴长片单独链接，避免首页直接加载视频。替换模型后同时核对只读归档、界面名称、表情数量和待机曲线。

## 历史分层案例

分层展示图由工程图层生成。在仓库根目录执行：

```sh
node scripts/export-showcase-layers.ts --krita /path/to/krita
node scripts/build-demo-showcase.mjs
```

第一步将图层导出到 `.web/showcase-layers/`，第二步生成原图、合成图与分层展开图。Jianma 使用组装工程图层与阴影合成图，其他案例使用各自组装工程与合成图。Pink Doll 展开时会暂时隐藏裙腰的躯干遮罩，好让分开的裙片旁边显示完整腰腹。

## 头部九轴与界面

- `showcase/tanuki-head-nine-axis.gif` 包含狸娘表演的完整 38 秒和片尾署名。更新时从成片转出循环 GIF，保留片尾并核对回放时长。
- `web/demo-screenshots/` 包含制作流程、九轴流程预览、角色工作台、环境与模型和先验知识的截图。使用当前界面与 `demos/` 中的项目录入；拍摄配置页时使用示例配置。
