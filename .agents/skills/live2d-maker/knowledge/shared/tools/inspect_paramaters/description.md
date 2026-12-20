只读查询标准参数目录、当前模型可直接调节的参数、参数绑定关系及已保存的面捕映射。参数查询中的 `standard` 按组列出全部标准 ID（含尚未写入快照的参数），`suggestions` 给出未启用参数的描述和建议起点，`forms` 列出当前已有的 `forms/<id>.json` 文件名。

- **目录总览（空参数或 `group` / `includeReadOnly`）**：按组返回参数 ID、实际范围、默认值、描述、绑定键值汇总 `keys`、物理输入标记及有效面捕信号；已参与绑定的参数同时附带紧凑 `bindings` 指针（`id`、`mode`、`axes`、`shape` 及可选 `constraints`）。`group: "vtube"` 单列各信号的输入/输出区间与平滑度，不可用绑定列于 `inactive`；开启 `includeReadOnly` 时附带物理输出和本轮锁定项（`readOnly` 说明原因）。
- **按参数钻取（`parameterIds`）**：返回指定参数参与的完整绑定（含 `axes`、`baseKeyIndex`、`constraints` 及同绑定伙伴参数定义），并将每个关键点展开为 `{ slot, params, pose, targets }`（含图层/变形器路径及同目标上的其他绑定 `otherBindings`）。可与 `sources` / `targetIds` 组合求交集。
- **结构查询（`include`）**：按块返回 `layers`、`deformers`、`parameters`、`forms`，配合 `targetIds`（定位图层或变形器并带出父链）、`sources`（筛选关键形组）、`pathPrefix` 与 `bindingStatus` 过滤。返回的 `revision` 可用于后续编辑。
