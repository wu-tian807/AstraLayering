查询或编辑当前模型的 VTube Studio 面捕配置（`vtube.json`），包括参数映射表（`ParameterSettings`）与宿主整模位置移动（`ModelPositionMovement`）。每条映射将一个面捕信号 `Input` 绑定到一个可控模型参数 `OutputLive2D`（物理输出由求解器驱动，不在可绑定目标中）。

- `list_mappings`：返回当前 `mappings`、`modelPositionMovement`、`revision` 和可绑定参数 `controllableInputs`（含 ID、名称及 `min/default/max`）。
- `set_mappings`：接收最新 `revision` 和 `mappings` 数组，按 `OutputLive2D` 新增或整条替换映射并保留未涉及条目与已有宿主位置设置。同一信号可驱动多个目标，但同批写入中的 `OutputLive2D` 须唯一。
- `remove_mappings`：接收最新 `revision` 和 `targets` 数组，按目标参数 ID 移除映射。
- `set_position_movement`：接收最新 `revision` 和 `modelPositionMovement`（`Use`、`X`、`Y`、`Z`、`SmoothingX`、`SmoothingY`、`SmoothingZ`，省略字段沿用当前值），设置 VTube Studio 的整模镜头位置跟随（`X/Y/Z` 为灵敏度、`0` 为关闭、正负号控制方向；`Smoothing*` ≥ 0，越大越平缓）。

写入成功后返回完整 `mappings`、`modelPositionMovement` 和新 `revision`。新建配置时宿主位置移动默认关闭（`Use: false`，各轴为 `0`）。

映射在两个不同的输入端点（`InputRangeLower`、`InputRangeUpper`）与对应的输出端点（`OutputRangeLower`、`OutputRangeUpper`）之间按直线插值，交换输出端点即可反向，中间值由端点共同决定。
