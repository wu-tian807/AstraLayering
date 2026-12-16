查询或编辑当前模型的 VTube Studio 面捕映射表（vtube.json），用于把外部面捕输入信号（如 EyeOpenLeft、EyeRightX、MouthOpen、MouthSmile、Brows、FaceAngleX 等）映射到模型的可控参数。

- `list_mappings`：返回当前已生效的映射列表、最新 `revision` 以及模型所有可控输入参数的 ID、范围（min/default/max）与当前步骤是否可写。
- `set_mappings`：传回最新 `revision` 与 `mappings` 数组，按目标 `OutputLive2D` 批量新增或原位更新映射，同时保留其余未触及的映射。单条配置含 `Input`、`OutputLive2D`、`InputRangeLower`、`InputRangeUpper`、`OutputRangeLower`、`OutputRangeUpper` 及可选的 `Name`、`Smoothing`（默认 0）、`ClampInput`（默认 false）、`ClampOutput`（默认 true）、`UseBlinking`、`UseBreathing`。
  - 线性映射按 `(value - InputRangeLower) / (InputRangeUpper - InputRangeLower)` 插值到 `[OutputRangeLower, OutputRangeUpper]`，再按模型自身 `[min, max]` 限幅。收窄输入区间或抬高输出上限可放大灵敏度/增益；对调输出上下限可反转方向；`Smoothing` 控制时间滤波平滑度。
  - 一个 `Input` 可同时映射到多个不同 `OutputLive2D`；物理输出参数由物理求解器驱动，不能作为 `OutputLive2D` 绑定目标。
- `remove_mappings`：传回最新 `revision` 与 `targets`（`OutputLive2D` ID 列表）移除对应映射；受保护的上游映射不允许修改或删除。

保存后可直接用 `view_rig` 传入 `signals`（静态多格或带 `time` 的连续序列）按真实面捕读数驱动映射、平滑与物理并观察成片效果。
