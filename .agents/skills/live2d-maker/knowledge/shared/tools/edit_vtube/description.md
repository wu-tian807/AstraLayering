查询或编辑当前模型的 VTube Studio 面捕映射表（`vtube.json`）。每条映射将一个面捕信号 `Input` 绑定到一个可控模型参数 `OutputLive2D`（物理输出由求解器驱动，不在可绑定目标中）。

- `list_mappings`：返回当前 `mappings`、`revision` 和可绑定参数 `controllableInputs`（含 ID、名称及 `min/default/max`）。
- `set_mappings`：接收最新 `revision` 和 `mappings` 数组，按 `OutputLive2D` 新增或整条替换映射并保留未涉及条目。同一信号可驱动多个目标，但同批写入中的 `OutputLive2D` 须唯一。
- `remove_mappings`：接收最新 `revision` 和 `targets` 数组，按目标参数 ID 移除映射。

写入成功后返回完整 `mappings` 和新 `revision`。新建映射表时宿主位置移动默认关闭，编辑已有表时保留宿主设置。

映射在两个不同的输入端点（`InputRangeLower`、`InputRangeUpper`）与对应的输出端点（`OutputRangeLower`、`OutputRangeUpper`）之间按直线插值，交换输出端点即可反向，中间值由端点共同决定。
