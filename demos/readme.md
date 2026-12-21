# 示例工程

## 试玩安魂曲

[浏览器在线试玩](https://wu-tian807.github.io/requiem-live2d/) · [下载 VTube Studio 模型和快捷键图](https://github.com/wu-tian807/requiem-live2d) · [模型使用条款](https://github.com/wu-tian807/requiem-live2d/blob/main/MODEL-TERMS.md)

[安魂曲](black-pink-doll/)（`black-pink-doll`）是可在 Studio 直接预览的只读成果。打开即可试表情、看物理、调面捕，无需从头制作或配置生成服务。

1. 参照[工作台指南](../web/README.md#启动)启动工作台。在「全局设置」中选好带 Python 插件的 Krita，首次载入模型时等待工作台准备贴图。
2. 进入「角色工作台」→「打开项目」。使用源码时，把基准文件夹切到仓库的 `demos/`。如果使用带安魂曲的安装包，选解压目录内的 `.run/`。旧版安装包只有 Pink Doll 时，请用当前源码试玩。
3. 选择 `black-pink-doll`，切到「模型参数」，勾选「鼠标 2DOF 随动」。移动鼠标试试转头和侧移，再打开「物理效果」和「待机动画」。

| 在 Studio 里试一试 | 对应文件 |
| --- | --- |
| 用「快速显隐」依次打开脸、头发、头饰，再点一次恢复。原画为 2736 × 4096，有 239 个绘画层 | [分层 KRA](black-pink-doll/character.kra) · [合成 PNG](black-pink-doll/character.png) |
| 在「物理」查看眼睛、发梢和衣摆的输入与响应 | [物理分组](black-pink-doll/physics.json) |
| 关闭鼠标随动，在「模型参数 → 面捕信号」试转头、歪头和横移，在「VTuber 参数」看同一信号怎样带动多个部位 | [面捕映射](black-pink-doll/vtube.json) · [真人录制数据](../showcase/requiem/mocap/README.md) |
| 在「表情」试 12 种基础表情、4 种特殊表情和 5 种常驻手势 | [表情清单](black-pink-doll/expressions.json) |
| 在「动画」查看八秒呼吸待机，触发揉眼、锅底敲屏或醒来与环顾 | [动作清单](black-pink-doll/motions.json) · [呼吸曲线](black-pink-doll/animations/breath.motion3.json) |

### 安魂曲快捷键

按住第一个字母，再按第二个键。数字用键盘上排。表情和手势再按一次关闭，单次动作再按一次重播。在工作台展开「参数来源与热键」可查看当前可模拟的[组合键](black-pink-doll/vtube.json)。

![安魂曲快捷键一览，含表情、持物、手势和单次动作预览](black-pink-doll/说明/快捷键.png)

| 操作 | 组合键 |
| --- | --- |
| 微笑、大笑、眨眼、得意、害羞、专注 | `A+1` 至 `A+6`，按顺序对应 |
| 惊讶、疑惑、委屈、嘟嘴、生气、困倦 | `S+1` 至 `S+6`，按顺序对应 |
| 问号、豆豆眼、蚊香眼与晕星、站睡 | `G+1`、`G+2`、`G+3`、`G+S` |
| 垂手拿番茄酱、举锅、垂锅、扶额、吸番茄酱 | `G+4`、`G+5`、`G+6`、`G+7`、`G+9` |
| 揉眼两下、锅底敲屏、醒来与环顾 | `G+8`、`G+H`、`G+W` |
| 清除全部表情和手势 | `G+0` |
| 恢复默认呼吸待机 | `G+I`（大写字母 I，仅 VTube Studio）。工作台可在「动画」中点「重播待机」 |

- **敲屏**　按 `G+5` 举锅，再按 `G+H` 敲屏。敲完仍举锅，重复按 `G+H` 可连拍。空手直接敲，敲完回空手。
- **换手**　按 `G+4` 拿番茄酱，再按 `G+9` 吸一口。再次按 `G+9` 会恢复拿袋姿势。多个手势同时开启时，最后开启的优先。
- **醒来**　先用 `G+S` 关闭已开启的站睡，再按 `G+W`，避免站睡持续控制眼睛、眉毛和嘴形。

[观看完整九轴演示（MP4）](../showcase/requiem/tracking.mp4) · [查看首页动图的录制方法](../docs/showcase-maintenance.md)

示例不含任务执行历史。要继续制作，请回到原任务。要自行编辑画稿，请先另存 KRA，避免改变只读归档的校验结果。

## 从工作台导出安魂曲

1. 回到**制作工作台**，打开「全局设置」，选好带 Python 插件的 Krita。将「默认运行目录」设为源码仓库的 `demos/` 或安装包的 `.run/`，点击「保存设置」。
2. 在任务列表中选中 `black-pink-doll`。打开这份只读示例后，页面显示「交付成果」。点击 **导出模型**。
3. 选择下表中的格式，点击 **预检**，通过后点击 **下载**。如果 Cubism 工程因 Y 向物理无法导出，可[改用 Zipzi 工程](../docs/cubism-export.md#从制作工作台导出)继续编辑。

| 目标 | 选择格式 | 预检通过后的下载文件 |
| --- | --- | --- |
| <img src="../docs/icons/zipzi.svg" width="22" align="middle" alt=""> [Zipzi 2D v0.9.0-alpha.2](../docs/cubism-export.md#zipzi-2d-工程) | Zipzi 2D 可编辑工程 | `black-pink-doll.zipzi` |
| <img src="../docs/icons/live2d-cubism.png" width="22" align="middle" alt=""> Live2D Cubism Editor | Cubism 5.3+ 工程 | `black-pink-doll.cmo3` |
| <img src="../docs/icons/vtube-studio.png" width="22" align="middle" alt=""> [VTube Studio](#导出到-vtube-studio) | MOC3 v5 运行时包 | `black-pink-doll-moc3.zip` |

「默认运行目录」也决定新任务的创建位置。用源码示例导出后，记得切回自己的运行目录。

## 导出到 VTube Studio

1. 按[上面的步骤](#从工作台导出安魂曲)选择 **MOC3 v5 运行时包**，下载 `black-pink-doll-moc3.zip`。
2. 在 VTube Studio 的 `Live2DModels` 下新建一个角色文件夹，把 ZIP 内容完整解压到里面。确认 `.model3.json` 和 `.vtube.json` 直接位于该文件夹中，保留贴图、动作和表情的目录结构。
3. 在 VTube Studio 中加载角色，试试[安魂曲快捷键](#安魂曲快捷键)。

**命令行导出**　使用源码时，在仓库根目录安装依赖后运行以下命令。输出 ZIP 路径须尚不存在。

```sh
cd .agents/skills/live2d-maker
pnpm export --format moc3 --dir ../../../demos --name black-pink-doll --output ../../../black-pink-doll-VTS.zip
```

将生成的 `black-pink-doll-VTS.zip` 按第 2 步解压即可。详见[模型导出说明](../docs/cubism-export.md)。

## 历史案例与署名

历史工程适合查看各阶段产物。旧任务请用对应版本的程序打开。

| 案例 | 资料 |
| --- | --- |
| 狸娘 | [头部九轴与表情演示](../showcase/tanuki-head-nine-axis.gif)，感谢形象原创 **@楓山狸** |
| 狸猫女孩 | [4K 人物拆分](tanuki-girl/README.md) · [矢量预览](tanuki-girl/part-layering/preview.svg) |
| Black White Doll | [4K 衣片](../showcase/black-white-doll-clothing-4k.png) · [原尺寸合成](../showcase/black-white-doll-clothing-4k-composite.png) · [分层展开](../showcase/black-white-doll-reference-composite-exploded.png) |
| Pink Doll | [静态成果](pink-doll/) · [分层画稿](pink-doll/character.kra) · [分层展开](../showcase/pink-doll-reference-composite-exploded.png) |
| Pink Elf | [工程](pink-elf/README.md) · [分层展开](../showcase/pink-elf-reference-composite-exploded.png) |
| Jianma | [工程](jianma/README.md) · [分层展开](../showcase/jianma-reference-composite-exploded.png) |
| Closed Face | [半身画稿与阴影](closed-face-full-20261026/README.md) |

第三方素材和依赖遵循各自许可。

## Pink Doll 历史版本

当前 [Pink Doll](pink-doll/) 只保留轻量静态成果。旧版九轴工程和身体前倾差异保存在[历史提交的示例目录](https://github.com/wu-tian807/AstraLayering/tree/b225d358adff5a3ac4b98aff0e6aad4c4f70b512/demos#九轴工程)。要重建两个旧版工程，请在该提交的独立工作区安装依赖，再运行该版的 `node scripts/build-demo-versions.mjs --output .run/demo-versions`。分层展开图的原始输入和生成脚本也保存在同一提交。
