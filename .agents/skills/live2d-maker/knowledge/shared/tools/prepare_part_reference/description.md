用终止部件的完整 `part_id` 读取人物或衣服的正式三态 SVG 和参考图。按路径的 `data-region` 与继承变换定位原画布区域。在绝对目录 `output_dir` 下生成两张长边 1024 像素的图，部件等比居中，长边约占 85%。

- `referencePath` 指向 `reference.png`。保留区沿用参考颜色和透明度，待补区填中性灰，部件外透明。
- `controlPath` 指向 `control.png`。红色为保留区，黄色为待补区，绿色为透明区。

返回 `canvas` 为生成图宽高。`crop` 是原画布上的部件范围，`placement` 是生成图上的对应位置，均以 `[x,y,width,height]` 表示像素。按这两个范围等比配准即可还原原画布上的位置。
