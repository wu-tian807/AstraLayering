查询或编辑当前模型的 Cubism 动画。`list_motions` 返回清单与 `revision`，写入时传回最新 `revision`。`set_motion` 提供 `ref` 和标准 motion3 文档 `doc` 或线性关键帧 `keyframes`，写入任务根目录的 `animations/<source>.motion3.json`。`source` 默认取 `ref.id`。`remove_motion` 按 `id` 移除清单条目并保留原文件。

- `doc` 的 `Meta` 可省略计数字段，保存时按曲线和事件重新计算；`Curves[].Segments` 支持 Cubism 全部 4 种段类型（0 线性、1 贝塞尔缓动、2 步进瞬跳、3 反步进）。呼吸和自然摆动宜用贝塞尔（1）；非循环参数的单向匀速循环宜用线性（0）推进到同形最大值并在周期末尾接步进（2）瞬时回零（如 `[0,0, 0,2,1, 2,2,0]`），使首尾值一致，避免 Cubism 运行时循环末端补正或高帧率插值回溯。
- `keyframes` 仅生成线性段，格式如 `{"parameterId":"ParamAngleX","keys":[[0,0],[1,10],[2,0]]}`，时间以秒计，时长取最后一键。所有引用参数须在当前模型中存在。多条 `idle` 导出 MOC3 运行包时按最小公倍数周期合并，周期宜取简单公约数（如 2/3/4/6/8/12 秒）。
- 曲线上的非负 `FadeInTime` / `FadeOutTime` 优先于整段设置（单位秒）。部件透明度曲线的 `Id` 使用 `Part_` 加 KRA 组 UUID 的小写十六进制（去掉大括号和连字符）。
