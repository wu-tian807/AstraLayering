从已保存的 KRA 按 UUID 读取图层，应用当前身体九轴模型并返回渲染图。若上游存在已完成的头部九轴模型，默认同时渲染整头并通过 `head_mount` 随身体位移、旋转与等比缩放，方便检查前倾迫近与头身叠加时的头颈、下巴阴影、肩领、双臂、腰带与底边衔接。

参数说明：
- `x`/`y`/`z`：身体九轴参数（`ParamBodyAngleX/Y/Z`），默认 0。
- `lean`：独立前后迫近参数（`ParamBodyDistance`，`-10..+10`，默认 0；`+10` 为前倾迫近，`-10` 为轻度后仰）。
- `head`：可选 `{x,y,z}`，同时指定头部九轴角度以检验头身联动与前倾叠加效果；`showHead:false` 可隐藏头部单独看身体。
- `coupleHead`：可选布尔值（默认 `false`）。开启后按模型保存的 `headCoupling` 与 `secondaryCoupling` 联动头身 X/Y/Z，并与当前 `lean` 独立叠加。
- `secondaryCoupling`：可选布尔值，仅在 `coupleHead: true` 时生效（默认 `true`）。
- `showRig`：可选布尔值，在当前 `(x,y,z,lean)` 姿态上叠加绘制骨盆、脊柱、整头接点、双腿骨架与锁地线。
- `frames`：最多 16 个 `{x?,y?,z?,lean?,head?}` 姿态，一次渲染并输出带标签的多帧联系表拼图（不能与顶层 `x`/`y`/`z`/`lean`/`head` 同用）。
- `level`：`body`（仅脖子＋素体＋配饰）或 `full`（完整身体＋衣物，默认 `full`）。
- `crop:[x,y,width,height]`：原画布坐标裁切框，默认完整身体视框；`scale` 范围 `0.25..8`。
- `only` / `hidden`：按部件或组级 Warp ID 过滤显示；`masks` 高亮显示蒙版。
- `grid`：叠加绘制指定部件或 Warp 在当前 `(x,y,z,lean)` 姿态下的控制网格，并返回变形后的画布坐标 `points` 及 `localPoints`。
