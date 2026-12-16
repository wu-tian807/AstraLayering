定义局部物理通道和加算关键形。提交最新 revision 与 operations 数组，返回新 revision。inspect_paramaters 用 sources 选取本地关键形组，可查看已有绑定和姿势。

- set_parameter 的 parameter 包含 id、min、max、default。使用 Param 开头的独立名称，后接字母、数字或下划线，非循环，default 对应静止形态。上游和标准参数保留原样。通道可先试画，交付时由 edit_physics 接通。
- set_binding 的 binding 包含唯一 id、source（edit_physics 查询返回的本地组）、mode 为 blend、axes 与 keyforms。键名是从零开始的索引，多轴用逗号分隔。rest 表示中位，其他名字自动创建空姿势，供 edit_form 塑形。沿用姿势名可保留原有网格。一个姿势可包含多个图层，每个图层也可叠加多个通道。可在中位附近增加独立关键形，让轻微响应与大幅行程具有不同曲线。
- remove_binding 按 id 解除绑定，清理不再引用的关键形。remove_parameter 删除已脱离绑定和摆链的参数。

示例 operations
```json
[
  {"op":"set_parameter","parameter":{"id":"ParamBend","min":-1,"default":0,"max":1}},
  {"op":"set_binding","binding":{"id":"bend","source":"forms/physics.json","mode":"blend","axes":[{"parameterId":"ParamBend","keys":[-1,0,1],"outOfRange":"clamp"}],"keyforms":{"0":"bendIn","1":"rest","2":"bendOut"}}}
]
```
