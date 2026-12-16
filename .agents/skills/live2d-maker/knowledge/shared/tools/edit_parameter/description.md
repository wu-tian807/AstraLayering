编辑参数定义和参数到关键形的绑定。用 `inspect_paramaters` 的 `include: ["parameters", "forms"]` 查看参数、绑定与姿势，按需用 `sources` 筛选关键形组。提交最新 `revision` 和按顺序执行的 `operations` 数组。成功返回新 `revision` 与已执行的 `applied`，失败返回 `success: false` 和错误原因。

- `set_parameter` 编辑 `standard` 中的标准参数或当前快照已有的参数。新自定义 ID 先用 `create_parameter` 创建，可在同一批操作中接着绑定。两者的 `parameter` 均填写 `id`、`min`、`max`、`default`，可选 `name`、`repeat`。默认值对应原画的静止姿势 `rest`，可以位于两个端点之间。
- `set_binding` 用 `binding` 定义或更新绑定，填写唯一 `id`、关键形组 `source`、`mode`、`axes` 和 `keyforms`。首次绑定标准参数时自动采用其默认定义。`primary` 表示完整姿势网格，`blend` 表示加算形变，可用 `constraints` 调节影响权重。
- 每条轴用 `parameterId` 指定参数，`keys` 列出实际键值。`keyforms` 按轴顺序用从零开始的索引指向姿势名。例如 `"2,1"` 表示第一轴的第三个键与第二轴的第二个键相交。沿用姿势名会保留网格，新的本地姿势名会创建空姿势。过渡中出现折角或体积变化时，可插入中间键，再用 `edit_form` 塑形。
- `remove_binding` 按 `id` 解除绑定。修改或移除绑定会清理失去所有引用的本地姿势。`remove_parameter` 按 `id` 删除已解除绑定、物理和面捕引用的参数。
