编辑参数定义和参数到关键形的绑定。用 `inspect_paramaters` 的 `include: ["parameters", "forms"]` 查看参数、绑定与姿势，按需用 `sources` 筛选关键形组。提交最新 `revision` 和按顺序执行的 `operations` 数组。成功返回新 `revision` 与已执行的 `applied`，失败返回 `success: false` 和错误原因。

- `set_parameter` 用 `parameter` 创建或更新参数，填写 `id`、`min`、`max`、`default`，可选 `name`、`repeat`。让默认值对应原画的静止姿势 `rest`，它可以位于两个端点之间。普通姿势使用当前可写的标准参数。
- `set_binding` 用 `binding` 定义或更新绑定，填写唯一 `id`、关键形组 `source`、`mode`、`axes` 和 `keyforms`。`primary` 表示完整姿势网格，`blend` 表示加算形变，可用 `constraints` 调节影响权重。
- 每条轴用 `parameterId` 指定参数，`keys` 列出实际键值。`keyforms` 按轴顺序用从零开始的索引指向姿势名。例如 `"2,1"` 表示第一轴的第三个键与第二轴的第二个键相交。沿用姿势名会保留网格，新的本地姿势名会创建空姿势。过渡中出现折角或体积变化时，可插入中间键，再用 `edit_form` 塑形。
- `remove_binding` 按 `id` 解除绑定。修改或移除绑定会清理失去所有引用的本地姿势。`remove_parameter` 按 `id` 删除已解除绑定、物理和面捕引用的参数。

制作局部物理输出时，新增独立的非循环参数，名称以 `Param` 开头，后接字母、数字或下划线，避开标准和上游参数名。用 `edit_physics` 的 `{"action":"inspect"}` 查询本地关键形组，将返回的 `source` 原样填入 `binding.source`，`mode` 选 `blend`。可先试画再接入摆链。多个通道可叠加到同一图层，在静止姿势附近加键可以分别塑造微动和大幅摆动。
