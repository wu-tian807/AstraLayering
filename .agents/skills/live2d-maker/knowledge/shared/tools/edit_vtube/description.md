查询或编辑当前模型的 VTube Studio 面捕映射表（`vtube.json`）。每条映射将一个面捕信号 `Input` 绑定到一个模型参数 `OutputLive2D`。

## 操作

- `list_mappings` 返回当前映射 `mappings`、版本 `revision` 和可绑定参数 `controllableInputs`。每个参数包含 ID、名称及 `min/default/max`。物理输出由求解器驱动，不在可绑定目标中。
- `set_mappings` 接收最新 `revision` 和 `mappings` 数组。按 `OutputLive2D` 新增或整条替换映射，保留未涉及的条目。一个信号可以驱动多个目标，同一批中的目标须唯一。
- `remove_mappings` 接收最新 `revision` 和 `targets` 数组，按目标参数 ID 移除映射。

写入成功后返回完整的 `mappings` 和新 `revision`，可用于下一次编辑。新建映射表时宿主运动默认关闭，编辑已有表时保留宿主设置。

## 映射字段

- `Input` 是 VTS 信号名。`FaceAngleX/Y/Z` 分别表示左右转头、俯仰和歪头，单位为度。`FacePositionX/Y/Z` 分别表示横向、纵向和远近位置，使用 VTS 的位置读数。
- `OutputLive2D` 是当前模型的可绑定参数 ID。
- `InputRangeLower`、`InputRangeUpper` 是两个不同的输入端点，分别对应 `OutputRangeLower`、`OutputRangeUpper`。两端之间按直线插值，交换输出端点即可反向。中间值由端点共同决定。
- `ClampInput` 和 `ClampOutput` 分别控制输入和输出是否限制在各自配置的区间，默认值分别为 `false` 和 `true`。`Smoothing` 控制该条映射的时间平滑，默认值为 `0`。
- 可选字段还有 `Name`、`Folder`、`Minimized`、`UseBlinking` 和 `UseBreathing`。
