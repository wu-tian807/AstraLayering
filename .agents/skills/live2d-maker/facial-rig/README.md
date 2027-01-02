# 五官绑定

`--live` 接续[身体九轴](../body-nine-axis/README.md)的头身面捕映射，制作五官参数、眼部物理、面捕映射与基础表情。Step09 交付后进入[默认动画](../default-motion/README.md)。独立运行也可从[头部九轴](../nine-axis/README.md)接续。素材来自最新 KRA，绑定沿用原生图层 UUID 与上游累计快照。默认姿态还原原画。五官随父级继承头部透视。共同决定局部形状的轴可以放在同一张普通表中，独立增量使用 BlendShape。

优先使用包含头部的已完成身体模型，或从头部模型接续。在任务根原地更新 `character.kra`、`shadows.json`、模型表与关键形。

画稿步骤开始和验收时按当前 KRA 刷新 `facial_parts_manifest.json`。`audit.complete` 表示基础部件是否齐全。`audit.emptyMasks` 列出正在遮住眼内或口内候选画层的全透明组蒙版，`affected` 对应候选画层的 UUID。只报告实际读到的空蒙版，由 Agent 判断是否影响开合。

## 参数

标准五官参数统一登记在 [shared/deformer/parameter-catalog.js](../shared/deformer/parameter-catalog.js) 的 `FACE_PARAM_GROUPS` 中。制作 Agent 根据原画自主选择静息点、范围、关键点布局与绑定关系。

| 部位 | 常用标准参数 | 说明 |
| --- | --- | --- |
| 嘴 | `ParamMouthOpenY`、`ParamMouthForm`（及扩展嘴部参数） | 按原画开口度与嘴形自主定位默认静息点，构建二维嘴形矩阵 |
| 眉 | `ParamBrowLY` / `RY`、`ParamBrowLAngle` / `RAngle`、`ParamBrowLForm` / `RForm` | 左右眉高度、角度、形状独立叠加 |
| 眼开合与笑眼 | `ParamEyeLOpen` / `ROpen`、`ParamEyeLSmile` / `RSmile` | 按原画眼型在二维 `(Open, Smile)` 平面自由定位默认点，支持惊讶睁大与弯月笑眼翻转 |
| 视线 | `ParamEyeBallX`、`ParamEyeBallY` | `-1 ~ 1` 二维视线与眼珠子层微视差 |

## 步骤

| 步骤 | 内容 |
| --- | --- |
| `step01_artwork` | 更新 KRA 与阴影表，审计五官结构、按需补绘缺失部件、拆分合并的大睫毛并同步开口蒙版，校验新建可见图层均已挂回上游父变形器。 |
| `step02_clean-overlays` | 在 KRA 中隐藏非基础表情图案（整眼替换表情眼、外舌头、独立脸红/泪滴/汗滴/符号等），保留常规五官与眼内细节。 |
| `step03_mouth` | 嘴部绑定，完成二维嘴形、唇线、口腔与牙舌/虎牙形变。 |
| `step04_brows` | 左右眉绑定，完成高度、角度与形状形变。 |
| `step05_eye-detail` | 眼部晶体精修与细节分层（保持原画瞳色画风、分辨率对齐、新建层挂回同侧父变形器），为下游眼部几何与物理提供分层载体。 |
| `step06_eyes` | 随绑定交付 `character.kra`，保留左右眼分组与蒙版。三轮眼部基础几何绑定：`initial`（原画二维定位与睁闭弧线）→ `smile`（笑眼二维）→ `gaze`（视线二维与分层微视差）。 |
| `step07_eye-physics` | 眼部果冻与光效物理：基于眼部与头部输入制作上眼睑/真睫毛回弹、眼内晶体液体弹性与高光/星芒 `opacity` 明灭。 |
| `step08_facial-vtube` | 五官面捕映射：保留上游头身映射与模型几何/物理，为可控五官参数校准 VTube Studio `vtube.json` 映射。 |
| `step09_expressions` | 基础表情预设：继承五官几何、物理与面捕映射，基于现有可控五官参数制作 12 组标准基础情绪 `.exp3.json` 预设，支持下游增量扩充。 |

[步骤调度](run.ts) 按轮次在[模型校验](../nine-axis/kra-source.md#校验与预览)后核对本轮目标。例如画稿补全时检查新增可见画层是否挂回父变形器，表情轮检查 `expressions.json`。步骤按[交付清单](../shared/model-deliveries.ts)汇总模型表和引用文件。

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

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)

## Cubism 导出与工作台

在 Studio「表情」页先单选预览，再多选叠加。切换到「模型参数」改变转头角度，检查表情与姿态的叠加效果。

- Studio 通过执行记录读取选中版本的模型、KRA 和投影。已完成步骤按提交定位，当前草稿随保存更新。
- [混合导出](../../../../docs/cubism-export.md#模型快照)尽量保留变形器及其普通关键形，独立增量保留 BlendShape 语义。运行包按已有标准参数在 `.model3.json` 中写入 `EyeBlink` 与 `LipSync` 分组。
