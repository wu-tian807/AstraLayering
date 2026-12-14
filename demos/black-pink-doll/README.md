# Black Pink Doll 九轴完全体与基础五官（Step01–Step03）

在角色工作台打开 `demos/black-pink-doll`，默认读取完整 6DOF 身体九轴（`body-nine-axis/step08_body-vtube`）与前 3 步基础五官（`facial-rig/step03_mouth`，4×4 精细二维嘴形）。本目录以导出打包格式归档，已移除所有 agent 中间会话与缓存记录。

- **模型参数 & 二维矩阵**：在「模型参数」中可调节头部九轴、6DOF 身体九轴（转向 X、起落 Y、侧倾 Z、前倾 Distance、平移 PosX/PosY）及嘴部二维矩阵（`ParamMouthOpenY × ParamMouthForm`）。点击相邻参数间的 `🔗` 可就地合并为二维拖动板。
- **鼠标 2DOF 随动 & 物理**：在左侧勾选「鼠标 2DOF 随动」体验 `vtube.json` 预设手感，在 `vtube.json` 标签页可切换身体 X/Z 正反绑或自定义任意参数 2DOF 绑定。

## 基础五官（前 3 步）

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 五官画稿审计与补全 | [五官画稿](facial-rig/step01_artwork/character-facial.kra) · [投影关系](facial-rig/step01_artwork/shadows.json) · [部件清单](facial-rig/step01_artwork/facial_parts_manifest.json) · [来源记录](facial-rig/step01_artwork/source.json) |
| 02 隐藏非基础表情图案 | [核验画稿](facial-rig/step02_clean-overlays/character-facial.kra) · [部件清单](facial-rig/step02_clean-overlays/facial_parts_manifest.json) · [来源记录](facial-rig/step02_clean-overlays/source.json) |
| 03 精细二维嘴形（4×4） | [嘴部关键形](facial-rig/step03_mouth/forms/facial-mouth.json) · [最终参数](facial-rig/step03_mouth/parameters.json) · [形变器](facial-rig/step03_mouth/deformers.json) · [继承记录](facial-rig/step03_mouth/inheritance.json) |

## 身体九轴（6DOF 完全体）

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 起落与下蹲 | [身体 Y](body-nine-axis/step01_body-y/forms/bodyY.json) |
| 02 全身转向 | [身体 X](body-nine-axis/step02_body-x/forms/bodyX.json) |
| 03 侧倾与承重 | [身体 Z](body-nine-axis/step03_body-z/forms/bodyZ.json) |
| 04 自然前倾 | [距离关键形](body-nine-axis/step04_body-distance/forms/bodyDistance.json) |
| 05 重心平移 | [平移关键形](body-nine-axis/step05_body-translation/forms/bodyTranslation.json) |
| 06 接地阴影与明暗 | [工作画稿](body-nine-axis/step06_body-shading/character-nine-axis.kra) · [投影关系](body-nine-axis/step06_body-shading/shadows.json) · [阴影关键形](body-nine-axis/step06_body-shading/forms/bodyShading.json) |
| 07 全身与末梢物理 | [物理表](body-nine-axis/step07_body-physics/physics.json) · [加算关键形](body-nine-axis/step07_body-physics/forms/physics.json) |
| 08 面捕方向与收尾 | [最终参数](body-nine-axis/step08_body-vtube/parameters.json) · [跟踪映射](body-nine-axis/step08_body-vtube/vtube.json) |

## 头部九轴

| 步骤 | 可查看的成果 |
| --- | --- |
| 01 转头视频 | [左转](nine-axis/step01_video/left.mp4) · [抬头](nine-axis/step01_video/up.mp4) · [低头](nine-axis/step01_video/down.mp4) |
| 02 选帧 | [左转](nine-axis/step02_frames/left.png) · [抬头](nine-axis/step02_frames/up.png) · [低头](nine-axis/step02_frames/down.png) · [选帧依据](nine-axis/step02_frames/views.json) |
| 03 脸和五官 | [二维关键形](nine-axis/step03_angles/model/forms/head-xy.json) · [制作记录](nine-axis/step03_angles/model/notes.md) |
| 04 鼠标映射 | [X、Y 控制范围](nine-axis/step04_mouse-mapping/vtube.json) |
| 05 头发 | [工作画稿](nine-axis/step05_hair/character-nine-axis.kra) · [头发关键形](nine-axis/step05_hair/forms/hair-xy.json) |
| 06 头饰 | [工作画稿](nine-axis/step06_head-accessories/character-nine-axis.kra) · [头饰关键形](nine-axis/step06_head-accessories/forms/accessories-xy.json) |
| 07 歪头 | [Z 轴关键形](nine-axis/step07_head-roll/forms/head-z.json) |
| 08 下颌与颈部 | [头部画稿](nine-axis/step08_jaw-line/character-nine-axis.kra) · [投影关系](nine-axis/step08_jaw-line/shadows.json) · [下颌关键形](nine-axis/step08_jaw-line/forms/jaw-xy.json) |
| 09 头发与发结物理 | [物理表](nine-axis/step09_head-physics/physics.json) · [加算关键形](nine-axis/step09_head-physics/forms/physics.json) |
| 10 头部面捕收尾 | [跟踪映射](nine-axis/step10_head-vtube/vtube.json) |

## 分层与阴影

[原始参考](input/original.png) · [组装 KRA](character-assembly/step01/character-assembled.kra) · [组装预览](character-assembly/step01/character-assembled.png) · [阴影成稿 KRA](shadow/step01_mask/character-shadowed.kra) · [成稿 PNG](shadow/step01_mask/character-shadowed.png) · [阴影报告](shadow/step01_mask/report.md)
