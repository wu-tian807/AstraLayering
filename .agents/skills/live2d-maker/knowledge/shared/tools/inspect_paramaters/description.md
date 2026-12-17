只读查询标准参数目录、当前模型可直接调节的参数、参数绑定关系及已保存的面捕映射。参数查询中的 `standard` 按组列出全部标准 ID，含尚未写入快照的参数。suggestions 给出未启用参数的描述和建议起点。快照分组显示实际范围、默认值与描述，keys 汇总各绑定的真实键值。writableForms 列出可写姿势组，editableParameters 列出当前可改定义的参数，空数组表示沿用已有定义。

- **目录总览（空参数或 `group` / `includeReadOnly`）**：按组返回参数 ID、范围、默认值、物理输入标记、有效面捕信号；已参与绑定的参数同时附带紧凑 `bindings` 指针（`id`、`mode`、`axes`、`shape` 及可选 `constraints`）。其中 `axes` 有 2 条及以上参数即多轴连级网格；`mode` 中 `primary` 为主姿态基线，`blend` 为相对基准关键形（`baseKeyIndex`，缺省以 `rest` 为基准）的增量叠加，`constraints` 为调节整条绑定权重的门控参数。
- **按参数钻取（`parameterIds`）**：传入一个或多个参数 ID，返回它们参与的完整绑定（含 `axes`、`baseKeyIndex`、`constraints` 及同绑定伙伴参数定义），并将每个关键点展开为 `{ slot, params, pose, targets }`（含图层/变形器路径及同一目标上挂接的其他绑定 ID `otherBindings`）。可与 `sources` / `targetIds` 组合求交集。
- `group` 选 `face`（五官）、`head`（头部九轴）、`body`（身体九轴）、`position`（身体位置）、`other`（其他）；`includeReadOnly` 为 `true` 时附带物理输出和本轮锁定项，`readOnly` 说明原因。`group` 选 `vtube` 时按已保存的面捕信号列出各目标的输入/输出区间与平滑度，`inactive` 单列当前不可用的绑定和原因。
- 也可用 `include` 按块查询 `layers`、`deformers`、`parameters`、`forms`，并配合 `targetIds`（定位图层或变形器并带出父链）、`sources`（筛选关键形组）、`pathPrefix` 和 `bindingStatus` 过滤。读取到的 `revision` 可用于下一次编辑。
