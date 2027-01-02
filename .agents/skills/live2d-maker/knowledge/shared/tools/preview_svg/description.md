传入 `path` 渲染本地 SVG，返回预览图、`savedPath` 和查看范围，保留原文件与参考图。SVG 的 `width`、`height` 和 `viewBox` 对应当前步骤画布，轮廓用闭合填色路径表示。`mode` 设为 `svg` 时白底独显轮廓与孔洞，`blend` 半透明叠加底图，`edge` 在底图上用红线标出填色外缘。三态 SVG 的待补区边缘用橙线显示，按路径的 `data-region` 及继承变换定位。当前视图绑定了父轮廓时，另返回原画布像素范围的越界检查 `bounds`。

局部放大用 `crop=[x,y,width,height]`（当前 SVG 画布像素坐标，省略时使用默认范围）和 `scale=1..8`。先裁剪再放大矢量，保持原有对齐。放大后的预览图最多 1600 万像素，PNG 文件最多 10 MiB。超出时缩小选框或降低倍率。

叠加指定底图时传 `reference`（PNG/JPEG/WebP）；步骤未绑定默认底图时，`blend` 与 `edge` 必须显式传入 `reference`。参考图与当前画布同尺寸且未传 `referenceRegion`/`referenceOffset` 时直接按 1:1 画布坐标叠加；尺寸不同或提供选区/偏移时，将 `referenceRegion`（参考图自身像素坐标，默认整图）等比居中对齐到 SVG 可见包围框，并返回倍率与位置（`referenceOffset=[dx,dy]` 按画布像素微调，向右向下为正，各轴不超过 SVG 可见宽高的 10%）。对齐后仍可用 `crop` 放大查看。
