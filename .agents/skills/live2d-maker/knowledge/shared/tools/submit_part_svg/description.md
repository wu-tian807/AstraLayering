按待办 `groupId` 发布当前草稿。人物保存到任务根目录的 `parts/character/<id>.svg`，衣服保存到 `parts/clothing/<id>.svg`。SVG 须沿用画布尺寸和 viewBox，容器带有 id，`data-group-path` 仅指向本组，且有可见的矢量填色。`hiddenInReference=true` 的部件全为补全，不能带保留路径或 PNG。

默认检查子件是否落在直属父轮廓内。越界时保留草稿，返回原画布像素范围 `outsideBox`，格式为 `[x,y,width,height]`。确认伸出部分属于本件时，首次提交即可传 `outOfParent=true`，只在本件正式 SVG 的根元素写入 `data-out-of-parent="true"`。省略或传 `false` 时按父轮廓检查，不沿用草稿里的标记。

`reuseExtraction=true` 时核对本组提取图与追踪稿指纹和配准记录。提取图须已追踪，最终稿无可见补全区，保留区未扩出提取范围。只擦除杂点时按最终保留区裁净。PNG 按已配准坐标对齐到原画布比例，不放大。省略该选项或传 `false` 会清理旧的同名正式 PNG。

工具先处理 PNG，再发布 SVG。返回 `path`、`reuseExtraction`、可选的 `reuseImagePath` 和本批剩余待办 `remaining`。
