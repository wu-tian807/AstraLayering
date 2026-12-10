# 五官绑定

在已完成的头部九轴上追加可独立控制的眼、眉、嘴参数。素材仍来自同一份 KRA，绑定沿用原生图层 UUID 与上游累计快照。默认姿态还原原画；转头时五官继承头部透视，眨眼、视线、眉形和口型在局部叠加。

> **与九轴的关系**：本 section 不复制画稿，也不重做头部透视。它读取 `nine-axis` 中已完成且包含 Cubism v3 快照的步骤，把五官参数和空绑定追加到累计快照。上游 binding、form、参数与物理保持原样。

## 参数

首版 10 个参数，第二阶段补齐笑眼与眉形，共 14 个：

| 部位 | 参数 | 范围 |
| --- | --- | --- |
| 眼 | `ParamEyeLOpen`、`ParamEyeROpen` | 0–1，默认 1 |
| 眼 | `ParamEyeBallX`、`ParamEyeBallY` | -1–1，默认 0 |
| 眉 | `ParamBrowLY`、`ParamBrowRY` | -1–1，默认 0 |
| 眉 | `ParamBrowLAngle`、`ParamBrowRAngle` | -1–1，默认 0 |
| 眉 | `ParamBrowLForm`、`ParamBrowRForm` | -1–1，默认 0 |
| 嘴 | `ParamMouthOpenY` | 0–1，默认 0 |
| 嘴 | `ParamMouthForm` | -1–1，默认 0 |
| 笑眼 | `ParamEyeLSmile`、`ParamEyeRSmile` | 0–1，默认 0 |

参数与绑定契约固定在 [shared/facial-rig.ts](../shared/facial-rig.ts)。所有绑定都是 `blend`：上游 `headXY` 等主绑定继续决定五官随头部的位置，五官姿势只追加偏移。每个参数只由一条绑定驱动，避免同一通道被两个主绑定争用。

## 步骤

| 步骤 | 内容 |
| --- | --- |
| `step01_preparation` | 读取上游累计快照，写入 14 个参数、空绑定和空姿势组；输出 `source.json` 与 `facial_parts_manifest.json`（候选图层 UUID、路径、左右猜测）。 |
| `step02_eyes` | 左右眼开合、视线 X/Y。闭眼、四个视线极限都必须是完整几何形变。 |
| `step03_brows` | 左右眉高度、角度、形状。三条绑定共享图层，按偏移叠加。 |
| `step04_mouth` | `开合 × 形状` 六形，覆盖闭口/张口的撇、自然、上扬。 |
| `step05_smile` | 左右笑眼，在眼皮控制点上追加下眼睑上抬与外眼角收紧。 |
| `step06_verify` | 验收全部绑定，写 `validation.json`。 |

每个制作步骤先继承上一步的累计快照，再只写自己的 form group。上游 form、binding、参数和物理由写入策略保护。

## 运行

```sh
pnpm facial-rig --name my-character --dir /绝对路径/运行根目录
pnpm facial-rig --name my-character --dir /绝对路径/运行根目录 --step step02_eyes
pnpm facial-rig --name my-character --from-step step03_brows --to-step step05_smile
pnpm facial-rig --name my-character --dry-run
```

`--knowledge` 可替换先验知识目录。任务需要先完成头部九轴的单轴模型；当前旧版九轴迁移期间，可用来源是 `nine-axis/step03_angles/model`。

## 验收

`step06_verify` 与每个制作步骤的交付检查使用同一套规则：

- 参数范围与默认值未被改写。
- 绑定 ID、来源、轴、keyform 与固定契约一致。
- 每条绑定的所有非 `rest` 姿势都存在可测量的顶点位移。
- 嘴部同时记录“微笑张嘴”与“开合＋形状分别叠加”的偏差；该偏差写入 `validation.json` 的 warning，供 Cubism 导出复核。

工作台按普通 Cubism v3 快照读取本 section 的步骤目录，参数滑杆直接对应上表。

## Cubism 导出

Cubism 导出会把 v3 绑定采样成 ArtMesh 关键形：

- 眼开合默认值为 1，按普通参数轴采样，会与头部角度组合。
- 视线、眉形、嘴形的默认值为 0，导出为 BlendShape；多轴嘴部组合按参数分别采样，组合响应可能与工作台略有差异。
- 单网格组合关键形超过 4096 会被阻断。五官绑定只命中被制作的局部承载，不应把整脸网格卷进笛卡尔积。

导出后需在 Cubism Editor 与运行时分别核对侧脸闭眼、刘海下挑眉、自然闭嘴到微笑张嘴。
