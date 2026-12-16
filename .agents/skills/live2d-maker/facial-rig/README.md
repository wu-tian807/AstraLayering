# 五官绑定

在已完成的头部九轴或身体九轴上追加可独立控制的五官参数。素材来自最新 KRA，绑定沿用原生图层 UUID 与上游累计快照。默认姿态还原原画；转头时五官继承头部透视，嘴形、眉形、眨眼、笑眼与视线在局部以 `blend` 叠加。

本 section 从正式 Cubism v3 九轴快照继承画稿与绑定，优先选包含头部的身体九轴。准备阶段记录输入内容版本、原生 KRA 路径与候选部件清单 `facial_parts_manifest.json`。

## 参数

标准五官参数统一登记在 [shared/deformer/parameter-catalog.js](../shared/deformer/parameter-catalog.js) 的 `FACE_PARAM_GROUPS` 中。各绑定步骤按各自允许的参数范围，由制作 Agent 通过 `edit_parameter` 自主配置默认静息点、范围、关键点布局与绑定关系：

| 部位 | 常用标准参数 | 说明 |
| --- | --- | --- |
| 嘴 | `ParamMouthOpenY`、`ParamMouthForm`（及扩展嘴部参数） | 按原画开口度与嘴形自主定位默认静息点，构建二维嘴形矩阵 |
| 眉 | `ParamBrowLY` / `RY`、`ParamBrowLAngle` / `RAngle`、`ParamBrowLForm` / `RForm` | 左右眉高度、角度、形状独立叠加 |
| 眼开合与笑眼 | `ParamEyeLOpen` / `ROpen`、`ParamEyeLSmile` / `RSmile` | 按原画眼型在二维 `(Open, Smile)` 平面自由定位默认点，支持惊讶睁大与弯月笑眼翻转 |
| 视线 | `ParamEyeBallX`、`ParamEyeBallY` | `-1 ~ 1` 二维视线与眼珠子层微视差 |

## 步骤

| 步骤 | 内容 |
| --- | --- |
| `step01_artwork` | 复制上游 KRA 与阴影表，审计五官结构、按需补绘缺失部件、拆分合并的大睫毛并同步开口蒙版，校验新建可见图层均已挂回上游父变形器。 |
| `step02_clean-overlays` | 在 KRA 中隐藏非基础表情图案（整眼替换表情眼、外舌头、独立脸红/泪滴/汗滴/符号等），保留常规五官与眼内细节。 |
| `step03_mouth` | 嘴部绑定，完成二维嘴形、唇线、口腔与牙舌/虎牙形变。 |
| `step04_brows` | 左右眉绑定，完成高度、角度与形状形变。 |
| `step05_eye-detail` | 眼部晶体精修与细节分层（保持原画瞳色画风、分辨率对齐、新建层挂回同侧父变形器），为下游眼部几何与物理提供分层载体。 |
| `step06_eyes` | 三轮眼部基础几何绑定：`initial`（原画二维定位与睁闭弧线）→ `smile`（笑眼二维）→ `gaze`（视线二维与分层微视差）。 |
| `step07_eye-physics` | 眼部果冻与光效物理：基于眼部与头部输入制作上眼睑/真睫毛回弹、眼内晶体液体弹性与高光/星芒 `opacity` 明灭。 |
| `step08_facial-vtube` | 五官面捕映射：保留上游头身映射与模型几何/物理，为可控五官参数校准 VTube Studio `vtube.json` 映射。 |
| `step09_expressions` | 基础表情预设：继承五官几何、物理与面捕映射，基于现有可控五官参数制作 12 组标准基础情绪 `.exp3.json` 预设，支持下游增量扩充。 |

*(旧版 `step91_legacy-preparation`、`step92_legacy-eyes`、`step94_legacy-smile`、`step95_legacy-verify` 仅作历史兼容保留。)*

每个步骤先通过 [snapshot-chain.ts](../shared/deformer/snapshot-chain.ts) 继承直接上游的累计快照；上游画稿更新（如 `step01_artwork`、`step02_clean-overlays`、`step05_eye-detail`）会同步作为下游 KRA 与阴影来源。

步骤依赖与交付文件声明在 `run.ts` 的 `stepSpecs` 中，`runSection` 据此检查交付并在重跑时保留有效步骤。

## 运行

```sh
pnpm facial-rig --name my-character --dir /绝对路径/运行根目录
pnpm facial-rig --name my-character --dir /绝对路径/运行根目录 --step step06_eyes
pnpm facial-rig --name my-character --from-step step03_mouth --to-step step06_eyes
pnpm facial-rig --name my-character --step step06_eyes --resume
pnpm facial-rig --name my-character --step step06_eyes --retry
pnpm facial-rig --name my-character --step step06_eyes --to-eye-round smile
pnpm facial-rig --name my-character --dry-run
```

`--krita` 指向 Krita 可执行文件；未传时沿用全局设置或环境配置。`--knowledge` 可替换先验知识目录。

再次运行会沿用制作会话及眼部轮次。`--resume` 用新会话继续已有轮次，保留当前草稿与已验收关键形。`--retry` 归档指定步骤草稿并从其前置交付重做。`--to-eye-round` 可在 `step06_eyes` 的指定轮次（`initial` / `smile` / `gaze`）后停下核验。

## Cubism 导出与工作台

- 工作台按普通 Cubism v3 快照读取各步骤目录，自动解析该步骤对应的最新 KRA 与 `shadows.json`。
- 导出时会把单轴与二维 `blend` 绑定采样为 ArtMesh 关键形，模型包含对应参数时在 `.model3.json` 中自动写入 `EyeBlink` 与 `LipSync` 分组。
