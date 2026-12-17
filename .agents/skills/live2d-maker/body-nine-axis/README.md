# 身体九轴

## 累计模型流程

从已完成的头部 `nine-axis/step08_head-physics` 接续。工作目录为本 skill 根目录。

```sh
pnpm nine-axis --name <任务名> --dir <绝对运行根目录> --step step08_head-physics
pnpm body-nine-axis --name <任务名> --dir <绝对运行根目录> --krita <可执行文件> --from-step step01 --to-step step08
```

用 `--step` 选择一步，`--dry-run` 查看实际提示。身体 X、Y、Z 共用 `body_nine_axis_xyz_agent_model`。日常远近、角色横移、阴影、物理和头身面捕映射各用一个[独立模型配置](../references/model-presets.md#默认配置)。

步骤状态、Agent 请求和过程图见[运行目录与恢复](../workflow/README.md#输入产物与续跑)。继续保留原会话，恢复从当前进度换会话，重试只撤回目标及受影响的交付。

[bodyModels](physics-stage.ts) 定义[模型交接](../shared/README.md#累计模型快照)。身体步骤使用根目录的画稿和累计模型表，各步按形变应用自由创建 `forms/*.json`。Step07 在 `physics.json` 添加身体物理，Step08 生成统一的头身 `vtube.json`。

| 步骤 | 交付 | 验收重点 |
| --- | --- | --- |
| `step01_body-x` | bodyX | 原地转身、近远肩臂与腰胯透视，头颈和支撑连贯 |
| `step02_body-y` | bodyY | 髋膝与胸腰共同起落，胸肩俯仰带动整臂，露颈变化由头部 Y 负责。按原站姿区分膝盖内收与屈伸，自查单轴及转身组合 |
| `step03_body-z` | bodyZ | 侧倾、承重和肩颈衔接 |
| `step04_zpos` | `ParamBodyPosZ` 及其关键形 | 日常靠近与退远的透视，肩颈、衣物遮挡和支撑连贯 |
| `step05_xpos` | bodyPosX | 固定画幅看角色整体移位，站姿向移动侧迈开一步。依托固定支撑、无法挪位时可留空 |
| `step06_body-shading` | bodyShading、KRA 和投影 | 修补运动露底，按实际姿态调整明暗和投影 |
| `step07_body-physics` | physics、physics.json 与内部输入 | 俯仰、转身、侧倾、已有的横移、联合运动 |
| `step08_body-vtube` | vtube.json | 选择身体 X/Z 正反绑与横移来源，统一生成头身映射 |

Step04 在 Step03 的姿势上制作日常远近，Step05 继承这份快照。前倾的制作资料保存在 [step94_body-distance](../knowledge/body-nine-axis/step94_body-distance)，留给后续独立快捷键动作设计。它不参加调度、快照继承或导出。

身体 X 先组织可以独立随动的部位。Y 和 Z 沿用已有层级，各自在本步叠加姿势。各步按实际姿势选择范围、默认值与键位，联合修形按需建立，只记录组合时需要的差异。

视觉验收由制作 agent 负责。姿势与阴影须看当前模型实际渲染的连续帧或视频，观察原位、半程、端点、叠加、加速换向、急停和回正。物理每轮以真实输入按时间求解并观察渲染帧。改动后重新查看。数值仅辅助诊断。

### 输入、姿势与物理

身体姿势范围保存在当前参数表。`ParamBodyAngleX/Y/Z` 正值依次表示右转、胸肩微仰、右倾。可选的 `ParamBodyPosX` 正值向右。它改变角色在画面中的整体位置。全身站姿朝移动侧迈开一步，另一只脚留在原处支撑，头肩和腰胯随步子移过去。单独横移时朝向和肩线稳定，叠加转身和侧倾时保留各自的姿态。转身与横移的组合 只记录转身与横移同时生效的局部差异。留空的组合绑定在收尾时移除。

Step04 的 `ParamBodyPosZ` 从原位向负方向靠近，向正方向退远。两端按原画各自决定幅度。靠近时头肩略放大下沉，衣物沿身体下落，腿脚或坐靠位置稳固。退远时头肩轻收，人物高度几乎不变。

Step05 的 [draw_step_guide](../knowledge/body-nine-axis/step05_xpos/tools/draw_step_guide/description.md) 用同一画幅对照中位和移动中的髋、膝与脚掌落点。原站距、腿根位置、衣着和角色气质共同决定步幅。

横移的 `left`、`right` 表示两侧站定的姿势。站姿在整个行程内都能双脚着地。参照图的左右半程用于观察插值，和中位、两端共用同一取景。移动过程中短暂的提脚留待后续物理制作。

若坐姿、倚靠或构图只适合整幅跟随，Step05 保留空的本地关键形组，移除横移参数和绑定，Step06 相应省略横移明暗，Step07 省略横移驱动与该轮。

Step07 用 `ParamHeadInputX/Y/Z`、`ParamBodyInputX/Y/Z` 和已有横移对应的 `ParamBodyPosInputX` 驱动姿势，再求解末梢链。本地形变按各自的原始来源叠加。只调时序或输入时保留已有形状。流程只制作无源物理。

Step08 将 `FaceAngleX/Y/Z` 同时送往头身输入。仅反转所选身体 X、Z 的输出区间。横移有三种互斥选择。

- `model` 通过 `FacePositionX` 驱动 `ParamBodyPosInputX`，要求已有横移。
- `host` 只启用 VTube Studio 的 `ModelPositionMovement.X`，整幅轻移，包括模型内的座椅、道具和背景。
- `off` 保持构图固定。

位置 Y 暂不制作。位置 Z 保留为直接可调的模型姿势，暂不接入物理、面捕映射或宿主缩放。工作台可直接绑定模型参数，面捕信号则经已有映射驱动参数。固定画幅预览不模拟宿主移动。
