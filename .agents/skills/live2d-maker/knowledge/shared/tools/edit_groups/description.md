修改人物或衣服绘制 Step01 的完整分组树。任务根目录中的目标文件分别为 `groups.json` 和 `clothing-groups.json`。传入 `groups` 数组，每个节点带完整 `id` 和直属子节点数组 `groups`。路径层级须与父子关系一致。`kind: "part"` 不能含子节点，无子节点的组也按终止部件处理。

保留未调整的节点、顺序及其 `kind`、`name`、`note`、`metadata`、`splitReason` 和布尔标记 `hiddenInReference`、`outOfParent`。无需传入运行进度。每个终止 ID 须已有对应的非空 SVG。终止 ID 集合改变时，同次提供完整 `layers`，每行含 `id`、`note`、`check` 以及互斥的 `level` 或 `levels`。ID 集合不变时可沿用已有深度表。

校验分组、深度覆盖和 SVG 引用后保存，校验失败保留原文件。返回两个文件的路径、终止 ID 列表和深度区域总数。若仅预览生成失败，结构修改仍保存并返回 `previewWarning`。
