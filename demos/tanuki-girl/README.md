# 狸猫女孩：4K 人物部件拆分（新版三态贝塞尔轮廓）

本案例为 4K（`2752×4096`）新版狸猫女孩人物部件拆分（`part-layering` `step01`–`step14`）正式导出，共 105 个结构节点、77 个终止部件，全部采用亚像素三次贝塞尔拟合轮廓并附带 5 件直复用透明部件 PNG（`face/nose`、`arms/arm_left/bracelet_front`、`pelvis`、`legs/leg_right/anklet_front`、`tanuki/tanuki_leaf`）。光栅分层（`raster-layering`）、服装分层、角色组装、阴影与九轴工程暂空，可直接从光栅阶段继续推进。

- [原始参考（4K）](input/original.png)
- [部件合并矢量预览](part-layering/preview.svg) · [遮挡深度预览](part-layering/step14_occlusion/preview.svg)
- [分组结构](part-layering/groups.json) · [遮挡深度表](part-layering/occlusion.json)

在工作台的「打开项目」中选择此案例查看。

[文件清单](manifest.json) · [案例索引](../readme.md)
