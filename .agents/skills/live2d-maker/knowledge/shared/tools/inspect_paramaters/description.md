只读查询标准参数目录、当前模型可直接调节的参数及已保存的面捕映射。参数查询中的 `standard` 按组列出全部标准 ID，含尚未写入快照的参数。当前可预览的参数以快照分组为准。空参数返回分组简表，含参数 ID、范围、默认值、物理输入标记以及有效面捕信号和目标。没有 vtube.json 也能查询可调参数。

用 group 选择 face（五官）、head（头部九轴）、body（身体九轴）、position（身体位置）、other（其他）。includeReadOnly 为 true 时附带物理输出和本轮锁定项，readOnly 说明原因。

group 选 vtube 时按已保存的面捕信号列出各目标的输入区间、对应输出区间和平滑度。区间两端按对应顺序展示，能看出正反向。inactive 单列当前不可用的绑定和原因。

编辑前可用 `include` 查询模型的 `layers`（绑定和裁切）、`deformers`（层级和覆盖）、`parameters`（参数和绑定）或 `forms`（关键形来源与姿势）。`targetIds` 定位图层或变形器并带出父链，`sources` 选择关键形组，`pathPrefix` 和 `bindingStatus` 筛选图层。结构查询与可调输入简表分开返回。读取到的 `revision` 可用于下一次编辑。
