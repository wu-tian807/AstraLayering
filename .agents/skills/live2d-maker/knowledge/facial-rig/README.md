# 五官绑定先验

每个制作步骤一份提示词，工具与上游九轴共用 `inspect_rig`、`edit_deformer`、`edit_form`、`view_rig`、`view_bitmap`。

提示词只写工作流目标、素材判断和验收动作；工具字段与调用语法统一由 `knowledge/shared/tools/*/description.md` 提供。上游变形器节点不假设固定 ID，一律按 `facial_parts_manifest.json` 的父级字段与 `inspect_rig` 确认。

| 目录 | 内容 |
| --- | --- |
| `step02_eyes` | 左眼闭合、右眼闭合、视线三个可接续轮次。每轮先定位局部，再用同裁切组检查。 |
| `step03_brows` | 眉高度、角度、形状的分工与刘海遮挡检查。 |
| `step04_mouth` | 唇线窄带、牙齿/舌头/口腔语义、开合 × 形状六形。 |
| `step05_smile` | 笑眼的下眼睑与眼角处理，以及与闭眼、视线的组合。 |

默认参数对应原画，步骤不得改写。遇到缺眼白、上唇残留白牙等素材缺陷时，在 `notes.md` 记录后返回错误结果中止，不用形变掩盖。

`step01_preparation` 与 `step06_verify` 由程序完成，不需要提示词。
