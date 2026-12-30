编辑参数和关键形。提交最新 `revision` 和顺序执行的 `operations`，整批校验后保存并返回新版本和 `applied`。传 `dryRun: true` 时返回 `planned` 和同样的变更预览，不写入工程。

- `set_parameter` 编辑标准或已有参数，`create_parameter` 创建自定义 ID。范围、默认值和键使用该参数自身的数值单位。标准参数首次引用时按目录登记。新参数的 `kind` 默认为 `ordinary`，设键后类型固定。头身姿态轴是普通参数。
- `set_grid` 用 `grid` 定义或替换一张普通参数表。一个对象的同一形变通道只用一张表。父级的共同运动传给子级，局部随组合改变的部分可以由多轴交点表示。`keyforms` 按轴顺序用零基索引指向姿势名，例如 `"2,1"` 是第 3、2 键的交点。`rest` 表示原形。默认线性插值，离散切换可设 `step`。越界默认隐藏目标，`outOfRange: "clamp"` 保持端点姿势。
- `set_blend_shape` 用 `blendShape` 定义或替换一个有独立输入的增量。`parameterId` 指向已声明的 `kind: "blend_shape"` 参数。按参数值递增填写非零 `deltas`，如 `[{"value":1,"pose":"lift"}]`。零点固定无增量，键间线性插值，越界保持端点。可选 `constraints` 由其他普通参数或融合变形参数限制幅度，多条曲线取最小值。控制权重不会驱动专用参数。可变形、调透明度和颜色，画层还可调绘制顺序。
- 两种表共用 ID 空间。相同 `source` 中同名姿势复用，新姿势先建为空。`remove_binding` 按 ID 解绑。换表和解绑保留脱离引用的本地姿势。`remove_parameter` 删除已解除所有引用的自定义参数。
- `insert_key` 按当前插值生成新键对应的姿势，`move_key` 移键保留形状，`remove_key` 删除相应行列并清理整批结束后不再引用的本地姿势。键值须严格递增。
- `expand_axis` 给普通表增加含默认键的 `axis`，默认钳位。新增各行先沿用原姿势，原形在新离轴位置留作空姿势。传 `targetIds` 和新 `newId` 可将这些对象拆到同文件的独立联合表。只扩维不会合成角。
- `synthesize_corners` 显式合成连续双轴表的离轴几何。基准 `reference` 默认为参数默认值，`center` 取各自范围中点，两轴均须有对应键。默认填补空缺和仍复用基准行列的姿势，保留显式 `rest` 和独立修形。可用 `targetIds` 限定对象。传 `overwriteSlots` 只重算指定格并允许覆盖，如 `["0,2"]`。翻折或过度压缩时整批不写入，错误列出交点、参数值、对象和最小雅可比值所在网格单元。

返回涉及的 `grids`、`blendShapes` 摘要，`addedParameters` 列出新增定义，`poseChanges` 列出新建和清理的姿势，`synthesized` 列出实际合成的槽位。已有目标的 `costs` 对照本层、继承和假设展开的成本。连续双轴表的 `cornerCoverage` 统计离轴总数、显式原形、复用单轴和独立空姿势，缺基准键时报告对应参数。
