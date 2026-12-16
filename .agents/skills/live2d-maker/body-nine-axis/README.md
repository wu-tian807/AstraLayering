# 身体九轴

## 累计模型流程

从已完成的头部 `nine-axis/step09_head-physics` 接续。工作目录为本 skill 根目录。

```sh
pnpm nine-axis --name <任务名> --dir <绝对运行根目录> --step step09_head-physics
pnpm body-nine-axis --name <任务名> --dir <绝对运行根目录> --krita <可执行文件> --from-step step01 --to-step step08
```

用 `--step` 选择一步，`--dry-run` 查看实际提示。身体 X、Y、Z 共用 `body_nine_axis_xyz_agent_model`。前后倾、平移、阴影、物理和头身面捕映射各用一个[独立模型配置](../references/model-presets.md#默认配置)。

默认续接原会话并跳过已完成步骤。`.rounds.json` 固定本步轮次计划和验收通过的前缀，轮次、会话、步骤完成标记相互独立。单步 `--resume` 保留进度与快照，换会话继续。单步 `--retry` 清除该步及后续原生身体步骤的产物、轮次和会话后重做。诊断与轮次文件不随成果导出。

[bodyModels](physics-stage.ts) 定义[累计模型快照链](../shared/README.md#累计模型快照)。各步保存完整轻量表，沿用上游 KRA、投影与关键形的原始引用。头部和身体 Step01–07 直接用模型参数预览。Step08 继承 Step07 的驱动与姿势，在内存中预览候选映射，选定方向和宿主移动模式后才写入 `vtube.json`。

| 步骤 | 交付 | 验收重点 |
| --- | --- | --- |
| `step01_body-x` | bodyX | 原地转身、近远肩臂与腰胯透视，头颈和支撑连贯 |
| `step02_body-y` | bodyY | 从领口、肩背与手臂读出俯仰，头颈整体随动，露颈变化由头部 Y 负责。保持当前 X 的腰胯与腿脚支撑，按需补 bodyXY 四角差异 |
| `step03_body-z` | bodyZ | 侧倾、承重和肩颈衔接 |
| `step04_body-distance` | bodyDistance | 前倾近大远小，胸腰到下摆的牵动连贯，保留颈线与支撑 |
| `step05_body-translation` | bodyTranslation | 平移与起落。自查轮负责全部姿势组合，关注转身蹲起时的承重和衣物衔接 |
| `step06_body-shading` | bodyShading、KRA 和投影副本 | 仅随 ParamBodyPosY 下蹲从脚底或小腿下缘向上渐隐，裁切在腿袜鞋内，中位透明。其余按需修补运动露底与姿态明暗 |
| `step07_body-physics` | physics、physics.json 与内部输入 | 六轮依次处理俯仰、转身、侧倾、平移、前后倾和联合急停 |
| `step08_body-vtube` | vtube.json | 只读预览，选择 X/Z 正反绑和宿主位移，程序统一生成头身映射 |

身体 X 先组织可以独立随动的部位。Y 和 Z 沿用已有层级，各自在本步叠加姿势。Y 的四角只记录 X 和 Y 同时生效时需要的差异，未使用时移除 `bodyXY` 绑定。

视觉验收由制作 agent 负责。姿势与阴影须看当前模型实际渲染的连续帧或视频，观察原位、半程、端点、叠加、加速换向、急停和回正。物理每轮以真实输入按时间求解并观察渲染帧。改动后重新查看。数值仅辅助诊断。

### 输入、姿势与物理

身体姿势范围均为 -10 到 10。`ParamBodyAngleX/Y/Z` 正值依次表示右转、胸肩微仰、右倾。`ParamBodyDistance` 正值前倾。`ParamBodyPosX/Y` 正值向右、向上。站姿横移时胸肩水平、双腿换重心。只有 ParamBodyPosY 负责屈膝下蹲和起身，双脚锁地。半身整体平移，限制上移以保住画稿底边。坐姿锁定座椅、臀部与支撑手，仅微挪重心与挺沉脊柱。

Step07 与头部物理共用独立的参数、加算关键形和[物理组编辑](../knowledge/shared/tools/edit_physics/description.md)。本地形变与上游形变按各自的原始来源叠加。只调时序或输入时保留已有形状。

Step07 用 `ParamHeadInputX/Y/Z`、`ParamBodyInputX/Y/Z`、`ParamBodyPosInputX/Y`、`ParamBodyDistanceInput` 驱动姿势，再求解已有末梢链。第 4 轮将两条平移姿势低权重接入自由垂坠的头发、衣摆和手，坐姿也保留急停余韵。站姿大腿软组织回弹由第四轮的 ParamBodyPosY 驱动，膝盖至脚底的附加变形严格为零。放大脚底观察急停和反向连续帧。第 5 轮接入前后倾。停稳后保持原姿势。流程不制作主动待机动画。

Step08 将 `FaceAngleX/Y/Z` 同时送往头身输入。FaceAngleY 头部用 [-18, 20]，胸肩用 [-30, 30]。仅反转所选身体 X、Z 的输出区间。FacePositionX/Y/Z 分别使用 ±3.5、±2.5、±3，负 Z 对应前倾。输出端点读取参数表。宿主 XY 默认关闭，minimal 各 1，无固定背景的坐姿可选 seated 各 2。宿主 Z 关闭。

### 在 Studio 调节身体运动

静态验收按姿势参数预览。跟随预览使用物理输入，临时反转不会写回工程。新平移轴可用模型工具直接预览。
