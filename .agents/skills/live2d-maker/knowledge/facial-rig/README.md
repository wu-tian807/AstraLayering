# 五官绑定先验

每个制作步骤一份提示词，工具与上游九轴共用 `inspect_rig`、`edit_deformer`、`edit_form`、`view_rig`、`view_bitmap`。

| 目录 | 内容 |
| --- | --- |
| `step02_eyes` | 眼皮开合、闭眼中间态、视线四向与眼部裁切。 |
| `step03_brows` | 眉高度、角度、形状的分工与刘海遮挡检查。 |
| `step04_mouth` | 唇线窄带、牙齿/舌头/口腔语义、开合 × 形状六形。 |
| `step05_smile` | 笑眼的下眼睑与眼角处理，以及与闭眼、视线的组合。 |

`step01_preparation` 与 `step06_verify` 由程序完成，不需要提示词。
