按 `part_id` 读取上游三态 SVG（`parts/<part_id>.svg`）与参考图，在绝对目录 `output_dir` 下直接生成 `reference.png` 和 `control.png`，供 `imagegen` 生成或重绘该终止部件。

`reference.png` 在可见保留区保留原图颜色与透明度，在待补全区填充中性灰，部件外透明；`control.png` 以红色标可见区、黄色标待补区、绿色标应透明区。两张图长边均为 1024 像素，部件等比居中约占 85%。

按 `referencePath`、`controlPath` 顺序交给 `imagegen`（透明背景、自动画幅）。返回 `canvas` 为参考图宽高，`crop` 与 `placement` 分别为部件在原图与参考图中的 `[x, y, width, height]`，用于等比配准。
