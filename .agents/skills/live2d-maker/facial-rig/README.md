# 五官绑定

在已完成的头部九轴上追加可独立控制的眼、眉、嘴参数。素材仍来自同一份 KRA，绑定沿用原生图层 UUID 与上游累计快照。默认姿态还原原画；转头时五官继承头部透视，眨眼、视线、眉形和口型在局部叠加。

本 section 从正式 Cubism v3 九轴快照继承画稿与绑定，优先选包含头部的身体九轴。准备阶段记录输入内容版本和原生 KRA 路径。

## 参数

首版 10 个参数，第二阶段补齐笑眼与眉形，第三阶段在嘴部加入吐舌，共 15 个：

| 部位 | 参数 | 范围 |
| --- | --- | --- |
| 眼 | `ParamEyeLOpen`、`ParamEyeROpen` | 0–1，默认 1 |
| 眼 | `ParamEyeBallX`、`ParamEyeBallY` | -1–1，默认 0 |
| 眉 | `ParamBrowLY`、`ParamBrowRY` | -1–1，默认 0 |
| 眉 | `ParamBrowLAngle`、`ParamBrowRAngle` | -1–1，默认 0 |
| 眉 | `ParamBrowLForm`、`ParamBrowRForm` | -1–1，默认 0 |
| 嘴 | `ParamMouthOpenY` | 0–1，闭口原画默认 0，原画有开口时用准备阶段记录的中性值 |
| 嘴 | `ParamMouthForm` | -1–1，默认 0 |
| 嘴 | `ParamTongue` | 0–1，默认 0；与 `ParamMouthOpenY` 联合驱动口内外舌 |
| 笑眼 | `ParamEyeLSmile`、`ParamEyeRSmile` | 0–1，默认 0 |

准备阶段按 [shared/facial-rig.ts](../shared/facial-rig.ts) 生成参数、基础键位和姿势映射。上游 `headXY` 等主绑定决定五官随头部的位置，五官通过 `blend` 叠加局部偏移。笑眼修正同时读取同侧开合和笑眼参数。

视线和眉毛的方向键、嘴形组合与原画中性键由准备阶段确定。眼睑和口腔拟合按 [params.ts](params.ts) 补齐开合过渡。手工闭眼稿可从已有姿势插值补齐相同的开度，保留原有关键形和裁切。制作时根据画面判断运动幅度、闭合线、遮挡和需要修正的姿势。共享的 `edit_deformer` 只编辑结构，`edit_form` 编辑姿势。

## 吐舌舌层

原舌位于口腔开合组的透明蒙版内；只靠原舌不能跨越蒙版伸出下唇。`step02_clean-overlays` 复制画稿后，程序按原舌像素和坐标在外舌副本中生成 `face/mouth/tongue_outer`：位于口腔蒙版外、下唇上方，默认隐藏，UUID 由原舌 UUID 稳定派生，重复执行不重复创建。稳定 UUID 写入 `source.json` 与 `facial_parts_manifest.json` 的 `tongue` 字段。缺少原舌时跳过副本准备，普通五官仍可交付，验收报告明确标记吐舌不可用。

`step03_mouth` 的 `mouth-tongue` 绑定以 `ParamTongue` 与 `ParamMouthOpenY` 联合关键形驱动两层舌：舌面强度为 0 或闭口时回到 `rest`；伸舌时口内原舌与外舌副本使用相同控制点，原舌隐藏、外舌显示，闭口和参数归零恢复原口型。嘴形绑定同步为两层舌写入相同几何，保证任意开合与嘴形下舌根连贯、无重影或透明缝。半开全强度露出长度约为嘴宽六分之一，舌根宽、舌尖短圆略偏一侧。

## 步骤

| 步骤 | 内容 |
| --- | --- |
| `step01_artwork` | 继承上游累计快照并复制最新 KRA 与 `shadows.json`，由 Krita agent 审计眼、眉、嘴基础部件和嘴唇构型并按需补绘，不新增五官参数。 |
| `step02_clean-overlays` | 继承并复制 `step01_artwork` 画稿，由 Krita agent 关闭非基础特殊表情图案的默认显隐；程序准备默认隐藏的外舌副本并登记稳定 UUID。 |
| `step03_mouth` | `开合 × 形状` 4×4 嘴形，以及 `ParamTongue` 与 `ParamMouthOpenY` 的联合关键形，覆盖内外舌同源形变、互补显隐和闭口收回。 |
| `step04_brows` | 左右眉高度、角度、形状。三条绑定共享图层，按偏移叠加。 |
| `step91_legacy-preparation` | 继承嘴部、眉毛累计模型，补齐眼部和笑眼参数及候选清单，并对齐外舌的上游变形器挂载。 |
| `step92_legacy-eyes` | 左眼闭合、右眼闭合、双眼视线三个轮次。每轮验收后保存进度，后续轮次保护已经通过的姿势。 |
| `step94_legacy-smile` | 睁眼笑围绕原视线收拢上下眼睑，闭眼笑单独拟合眼线弧度；核对微笑与撇嘴组合。 |
| `step95_legacy-verify` | 验收全部绑定（含吐舌），写 `validation.json` 并补齐缺失的面捕映射。加载画稿时重测双眼接触、视线、闭口和笑眼弧度，保存整脸对照。 |

每个制作步骤先继承上一步的累计快照。程序记录继承版本，并用任务工具的同一写入策略检查落盘文件。上游变化时，将本步骤兼容的姿势重新合入最新快照。若同一个目标存在冲突，错误会指出对应姿势或图层。

步骤依赖与交付文件声明在 `run.ts` 的 `stepSpecs` 中，`runSection` 据此检查交付并在重跑时保留有效步骤。

## 运行

```sh
pnpm facial-rig --name my-character --dir /绝对路径/运行根目录
pnpm facial-rig --name my-character --dir /绝对路径/运行根目录 --step step92_legacy-eyes
pnpm facial-rig --name my-character --from-step step04_brows --to-step step94_legacy-smile
pnpm facial-rig --name my-character --mouth-rest 0.5
pnpm facial-rig --name my-character --step step92_legacy-eyes --resume
pnpm facial-rig --name my-character --step step92_legacy-eyes --retry
pnpm facial-rig --name my-character --step step92_legacy-eyes --to-eye-round initial
pnpm facial-rig --name my-character --dry-run
```

`--krita` 指向 Krita 可执行文件；未传时沿用全局设置或环境配置。`--knowledge` 可替换先验知识目录。任务需要先完成头部九轴或身体九轴的单轴模型；两处都有 v3 快照时优先继承身体九轴（包含头部）。

原画嘴部有开口时，用 `--mouth-rest` 指定原画对应的中性键。准备阶段保留原画默认值，同时为闭口和张口各保留三种嘴形，并为中性开度的两端嘴形建立关键形。省略该选项时沿用已有记录，新的闭口模型默认使用 0。

再次运行会沿用制作会话及眼部轮次。`--resume` 用新会话继续已有轮次，当前草稿与已验收关键形同时保留。`--retry` 归档指定步骤的草稿并从其前置交付重做。

`--to-eye-round` 在指定眼部轮次后停下。第一轮 `initial` 只制作左眼，`right`做到右眼，`gaze` 完成全部眼部轮次。中途停下时可以先看画面，再继续眼部制作。

## 验收

`step95_legacy-verify` 与每个制作步骤的交付检查使用同一套规则：

- 参数范围与默认值未被改写。
- 保留原有绑定、轴和关键形映射。仅本轮的开合轴可细分，笑眼修正使用预定义的组合键。没有候选图层时不开放其他部位。
- 每条绑定所需的作者姿势都有可测量的顶点位移。制作时按同裁切对照观察闭合线、视线边缘、眉弧、口腔与牙舌以及笑眼叠加，程序在 `validation.json` 记录几何检查结果。
- 存在原舌时，`step03_mouth` 检查吐舌姿势同时具备原舌与外舌的同源几何、互补显隐，闭口时完全收回，伸舌时两层位置一致；缺少原舌时记录 `TONGUE_ASSET_MISSING` 警告并保持其他五官可用。
- `view_rig` 在同一裁切下对照表情姿势与连续过渡。各轮使用通用的结构和关键形编辑工具。
- 视线复核与最终验收通过隐藏高光前后的渲染差值检查两侧相对可见量。
- 内部验收仍保留本轮接触诊断和 `observations` 中的固定取景图，返修沿用当前会话。

工作台按普通 Cubism v3 快照读取本 section 的步骤目录，参数滑杆直接对应上表。

开合过渡保留已制作的中性形和眼线粗细。闭眼笑的组合键根据开度调整，眼角与睫毛连续贴合。

眉角检查比较相邻区段相对默认姿势的位移变化。闭口使用上唇深色笔画的加权中心线，关闭口腔与牙舌。有明显浅色混边时，闭口关键形对上唇使用乘色，张口恢复原色。

口型对照关注微张到中性开度之间舌头与下牙的显隐，保住原画中性姿势。

整脸对照另含四组斜向姿势，同时改变头部 XYZ、视线、眼睛开度和嘴形，用于核对遮挡和透视。整脸对照需要查看图像，几何检查结果单独记录在验收报告中。

笑眼制作和总验收在正脸与左右转头 30° 下分别固定视线，对照全开时笑意 0 和 1。按虹膜的裁切关系配对眼白，比较变形后的包围盒中心点相对位移。超过原眼白高度的 7% 且大于 1.5 px 时报告 `SMILE_GAZE_DRIFT`。该检查不要求原画虹膜居中，实际遮挡仍需查看整脸对照。

总验收保留已有 VTube 输出设置。缺省使用左右眼开合、左眼视线、左右眉高、嘴开合与微笑输入，微笑同时驱动嘴形正向和双侧笑眼。眉角、眉弧和负向嘴形可通过表情参数控制。

闭眼笑对照关注睫毛弧线、眼白遮挡和下睫毛接触。

## Cubism 导出

Cubism 导出会把 v3 绑定采样成 ArtMesh 关键形：

- 正式导出采用已通过 `step95_legacy-verify` 且继承版本仍匹配的五官快照；旧六步工程只通过显式兼容入口读取，不自动补写新步骤完成标记。工作台可逐步骤预览。
- 眼开合默认值为 1，按普通参数轴采样，会与头部角度组合。
- 视线、眉形、笑眼等单轴 blend 且默认值为 0 的参数导出为 BlendShape。
- 嘴部 `ParamMouthOpenY × ParamMouthForm` 是多轴 blend，导出时保留二维关键形网格。采样覆盖参数区间端点，避免运行时超出关键形范围后隐藏网格。
- 模型包含对应参数时，`.model3.json` 自动写入 `EyeBlink` 与 `LipSync` 分组。

导出后需在 Cubism Editor 与运行时分别核对侧脸闭眼、刘海下挑眉、自然闭嘴到微笑张嘴。
