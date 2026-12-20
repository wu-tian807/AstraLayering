渲染本地 SVG，返回预览图和查看范围。传 path，按本次提供的 mode 选择视图。svg 白底独显便于检查轮廓、孔洞与保留/补全分区，edge 用红线（preserve）与橙线（regenerate）直接对照底图线稿，blend 半透明叠加绑定参考图便于检查全遮挡件与大块邻接。核对指定草稿时用它的实际路径，工具会登记当前版本与视图。若本步绑定父轮廓，还会返回范围检查，越界位置按原图像素报告。

局部放大用 crop=[x,y,width,height] 和 scale=1..8。crop 是原画布上的查看窗口，省略时使用默认范围。查看手指、饰品、眼内结构等小部件（选框宽高小于 400 像素）时配合 scale=2..4 放大观察 edge 边线贴合度。预览保持 SVG 文件和坐标不变。

需要换底图时传入 reference。当参考图与画布同尺寸且未传 referenceRegion/referenceOffset 时，保持 1:1 原画布坐标直接叠加；若参考图尺寸不同或提供了 referenceRegion/referenceOffset，工具将选区等比居中对齐到 SVG 可见包围框，返回倍率与位置（referenceRegion 在生成图自身坐标中框选部件，默认整图；referenceOffset=[dx,dy] 按原图像素微调，向右向下为正，各轴不超过部件宽高的 10%）。对齐后仍可用 crop 放大。对照不同姿态时选可比较的局部，核对默认底图位置时省略参考参数。
