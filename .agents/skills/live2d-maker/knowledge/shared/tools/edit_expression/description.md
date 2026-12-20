查询或编辑当前模型的 Cubism 表情预设（`expressions.json` 与 `expressions/*.exp3.json`），用于定义可多选并行叠加的静态表情或状态开关。

- `list_expressions`：返回当前表情清单、最新 `revision`、各表情对应的 `.exp3.json` 内容，以及模型可控输入参数范围（物理输出不可写入表情）。
- `set_expression`：传回最新 `revision`、`ref`，再二选一提供标准 `.exp3.json` 文档 `doc` 或简写参数列表 `parameters`（如 `[{"Id":"ParamBrowLForm","Value":-0.8,"Blend":"Add"}]`）。
  - `Add` 在当前输入/动画基线上累加偏移，保留眨眼与面捕活性；`Multiply` 按倍率缩放当前输入，适合半睁眼等仍保留眨眼响应的状态；`Overwrite` 按淡入权重覆盖为目标值，适合锁死闭眼/闭唇等明确形态。
  - `merge: true` 在已有表情（含继承自上游的表情）基础上按 `Id` 增量合并或补充新参数并写入本步 `expressions/<source>.exp3.json`，其余未改动表情继续原址沿用上游。
  - 淡入淡出优先级：`ref.fadeIn`/`ref.fadeOut` 优先于 `.exp3.json` 内的 `FadeInTime`/`FadeOutTime`（顶层 `fadeInTime`/`fadeOutTime` 仅在 `parameters` 模式下写入文档，传 `doc` 时忽略）；均未提供时默认 `0.3` 秒。
- `remove_expression`：按 `id` 移除清单条目，保留原文件。
