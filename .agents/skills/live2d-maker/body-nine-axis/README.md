# 身体九轴

## 累计模型流程

从已完成的头部 `nine-axis/step09_head-physics` 接续。工作目录为本 skill 根目录。

```sh
pnpm nine-axis --name <任务名> --dir <绝对运行根目录> --step step09_head-physics
pnpm body-nine-axis --name <任务名> --dir <绝对运行根目录> --krita <可执行文件> --from-step step01 --to-step step08
```

用 `--step` 选择一步，`--dry-run` 查看实际提示。身体 X、Y、Z 共用 `body_nine_axis_xyz_agent_model`。角色横移、阴影、物理和头身面捕映射各用一个[独立模型配置](../references/model-presets.md#默认配置)。

默认续接原会话并跳过已完成步骤。`.rounds.json` 固定本步轮次计划和验收通过的前缀，轮次、会话、步骤完成标记相互独立。单步 `--resume` 保留进度与快照，换会话继续。单步 `--retry` 清除该步及后续原生身体步骤的产物、轮次和会话后重做。诊断与轮次文件不随成果导出。

[bodyModels](physics-stage.ts) 定义[累计模型快照链](../shared/README.md#累计模型快照)。各步保存完整轻量表，沿用上游 KRA、投影与关键形的原始引用。头部和身体 Step01–07 直接用模型参数预览。Step08 继承 Step07 的驱动与姿势，在内存中预览候选映射，选定方向和宿主移动模式后才写入 `vtube.json`。

| 步骤 | 交付 | 验收重点 |
| --- | --- | --- |
| `step01_body-x` | bodyX | 原地转身、近远肩臂与腰胯透视，头颈和支撑连贯 |
| `step02_body-y` | bodyY | 从领口、肩背与手臂读出俯仰，头颈整体随动，露颈变化由头部 Y 负责。保持当前 X 的腰胯与腿脚支撑，按需补 bodyXY 四角差异 |
| `step03_body-z` | bodyZ | 侧倾、承重和肩颈衔接 |
| `step05_xpos` | bodyPosX | 固定画幅看角色整体移位，站姿向移动侧迈开一步。依托固定支撑、无法挪位时可留空 |
| `step06_body-shading` | bodyShading、KRA 和投影副本 | 修补运动露底，按实际姿态调整明暗和投影 |
| `step07_body-physics` | physics、physics.json 与内部输入 | 俯仰、转身、侧倾、已有的横移、联合运动 |
| `step08_body-vtube` | vtube.json | 选择身体 X/Z 正反绑与横移来源，统一生成头身映射 |

Step03 直接交给 Step05。前倾的制作资料保存在 [step94_body-distance](../knowledge/body-nine-axis/step94_body-distance)，留给后续独立快捷键动作设计。它不参加调度、快照继承或导出。

身体 X 先组织可以独立随动的部位。Y 和 Z 沿用已有层级，各自在本步叠加姿势。Y 的四角只记录 X 和 Y 同时生效时需要的差异，未使用时移除 `bodyXY` 绑定。

视觉验收由制作 agent 负责。姿势与阴影须看当前模型实际渲染的连续帧或视频，观察原位、半程、端点、叠加、加速换向、急停和回正。物理每轮以真实输入按时间求解并观察渲染帧。改动后重新查看。数值仅辅助诊断。

### 输入、姿势与物理

身体姿势范围均为 -10 到 10。`ParamBodyAngleX/Y/Z` 正值依次表示右转、胸肩微仰、右倾。可选的 `ParamBodyPosX` 正值向右。它改变角色在画面中的整体位置。全身站姿朝移动侧迈开一步，另一只脚留在原处支撑，头肩和腰胯随步子移过去。单独横移时朝向和肩线稳定，叠加转身和侧倾时保留各自的姿态。`bodyXPosX` 只记录转身与横移同时生效的局部差异。留空的组合绑定在收尾时移除。

Step05 的 [draw_step_guide](../knowledge/body-nine-axis/step05_xpos/tools/draw_step_guide/description.md) 用同一画幅对照中位和移动中的髋、膝与脚掌落点。原站距、腿根位置、衣着和角色气质共同决定步幅。

横移的 `left`、`right` 表示两侧落稳的姿势。可选的 `bodyStep` 与它们共用 `ParamBodyPosX`，在左右半程叠加 `passLeft`、`passRight` 的局部抬脚和屈膝差量，到中位和两端归零。未使用的半程绑定会移除。若坐姿、倚靠或构图只适合整幅跟随，Step05 保留空的本地关键形组，移除横移参数和绑定，Step06 相应省略横移明暗，Step07 省略横移驱动与该轮。

Step07 用 `ParamHeadInputX/Y/Z`、`ParamBodyInputX/Y/Z` 和已有横移对应的 `ParamBodyPosInputX` 驱动姿势，再求解末梢链。本地形变按各自的原始来源叠加。只调时序或输入时保留已有形状。流程只制作无源物理。

Step08 将 `FaceAngleX/Y/Z` 同时送往头身输入。仅反转所选身体 X、Z 的输出区间。横移有三种互斥选择。

- `model` 通过 `FacePositionX` 驱动 `ParamBodyPosInputX`，要求已有横移。
- `host` 只启用 VTube Studio 的 `ModelPositionMovement.X`，整幅轻移，包括模型内的座椅、道具和背景。
- `off` 保持构图固定。

位置 Y、Z 不生成姿势或宿主移动。工作台可直接绑定模型参数，面捕信号则经已有映射驱动参数。固定画幅预览不模拟宿主移动。
