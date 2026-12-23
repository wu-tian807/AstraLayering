只读查询当前模型的 VTube Studio 面捕配置（`vtube.json`），包括有效面捕信号映射（`signals`）、宿主整模位置移动（`positionMovement`）及失效映射（`inactive`）。

- **全量总览（空参数）**：返回 `revision`、`present`（是否存在 `vtube.json`）、按面捕信号分组的 `signals`（每条含目标参数 `target`、输入区间 `input`、输出区间 `output`、限幅 `clampInput`/`clampOutput` 与平滑度 `smoothing`）以及 `positionMovement`（`ModelPositionMovement` 开关、三轴灵敏度与平滑度）；存在无法驱动的映射时附带 `inactive` 说明原因。
- **定向筛选**：可传 `signals`（按面捕信号名过滤）或 `targets`（按目标模型参数 ID 过滤）缩小返回范围。
