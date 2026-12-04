从已保存的 KRA 按 UUID 读取图层，应用当前身体九轴模型并返回渲染图。若上游存在已完成的头部九轴模型，默认同时渲染整头并通过 `head_mount` 随身体运动，方便检查头颈、肩领、腋下、腰带与底边衔接。

参数说明：
- `x`/`y`/`z`：身体九轴参数（`ParamBodyAngleX/Y/Z`），默认 0。
- `head`：可选 `{x,y,z}`，同时指定头部九轴角度以检验头身联动效果；`showHead:false` 可隐藏头部单独看身体。
- `coupleHead`：可选布尔值（默认 `false`）。开启后按模型保存的显式绑定参数 `headCoupling`（以及存在时的 `secondaryCoupling`）与上游头部九轴实际参数范围自动联动头身，与工作台 Studio 预览使用同一套求值规则：
  - 帧中只传 `head`（省略身体轴）时，由头部角度按 `headCoupling.gain` 驱动已制作的身体对应轴，直接预览真实头身映射效果；
  - 帧中只传身体 `x`/`y`/`z`（省略 `head`）时，将身体 `(x,y,z)/10` 同号映射为对应头部角度（如 `BX=+10` 配头右转满程），便于检视身体满行程与正/反绑视觉效果；
  - 若模型带有 `secondaryCoupling`（且未关闭 `secondaryCoupling: false`），会自动叠加单向次级联动：`Head X/Y → Head Z → Body Z` 与 `Body X → Body Z`（单调 Z 轴不会反向改变 X/Y）。
- `secondaryCoupling`：可选布尔值，仅在 `coupleHead: true` 时生效（默认 `true`）。设为 `false` 可关闭次级随动，仅检视主轴 1:1 头身映射。
- `showRig`：可选布尔值，在当前 `(x,y,z)` 姿态上叠加绘制骨盆、脊柱、整头接点、双腿骨架与锁地线。
- `frames`：最多 16 个 `{x?,y?,z?,head?}` 姿态，一次渲染并输出带标签的多帧联系表拼图（不能与顶层 `x`/`y`/`z`/`head` 同用）。
- `level`：`body`（仅脖子＋素体＋配饰）或 `full`（完整身体＋衣物，默认 `full`）。
- `crop:[x,y,width,height]`：原画布坐标裁切框，默认完整身体视框；`scale` 范围 `0.25..8`。
- `only` / `hidden`：按部件或组级 Warp ID 过滤显示（Warp 自动展开到全部后代）；`masks` 高亮显示蒙版。
- `grid`：叠加绘制指定部件或 Warp 的控制网格，并返回变形后的画布坐标 `points`（行优先，索引 `row*(cols+1)+col`）及父级下的 `localPoints`。
