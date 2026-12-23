渲染本地 SVG，返回预览图、`savedPath` 与查看范围；不修改输入 SVG 与参考图。SVG 的 `width`/`height` 与 `viewBox` 对应当前步骤画布，轮廓使用闭合填色（不用描边线代替轮廓）。传 `path`，按 `mode` 选择视图：`svg` 白底独显轮廓与孔洞；`edge` 提取填色红色外缘对照底图（三态分区 SVG 另用橙线标待补区）；`blend` 半透明叠加底图。工具会登记当前版本与视图；若步骤绑定父轮廓，还会按画布像素返回越界检查。

局部放大用 `crop=[x,y,width,height]`（当前 SVG 画布像素坐标，省略时使用默认范围）和 `scale=1..8`，在裁剪区内直接放大矢量、不改变对齐位置。细查小部件或关键边缘贴合度时配合 `scale=2..8` 局部放大。

叠加指定底图时传 `reference`（PNG/JPEG/WebP）；步骤未绑定默认底图时，`blend` 与 `edge` 必须显式传入 `reference`。参考图与当前画布同尺寸且未传 `referenceRegion`/`referenceOffset` 时直接按 1:1 画布坐标叠加；尺寸不同或提供选区/偏移时，将 `referenceRegion`（参考图自身像素坐标，默认整图）等比居中对齐到 SVG 可见包围框，并返回倍率与位置（`referenceOffset=[dx,dy]` 按画布像素微调，向右向下为正，各轴不超过 SVG 可见宽高的 10%）。对齐后仍可用 `crop` 放大查看。
