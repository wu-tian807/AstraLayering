只读查询当前工程的参数和关键形。返回 `revision` 供编辑使用。

- 空参数或 `group` 查询目录。每个参数列出 ID、范围、默认值、用途、已用键值和物理输入标记。`includeReadOnly` 带出物理输出和本轮锁定项，`readOnly` 说明原因。`standard` 包含尚未登记的标准 ID，`forms` 列出现有形状文件。
- `parameterIds` 查询完整记录、关联参数和 `bindings`。检查每个姿势的交点、作用对象、基准键和权重。
- `include` 按块返回 `layers`、`deformers`、`parameters`、`forms`。可按 `targetIds` 查对象和父链，用 `sources` 筛选关键形组，或按 `pathPrefix`、`bindingStatus` 过滤。
