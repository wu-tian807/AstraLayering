只读查询当前模型的 Cubism Physics3 物理组配置与下游绑定拓扑。

- 空参数返回紧凑摘要（`revision`、`fps`、`groupCount`、`scope`、按求解顺序排列的 `groups`，物理编辑步骤同时返回本地关键形组 `source` 与默认输入 `drivers`）：
  - `scope` 明确区分只读与本步可改范围：物理编辑步骤返回 `writableForm`（本步可写入的物理关键形组）、`readOnlyForms`（已有只读物理关键形组）、`existingGroupIds`（已有/外部归属物理组）与 `localGroupIds`（本步可写容器归属的物理组）；只读步骤返回 `readOnly: true` 与 `readOnlyForms`。
  - `groups` 每组列出 `id`、`name`、`inputs`、摆节数 `pendulumLinks`、纯可编辑的 `outputs`，以及单列的下游拓扑 `downstream`（按输出参数列出实际驱动的图层/变形器路径 `targets` 与后续串联物理组 `feedsGroups`）。
- 传入过滤条件时自动展开完整物理细节（含 `normalization`、`pendulum` 逐节参数及 `downstream` 中的 `bindings`）：用 `groupIds` 查指定组，用 `inputParams` / `outputParams` 按输入或输出参数反查，用 `targetIds` / `pathPrefix` 按图层或变形器反查。也可传 `detail: "full"` 强制全量展开，或在物理编辑步骤传 `includeCandidates: true` 附带可塑形候选图层 `candidates`（UUID、路径、边界和关联投影）。每组的 `inputs`、`normalization`、`pendulum`、`outputs` 与 `edit_physics` 严格同构，可直接微调回传。
