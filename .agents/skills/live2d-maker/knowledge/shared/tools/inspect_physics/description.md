只读查询当前模型的 Cubism Physics3 物理组配置与下游绑定拓扑。

- 空参数返回紧凑摘要（`revision`、`fps`、`groupCount`、按求解顺序排列的 `groups`，物理编辑步骤同时返回默认输入 `drivers`）：每组列出 `id`、`name`、`inputs`、摆节数 `pendulumLinks`、可编辑的 `outputs`，以及单列的只读下游拓扑 `downstream`（按输出参数列出实际写有关键形的节点路径 `targets` 与后续串联物理组 `feedsGroups`）。
- 传入过滤条件时自动按 `full` 展开（含 `normalization`、`pendulum` 逐节参数及 `downstream.bindings`）：可用 `groupIds` 查指定组，`inputParams`/`outputParams` 按参数反查，`targetIds`/`pathPrefix` 按图层或变形器反查（含沿父级继承的驱动）。每组的 `inputs`、`normalization`、`pendulum`、`outputs` 与物理编辑格式严格同构，可直接微调回传。
