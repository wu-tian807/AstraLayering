提供 SVG 独显与 `mode=edge` 边缘叠加检查。SVG 的 `width`/`height` 与 `viewBox` 对应本步特写画布（`box.size`），使用闭合纯色色块（`stroke="none"`）；`edge` 提取填色的红色外缘，不用描边线代替轮廓。

省略 `reference` 时自动绑定本轮 `step02_frames` 参考帧。也可传入同尺寸、同坐标的参考 PNG；尺寸不同会拒绝，本步不开放 `referenceRegion` / `referenceOffset`。

可先用 `mode=edge` 看整图，再用 `crop=[u,v,width,height]` 与 `scale=4..8` 局部放大核对可靠可见脸缘（`crop` 使用特写像素坐标，只放大不改参考位置）。输入 SVG 与参考图均不修改，返回预览图与 `savedPath`。
