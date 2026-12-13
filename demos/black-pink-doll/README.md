# Black Pink Doll 头部九轴

在角色工作台中打开 `demos/black-pink-doll`，选择「头部九轴」。拖动控制点可查看左右转头（X ±30°）、抬头和低头（Y ±25°）以及四个斜角。快速换向后停住，可以观察双马尾、刘海和发结依次回落。切回 Step08 可对照没有物理的效果。

## 当前进度

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 转头视频 | [左转](nine-axis/step01_video/left.mp4) · [抬头](nine-axis/step01_video/up.mp4) · [低头](nine-axis/step01_video/down.mp4) |
| 02 选帧 | [左转](nine-axis/step02_frames/left.png) · [抬头](nine-axis/step02_frames/up.png) · [低头](nine-axis/step02_frames/down.png) · [选帧依据](nine-axis/step02_frames/views.json) |
| 03 脸和五官 | [二维关键形](nine-axis/step03_angles/model/forms/head-xy.json) · [制作记录](nine-axis/step03_angles/model/notes.md) |
| 04 鼠标映射 | [X、Y 控制范围](nine-axis/step04_mouse-mapping/vtube.json) |
| 05 头发 | [工作画稿](nine-axis/step05_hair/character-nine-axis.kra) · [形变器](nine-axis/step05_hair/deformers.json) · [参数](nine-axis/step05_hair/parameters.json) · [头发关键形](nine-axis/step05_hair/forms/hair-xy.json) · [七轮进度](nine-axis/step05_hair/hair-progress.json) · [制作记录](nine-axis/step05_hair/notes.md) |
| 06 头饰 | [工作画稿](nine-axis/step06_head-accessories/character-nine-axis.kra) · [头饰关键形](nine-axis/step06_head-accessories/forms/accessories-xy.json) |
| 07 下颌与颈部 | [最终画稿](nine-axis/step07_jaw-line/character-nine-axis.kra) · [投影关系](nine-axis/step07_jaw-line/shadows.json) · [下颌关键形](nine-axis/step07_jaw-line/forms/jaw-xy.json) |
| 08 歪头 | [Z 轴关键形](nine-axis/step08_head-roll/forms/head-z.json) · [跟踪映射](nine-axis/step08_head-roll/vtube.json) |
| 09 头发与发结物理 | [物理表](nine-axis/step09_head-physics/physics.json) · [加算关键形](nine-axis/step09_head-physics/forms/physics.json) · [制作记录](nine-axis/step09_head-physics/notes.md) |

本案例按静态路线导出至阴影，另附完整的头部九轴。Step09 读取 Step07 的画稿与投影关系，保留上游关键形的引用，请一起保留各步骤目录。鼠标控制 X、Y，面捕输入 `FaceAngleZ` 控制歪头。

## 分层与阴影

[原始参考](input/original.png) · [组装 KRA](character-assembly/step01/character-assembled.kra) · [组装预览](character-assembly/step01/character-assembled.png) · [阴影成稿 KRA](shadow/step01_mask/character-shadowed.kra) · [成稿 PNG](shadow/step01_mask/character-shadowed.png) · [阴影报告](shadow/step01_mask/report.md)

[文件清单](manifest.json) · [案例索引](../readme.md)
