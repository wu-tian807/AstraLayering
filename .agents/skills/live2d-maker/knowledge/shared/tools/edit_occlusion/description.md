修改人物或衣服绘制阶段的深度表，目标分别是任务根目录的 `occlusion.json` 和 `clothing-occlusion.json`。传入完整 `layers` 数组，保留未调整的部件。每个现有终止 ID 恰好一行，填写 `id`、`note`、`check` 以及互斥的 `level` 或 `levels`。

深度值非负、全表唯一，越大越靠前，允许小数。单深度用 `level`。多深度用 `levels` 列出至少两个 `{level, region}`，写清各区域的范围与分界。`check` 使用 `{passed: true, note}`，多深度可附 `regions: [{level, note}]` 记录对应区域的检查依据。

沿用上游 `sourceHash`，按 v3、`back-to-front` 保存。校验表结构、分组覆盖与 SVG 引用失败时保留原文件。返回分组和深度表路径、终止 ID 列表及深度区域总数。若仅预览生成失败，深度修改仍保存并返回 `previewWarning`。
