编辑身体九轴模型的组级 Warp 层级、图层绑定与关键形（支持在 `step06_body-lean` 中对 `ParamBodyDistance` 的 `lean` 关键形做局部收口微调）。调用 `{}` 返回 revision、作者文件路径、KRA 图层目录、解剖参考线以及全部节点索引（含 `keysLean`）。

`operations` 按顺序批量执行：
- `transform` / `drag` / `points`：在已有 `x`/`y`/`z` 之外支持传入独立 `lean` 参数（`-10..+10`，不支持与非零 `x`/`y`/`z` 同时传入），按画布坐标精修单个部件或 Warp 的前倾/后仰关键形，工具自动反解父级变形。
- `mirror`：除 `x`/`z` 外支持 `axis: "lean"`（可选指定 `lean` 值，省略则镜像全部已制作的非零前倾关键形），按中轴把对称侧部件的前倾微调同步到对侧同一 `lean` 值。
- `create_warp` / `reparent` / `remove_warp` / `interpolation` / `mirror_pair` / `clip` / `add_part`：调整层级并自动保留已有 X/Y/Z 与 `lean` 画布形态。

传 `revision` 可防止并发覆盖；整批通过层级、绑定和防折叠网格校验后才原子保存。图像核对请使用 `view_body_nine_axis`。
