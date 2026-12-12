# Black Pink Doll 头部九轴

在角色工作台中打开 `demos/black-pink-doll`，选择「头部九轴」。默认显示 Step05 的脸和头发。拖动右侧控制点可查看左右转头（X ±30°）、抬头和低头（Y ±25°）以及四个斜角。

## 当前进度

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 转头视频 | [左转](nine-axis/step01_video/left.mp4) · [抬头](nine-axis/step01_video/up.mp4) · [低头](nine-axis/step01_video/down.mp4) |
| 02 选帧 | [左转](nine-axis/step02_frames/left.png) · [抬头](nine-axis/step02_frames/up.png) · [低头](nine-axis/step02_frames/down.png) · [选帧依据](nine-axis/step02_frames/views.json) |
| 03 脸和五官 | [二维关键形](nine-axis/step03_angles/model/forms/head-xy.json) · [制作记录](nine-axis/step03_angles/model/notes.md) |
| 04 鼠标映射 | [X、Y 控制范围](nine-axis/step04_mouse-mapping/vtube.json) |
| 05 头发 | [工作画稿](nine-axis/step05_hair/character-nine-axis.kra) · [形变器](nine-axis/step05_hair/deformers.json) · [参数](nine-axis/step05_hair/parameters.json) · [头发关键形](nine-axis/step05_hair/forms/hair-xy.json) · [七轮进度](nine-axis/step05_hair/hair-progress.json) · [制作记录](nine-axis/step05_hair/notes.md) |

Step05 引用 Step03 的脸部关键形，沿用 Step04 的鼠标映射。请一起保留各步骤目录。头发先分前发、侧发、后发和其余头发完成左右转头，再整体制作抬头、低头和四角。左转时发冠与刘海根部的运动仍有偏差。

本案例按静态路线导出至阴影，另附已完成的头部九轴步骤。当前模型尚未制作头饰、下颌颈部、Z 轴、物理与联动。

[旧版差异](../black-pink-doll-old/README.md)保留下颌、头饰、歪头、物理、联动和回放模型。按[构建说明](../readme.md#九轴工程)可生成两版独立工程。

## 分层与阴影

[原始参考](input/original.png) · [组装 KRA](character-assembly/step01/character-assembled.kra) · [组装预览](character-assembly/step01/character-assembled.png) · [阴影成稿 KRA](shadow/step01_mask/character-shadowed.kra) · [成稿 PNG](shadow/step01_mask/character-shadowed.png) · [阴影报告](shadow/step01_mask/report.md)

[文件清单](manifest.json) · [案例索引](../readme.md)
