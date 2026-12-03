从已保存的 KRA 按 UUID 读取图层，应用当前身体九轴模型并返回渲染图。若上游存在已完成的头部九轴模型，默认同时渲染整头并通过 `head_mount` 随身体运动，方便检查头颈、肩领、腋下、腰带与底边衔接。

参数说明：
- `x`/`y`/`z`：身体九轴参数（`ParamBodyAngleX/Y/Z`），默认 0。
- `head`：可选 `{x,y,z}`，同时指定头部九轴角度以检验头身联动效果；`showHead:false` 可隐藏头部单独看身体。
- `frames`：最多 16 个 `{x?,y?,z?,head?}` 姿态，一次渲染并输出带标签的多帧联系表拼图（不能与顶层 `x`/`y`/`z`/`head` 同用）。
- `level`：`body`（仅脖子＋素体＋配饰）或 `full`（完整身体＋衣物，默认 `full`）。
- `crop:[x,y,width,height]`：原画布坐标裁切框，默认完整身体视框；`scale` 范围 `0.25..8`。
- `only` / `hidden`：按部件或组级 Warp ID 过滤显示（Warp 自动展开到全部后代）；`masks` 高亮显示蒙版。
- `grid`：叠加绘制指定部件或 Warp 的控制网格，并返回变形后的画布坐标 `points`（行优先，索引 `row*(cols+1)+col`）及父级下的 `localPoints`。
