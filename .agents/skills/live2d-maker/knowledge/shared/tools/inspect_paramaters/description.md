只读查询标准参数目录、当前模型可直接调节的参数、参数绑定关系及已有关键形组。参数查询中的 `standard` 按组列出全部标准 ID（含尚未写入快照的参数），`forms` 列出当前已有的 `forms/<id>.json` 文件名。

参数的 `kind` 区分普通轴 `ordinary` 和专用增量 `blend_shape`。结构查询指定 `targetIds` 时，`costs` 分别显示本层 `direct`、贡献运动的祖先 `inheritedFrom`、假设把父链合到本层的 `flattened`。普通轴按键值并集补足默认值和必要端点后相乘，专用增量单列。展开值用于比较分层方案，实际导出还受蒙版、胶水和变形器支持情况影响。

- 空参数或 `group` 查询目录。每个参数给出 ID、范围、默认值、描述、已用键值和物理输入标记。`includeReadOnly` 可带出物理输出，`readOnly` 说明原因。`targetIds` 列出由该参数直接驱动或限权的对象。
- `parameterIds` 查询相关表与关联参数。`objects` 按目标 ID 返回 `grid` 普通表及按专用参数 ID 索引的 `blendShapes`。每张表的 `source` 指向姿势文件。同名姿势中各目标的形状独立。`slots` 按目标展开普通表的交点、具体参数值和姿势名，`authored` 标明该对象是否在该姿势中有记录。
- `include` 按块返回 `layers`、`deformers`、`parameters`、`forms`。可用 `targetIds` 定位对象和父链，用 `sources` 筛选关键形组，或按 `pathPrefix`、`bindingStatus` 过滤。Warp 的 `divisions` 表示整张控制网格的列数和行数。按 `targetIds` 查询画层时，`mesh` 表示画层自身的网格设置。返回的 `revision` 可用于后续编辑。

查询参数绑定时，`cornerCoverage` 按各连续双轴表的默认键统计离轴总数 `offAxis`、显式原形 `rest`、复用单轴 `reused` 和独立空姿势 `empty`。缺少默认键时列出 `missingReference`。结合槽位与画面判断哪些复用符合预期。
