按 `part_id` 读取本件的已通过提取图，或准备透明底颜色参考和三色控制图。返回 `reuseImagePath` 时，按 `reusePlacement` 的原画布 `[x,y,width,height]` 放置整张透明 PNG，`canvas` 为目标画布宽高。

颜色参考保留可见范围内的原图颜色与透明度，仅在待补全区域填充中性灰，部件以外保持透明。控制图红色是可见部分，黄色是待补全部分，绿色是生成时应透明的区域。

用 `output_dir` 指定绝对目录。两张图保存为 `reference.png` 和 `control.png`。画幅跟随部件比例，长边为 1024 像素，部件等比居中，最长边约占 85%。

返回 `referencePath` 和 `controlPath` 时，按该顺序将本件的两张图交给 imagegen，使用透明背景、自动画幅。保留原画位置、比例和笔触，补齐灰色对应的黄色区域，绿色与外侧保持透明。`canvas` 为参考图宽高。`crop` 与 `placement` 分别是部件在原图和参考图上的 `[x,y,width,height]`，用于等比配准。
