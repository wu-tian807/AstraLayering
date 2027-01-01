编辑参数和对象的关键形表。提交最新 `revision` 和顺序执行的 `operations`，整批校验后保存并返回新版本和 `applied`。传 `dryRun: true` 可查看 `planned` 和相同的变更预览，不写入工程。

- `set_parameter` 编辑标准或已有参数，`create_parameter` 创建自定义 ID。范围、默认值和键使用参数自身单位。首次引用标准参数时按目录登记。`kind` 默认为 `ordinary`，设键后类型固定。头身姿态轴是普通参数。`remove_parameter` 可删除没有引用的自定义参数。
- 表操作用 `targetIds` 指定一个或多个对象。每个对象独立保存自己的表，只读取对应 `source` 和姿势下自己的形状。可以共用姿势名。新姿势先建为空，换表和解绑保留本地草稿。
- `set_grid` 的 `grid` 定义或替换对象唯一的普通表。共同运动可以由父级传给子级，局部有联动时再给对应对象增加轴。`keyforms` 覆盖所声明各轴的全部交点，按 `axes` 顺序用零基索引指向姿势名，如 `"2,1"` 取第 3、2 键的交点。`rest` 表示原形。键间默认线性，离散切换可设 `step`。越界默认隐藏目标，`outOfRange: "clamp"` 保持端点。用 `remove_grid` 解除普通表。
- `set_blend_shape` 的 `blendShape.parameterId` 指向有独立输入的 `blend_shape` 参数。按值递增填写非零 `deltas`，如 `[{"value":1,"pose":"lift"}]`。默认值为零，零点无增量，键间线性，越界保持端点。`constraints` 以其他参数为横轴，按 0–1 的权重限制幅度，多条曲线取最小值。限权不能产生输入。可变形、调透明度和颜色，画层还可调绘制顺序。显隐开关、反射和 Glue 强度用普通表。用 `remove_blend_shape` 和 `parameterId` 解除一项增量。
- `insert_key` 按当前插值生成新键，`move_key` 移键保留形状，`remove_key` 清理所选对象在删键后不再引用的本地形状。用 `parameterId` 选轴，键值须严格递增。
- 需要基于原表扩维时，`expand_axis` 给选中对象的普通表增加含默认键的 `axis`，默认钳位。新行沿用原姿势。扩为有默认交点的连续双轴表时，新离轴位置原本为 `rest` 的格子先留空。
- `synthesize_corners` 可用单轴几何为连续双轴表的离轴姿势起稿。基准 `reference` 默认为参数默认值，`center` 取各自范围中点，两轴均须有对应键。默认填补空缺和仍复用基准行列的姿势，保留显式 `rest` 和独立修形。传 `overwriteSlots` 只重算指定格并允许覆盖，如 `["0,2"]`。翻折或退化时整批不写入，错误定位到对象、交点和网格单元。

`objects` 按对象 ID 返回表摘要。`addedParameters`、`poseChanges`、`synthesized` 分别列出新增定义、姿势增删和实际合成的槽位。`costs` 对照本层、继承和假设展开的成本。`cornerCoverage` 统计连续双轴表的离轴总数、显式原形、复用单轴和独立空姿势，缺基准键时报告对应参数。
