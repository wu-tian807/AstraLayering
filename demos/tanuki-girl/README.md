# 狸猫女孩：4K 人物分层与素体内衬（至组装前）

本案例为 4K（`2752×4096`）新版狸猫女孩正式导出，包含完整人物部件拆分（`part-layering`）与人物光栅化分层、边缘柔化及素体内衬防穿帮优化（`raster-layering` `step01`–`step03`）。服装分层、角色组装、阴影与九轴工程暂空，可直接从本阶段继续推进。

- [原始参考（4K）](input/original.png)
- [部件合并矢量预览](part-layering/preview.svg) · [遮挡深度预览](part-layering/step14_occlusion/preview.svg)
- [光栅分层 KRA（step01）](raster-layering/step01/character-depth.kra) · [合成预览](raster-layering/step01/composite.png) · [报告](raster-layering/step01/report.md)
- [边缘柔化 KRA（step02）](raster-layering/step02/character-soft-edges.kra) · [合成预览](raster-layering/step02/character-soft-edges.png) · [报告](raster-layering/step02/report.md)
- [素体内衬 KRA（step03）](raster-layering/step03/character-dressup-base.kra) · [合成预览](raster-layering/step03/character-dressup-base.png) · [报告](raster-layering/step03/report.md)

在工作台的「打开项目」中选择此案例查看。可编辑绘画层在 KRA 中。

[文件清单](manifest.json) · [案例索引](../readme.md)
