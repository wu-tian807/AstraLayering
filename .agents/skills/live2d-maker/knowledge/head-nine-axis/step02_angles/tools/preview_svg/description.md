提供 SVG 独显与 `mode=edge` 边缘叠加检查。SVG 的 `width`/`height` 与 `viewBox` 对应本步特写画布（`box.size`），使用闭合纯色色块（`stroke="none"`）；`edge` 提取填色的红色外缘，不用描边线代替轮廓。

`mode=edge` 或 `mode=blend` 须通过 `reference` 传入同尺寸、同坐标的参考 PNG（如 `videos/upper-body.png` 或本步从视频抽出的规范化帧）；与画布同尺寸且省略 `referenceRegion`/`referenceOffset` 时直接按 1:1 原画布坐标叠加。

可先用 `mode=edge` 看整图，再用 `crop=[u,v,width,height]` 与 `scale=4..8` 局部放大核对可靠可见脸缘（`crop` 使用特写像素坐标，只放大不改参考位置）。输入 SVG 与参考图均不修改，返回预览图与 `savedPath`。
