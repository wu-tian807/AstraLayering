按 `part_id` 为该终止部件准备透明底颜色参考和三色控制图。用 `output_dir` 指定绝对目录。每次都生成 `reference.png` 和 `control.png`，即使部件已有通过验证的提取 PNG。

颜色参考保留可见范围内的原图颜色与透明度，待补全区域填中性灰，部件外保持透明。控制图红色表示可见区，黄色表示待补区，绿色表示生成时应透明的区域。参考画幅跟随部件比例，长边为 1024 像素，部件等比居中，最长边约占 85%。

按 `referencePath`、`controlPath` 的顺序把两张图交给 imagegen，使用透明背景和自动画幅，保留原画比例与笔触，补齐黄色对应的灰色范围。返回的 `canvas` 为参考图宽高，`crop`、`placement` 分别为部件在原图及参考图中的 `[x, y, width, height]`，用于等比配准。

该部件另有通过验证的正式 PNG 时，同时返回 `reusedPartPath` 和 `reusedPlacement` 供选择。`reusedPlacement` 是将整张透明 PNG 放回原画布的 `[x, y, width, height]`。
