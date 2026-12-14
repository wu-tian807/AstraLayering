# Black Pink Doll 头部与身体九轴

在角色工作台打开 `demos/black-pink-doll`，选择「身体九轴」。默认读取身体 Step06，沿用头部九轴和前五步的画稿、投影与物理。

- **静态验收** 单独拖动 X 转身、Y 起落、Z 侧倾或前后倾。将 Y 从零拉到最低，观察脚下阴影渐显和加宽。双击滑杆可单独归零。
- **跟随预览** 用鼠标模拟转头与抬低头，配合 Z 歪头和前后倾。快速换向后停住，观察头身、垂手、指尖和衣发的回落。X 和 Z 可分别切换正反绑，开关只影响预览。

## 身体九轴

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 起落与下蹲 | [身体 Y](body-nine-axis/step01_body-y/forms/bodyY.json) |
| 02 全身转向 | [身体 X](body-nine-axis/step02_body-x/forms/bodyX.json) |
| 03 侧倾与承重 | [身体 Z](body-nine-axis/step03_body-z/forms/bodyZ.json) |
| 04 接地阴影与明暗 | [工作画稿](body-nine-axis/step04_body-shading/character-nine-axis.kra) · [投影关系](body-nine-axis/step04_body-shading/shadows.json) · [阴影关键形](body-nine-axis/step04_body-shading/forms/bodyShading.json) |
| 05 头身与末梢物理 | [物理表](body-nine-axis/step05_body-physics/physics.json) · [加算关键形](body-nine-axis/step05_body-physics/forms/physics.json) |
| 06 独立前后倾 | [距离关键形](body-nine-axis/step06_body-distance/forms/bodyDistance.json) · [最终参数](body-nine-axis/step06_body-distance/parameters.json) · [跟踪映射](body-nine-axis/step06_body-distance/vtube.json) |

最终映射将 `FaceAngleX/Y/Z` 同时传给头部和身体的物理输入。`FacePositionZ` 减小时角色靠近，身体 Y 仍可独立起落。各步引用前序关键形，请保留完整目录。

## 头部九轴

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 转头视频 | [左转](nine-axis/step01_video/left.mp4) · [抬头](nine-axis/step01_video/up.mp4) · [低头](nine-axis/step01_video/down.mp4) |
| 02 选帧 | [左转](nine-axis/step02_frames/left.png) · [抬头](nine-axis/step02_frames/up.png) · [低头](nine-axis/step02_frames/down.png) · [选帧依据](nine-axis/step02_frames/views.json) |
| 03 脸和五官 | [二维关键形](nine-axis/step03_angles/model/forms/head-xy.json) · [制作记录](nine-axis/step03_angles/model/notes.md) |
| 04 鼠标映射 | [X、Y 控制范围](nine-axis/step04_mouse-mapping/vtube.json) |
| 05 头发 | [工作画稿](nine-axis/step05_hair/character-nine-axis.kra) · [形变器](nine-axis/step05_hair/deformers.json) · [参数](nine-axis/step05_hair/parameters.json) · [头发关键形](nine-axis/step05_hair/forms/hair-xy.json) · [七轮进度](nine-axis/step05_hair/hair-progress.json) · [制作记录](nine-axis/step05_hair/notes.md) |
| 06 头饰 | [工作画稿](nine-axis/step06_head-accessories/character-nine-axis.kra) · [头饰关键形](nine-axis/step06_head-accessories/forms/accessories-xy.json) |
| 07 下颌与颈部 | [头部画稿](nine-axis/step07_jaw-line/character-nine-axis.kra) · [投影关系](nine-axis/step07_jaw-line/shadows.json) · [下颌关键形](nine-axis/step07_jaw-line/forms/jaw-xy.json) |
| 08 歪头 | [Z 轴关键形](nine-axis/step08_head-roll/forms/head-z.json) · [跟踪映射](nine-axis/step08_head-roll/vtube.json) |
| 09 头发与发结物理 | [物理表](nine-axis/step09_head-physics/physics.json) · [加算关键形](nine-axis/step09_head-physics/forms/physics.json) · [制作记录](nine-axis/step09_head-physics/notes.md) |

头部 Step09 继承头部 Step07 的画稿与投影关系。可在「头部九轴」中查看转头、抬低头与四角组合。

## 分层与阴影

[原始参考](input/original.png) · [组装 KRA](character-assembly/step01/character-assembled.kra) · [组装预览](character-assembly/step01/character-assembled.png) · [阴影成稿 KRA](shadow/step01_mask/character-shadowed.kra) · [成稿 PNG](shadow/step01_mask/character-shadowed.png) · [阴影报告](shadow/step01_mask/report.md)

[文件清单](manifest.json) · [案例索引](../readme.md)
