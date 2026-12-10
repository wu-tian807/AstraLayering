从一个透明 PNG（`image`，含本轮原生生图正式返回的透明 PNG 路径）或原画图层（`layerUuid`）提取二值透明轮廓，返回闭合 SVG 路径、外接边界及子路径、顶点数量。图层按原生像素对齐，以 alpha ≥ 128 为内部，保留像素边缘。PNG 使用画布内的 `alignment: {x,y,scale}`，省略时等比居中，`simplifyPx` 默认 0.75，设为 0 保留像素边缘。轮廓支持孔洞。

`space: canvas` 使用原画画布（无原画时用 `reference` 或输入图尺寸）。`space: view` 使用原画坐标中的裁剪边界 `bounds: [left,top,right,bottom]` 或步骤默认裁剪，返回以裁剪左上角为原点的路径。`reference` 可提供目标图片尺寸。`outputSvg` 可保存到当前步骤目录，供预览和编辑。
