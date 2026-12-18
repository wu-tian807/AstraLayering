只读查询当前模型的 Cubism Physics3 物理组配置与下游绑定拓扑。

- 空参数返回紧凑摘要（`revision`、`fps`、`groupCount`、按求解顺序排列的 `groups`，物理编辑步骤同时返回默认输入 `drivers`）：
  - `groups` 每组列出 `id`、`name`、`inputs`、摆节数 `pendulumLinks`、纯可编辑的 `outputs`，以及单列的下游拓扑 `downstream`（按输出参数列出实际驱动的图层/变形器路径 `targets` 与后续串联物理组 `feedsGroups`）。
- 传入过滤条件时自动展开完整物理细节（含 `normalization`、`pendulum` 逐节参数及 `downstream` 中的 `bindings`）：用 `groupIds` 查指定组，用 `inputParams` / `outputParams` 按输入或输出参数反查，用 `targetIds` / `pathPrefix` 按图层或变形器反查，包括沿父级继承的驱动。downstream.targets 列出实际写有关键形的节点。也可传 `detail: "full"` 强制全量展开，或在物理编辑步骤传 `includeCandidates: true` 附带可塑形候选图层 `candidates`（UUID、路径、边界、父变形器和关联投影）。每组的 `inputs`、`normalization`、`pendulum`、`outputs` 与 `edit_physics` 严格同构，可直接微调回传。
