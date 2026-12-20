编辑参数定义和参数到关键形的绑定。传入最新 `revision` 和按顺序执行的 `operations` 提交修改。成功返回新 `revision`、已执行的 `applied` 以及受影响绑定的紧凑摘要 `bindings`（`id`、`source`、`mode`、`axes`、`shape`、可选 `constraints`、`keyforms`），失败返回 `success: false` 和错误原因。

- `set_parameter` 编辑标准参数或当前快照已有的参数；新自定义 ID 须先用 `create_parameter` 创建，可在同一批操作中接着绑定。`description` 建议说明用途、正反方向和静止状态。缩小范围时在同批操作中同步调整越界键。
- `set_binding` 定义或更新绑定（建议一个形变应用使用独立 `source` 文件）。首次绑定标准参数时自动采用其默认定义。`axes` 有 2 条及以上参数即多轴连级网格；`blend` 模式下可用 `baseKeyIndex` 指定相对基准槽位，并用 `constraints` 门控整条绑定的影响权重。
- 每条轴的 `outOfRange` 默认为 `disable`（参数超出该轴键区间时停用整条绑定：`primary` 下隐藏绑定目标以对齐 Cubism 原生、`blend` 下不叠加增量；常规连续形变需在区间外保持端点形态并可见时显式设 `clamp`），`interpolation` 默认为 `linear`（离散切换设 `step`）。`keyforms` 按轴顺序以零基索引指向姿势名（如 `"2,1"` 表示第一轴第 3 键与第二轴第 2 键相交）；沿用姿势名保留网格，新本地姿势名创建空姿势。过渡中出现折角或体积变化时，可插入中间键再单独塑形。
- `insert_key` 从当前插值创建可独立编辑的关键形，多轴时沿该轴补齐整行或整列，其他绑定键位保持原样。`move_key` 移动整行或整列的键值并保留姿势，键序须递增。`remove_key` 删除对应行列，每轴至少留一键。重排键序或更换显式基准时，用 `set_binding` 提交完整新表并保留需复用的姿势名。
- `remove_binding` 解除绑定；修改或移除绑定会自动清理失去所有引用的本地姿势。`remove_parameter` 删除已解除绑定、物理、表情和面捕引用的自定义参数（内置标准参数不可删除）。
