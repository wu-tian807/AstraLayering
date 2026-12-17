只读查询当前模型的 Cubism Physics3 物理组配置与下游绑定拓扑。

- 空参数返回紧凑摘要（`revision`、`fps`、`groupCount` 以及按求解顺序排列的 `groups`）：每组列出 `id`、`name`、`inputs`、摆节数 `pendulumLinks` 和各 `outputs`（含下游实际驱动的图层/变形器路径 `targets` 以及串联的下一级物理组 `feedsGroups`），便于先一眼看清全模型哪些部位已有物理、吃哪些输入。
- 传入过滤条件时自动展开完整物理细节（含 `normalization`、`pendulum` 逐节参数以及每个输出的 `bindings`）：用 `groupIds` 查指定组，用 `inputParams` / `outputParams` 按输入或输出参数反查，用 `targetIds` / `pathPrefix` 按图层或变形器反查。也可传 `detail: "full"` 强制全量展开，或在物理编辑步骤传 `includeCandidates: true` 附带可塑形候选图层清单。返回的 `revision` 可用于后续编辑。
