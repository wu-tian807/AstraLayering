维护任务根目录 `shadows.json` 中的投影关系。记录谁投影、影子落在哪里，供显隐联动与导出裁切使用。画稿负责影形、颜色、混合模式、图层顺序与透明度继承，关系表只保存对应的图层 UUID。修改关系只更新表，不会生成或改写随动关键形。

`operations` 按顺序执行，一次保存。各图层可用已保存画稿中的 UUID 或唯一图层名。以影层 `shadow` 为键，`casters` 是投射来源，`receivers` 是实际接收投影的绘制层。联合裁切时列出各个受影层。同一个裁切组中可有多个影层，各自关联自己的来源与受影范围。

- `create_shadow` 新建关系，同时给出投射和受影层。首次写入自动建表。空操作列表可初始化空表，已有关系保留。
- `set_shadow` 修改已有关系，提供的数组整项替换，省略的沿用。
- `remove_shadow` 解除关系，保留画稿中的图层。影层已从画稿移除时用原 UUID。

例如，一片衣摆向两条腿投影，另一片旧投影改由袖口带动，同时解绑一层旧影。

```json
{"operations":[
  {"op":"create_shadow","shadow":"衣摆投影","casters":["外裙下摆"],"receivers":["左腿","右腿"]},
  {"op":"set_shadow","shadow":"手背投影","casters":["袖口"]},
  {"op":"remove_shadow","shadow":"旧影"}
]}
```

返回文件名与关系总数。查看已有关系可直接读取该文件，`shadowLayerUuid`、`casterLayerUuids`、`receiverLayerUuids` 分别对应上述三个输入。
