编辑参数定义和参数到关键形的绑定。先用 `inspect_paramaters` 看参数总览或传 `parameterIds` 下钻具体参数/连轴网格，再用最新 `revision` 和按顺序执行的 `operations` 提交修改。成功返回新 `revision`、已执行的 `applied` 以及受影响绑定的紧凑摘要 `bindings`（`id`、`source`、`mode`、`axes`、`shape`、可选 `constraints`、`keyforms`），失败返回 `success: false` 和错误原因。

- `set_parameter` 编辑 `standard` 中的标准参数或当前快照已有的参数。新自定义 ID 先用 `create_parameter` 创建，可在同一批操作中接着绑定。两者的 `parameter` 均填写 `id`、`min`、`max`、`default`，可选 name、description、repeat。description 说明用途、正反方向和静止状态，后续查询可见。范围和默认值按模型设定，缩小范围时在同批操作中同步调整越界键。默认值对应原画的静止姿势 `rest`，可以位于两个端点之间。
- `set_binding` 用 `binding` 定义或更新绑定，填写唯一 `id`、关键形文件名 `source`（自由命名，自动对应并创建 `forms/<source>.json`，建议一个形变应用一个独立文件）、`mode`、`axes` 和 `keyforms`。首次绑定标准参数时自动采用其默认定义。`axes` 有 2 条及以上参数即多轴连级网格；`mode` 中 `primary` 为主姿态基线，`blend` 为相对基准关键形（`baseKeyIndex`，缺省以 `rest` 为基准）的增量叠加，可用 `constraints` 调节整条绑定的影响权重。
- 每条轴用 `parameterId` 指定参数，`keys` 列出实际键值。`keyforms` 按轴顺序用从零开始的索引指向姿势名。例如 `"2,1"` 表示第一轴的第三个键与第二轴的第二个键相交。沿用姿势名会保留网格，新的本地姿势名会创建空姿势。过渡中出现折角或体积变化时，可插入中间键，再用 `edit_form` 塑形。
- insert_key、move_key、remove_key 都用 id 指定绑定，parameterId 指定轴，value 指定实际数值。insert_key 从当前插值创建可独立编辑的关键形，多轴时沿该轴补齐整行或整列。其他绑定的键位保持原样，适合给局部修形单独加键。
- move_key 另填 to，移动整行或整列的键值并保留姿势，键序须递增。remove_key 删除对应行列，每轴至少留一键。若需重排键序或更换显式基准，使用 set_binding 提交完整新表并保留需复用的姿势名。
- `remove_binding` 按 `id` 解除绑定。修改或移除绑定会清理失去所有引用的本地姿势。`remove_parameter` 按 `id` 删除已解除绑定、物理、表情和面捕引用的自定义参数（内置标准参数不可删除）。
