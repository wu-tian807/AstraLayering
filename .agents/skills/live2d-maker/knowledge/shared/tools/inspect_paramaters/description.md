只读查询当前模型可直接调节的参数及已保存的面捕映射。空参数返回分组简表，含参数 ID、范围、默认值、物理输入标记以及有效面捕信号和目标。没有 vtube.json 也能查询可调参数。

用 group 选择 face（五官）、head（头部九轴）、body（身体九轴）、position（身体位置）、other（其他）。includeReadOnly 为 true 时附带物理输出和本轮锁定项，readOnly 说明原因。

group 选 vtube 时按面捕信号列出各目标的输入区间、对应输出区间和平滑度。区间两端按对应顺序展示，能看出正反向。inactive 单列当前不可用的绑定和原因。
