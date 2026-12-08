读取并标定身体骨架与图层归属（只写 `rig.json`，身体 Y 轴与腿部内扣求解请使用 `solve_body_y`）。参数和结果均使用源 KRA 的画布像素坐标，X 向右、Y 向下，左右腿的标点与图层归属使用同一套 left/right 标记。

- 不传参数时返回 `revision`、图层部件列表、`unassigned`（待显式归属的图层）、已有 `rig` 或自动初猜（`suggested` 为 `true`）。标准素体部件、投影投射源和 KRA 同组透明度继承层自动解析归属；衣服、饰品及自由命名图层不按名称猜测，须在 `rig.assignments` 中显式指定后才能进入求解。
- 写入须带最新 `revision`。`rig` 包含 `framing`、`pelvis`、`chest`、`neckBase`、`headPivot`；全身须标定两条腿的 `hip`、`knee`、`ankle`、`contact`（中性膝盖默认沿髋踝连线，不外撑），`arms` 可选。
- `assignments` 是以部件 `id` 或 `partId` 为键的字典，值为 `{region, depth?}`，同一层优先采用 `id`。`region` 支持 `upper_body`、`pelvis`、`legs`（跨双腿共享）、`leg_left`、`leg_right`、`arm_left`、`arm_right`、`skirt`、`neck`、`head_mount`；`depth` 支持 `front` / `mid` / `back` 或像素深度。
