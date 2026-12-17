# Pink Doll (old)

这里保存[当前 Pink Doll](../pink-doll/README.md)还缺少的身体前倾及其依赖。按[构建说明](../readme.md#九轴工程)生成两版工程后，打开输出目录中的 `pink-doll-old`。

- [差异清单](delta.json)复用当前版的静态成果、头部九轴与身体 Step01–04。在身体 Step05 替换[累计模型](body-nine-axis/step05_body-z/deformers.json)和 [Z 轴参数](body-nine-axis/step05_body-z/z.json)，保留前倾所依赖的屈膝、扭胯与开腿控制。
- [Step06 前倾模型](body-nine-axis/step06_body-lean/deformers.json)使用 `ParamBodyDistance`，范围为 −10 到 +10，负值后仰，正值前倾。[制作笔记](body-nine-axis/step06_body-lean/notes.md)里记有试调参数，保存的累计模型采用 `forwardBodyYMax = -5.5`。
- 原始模型为 v2。使用对应的旧版工作台可以查看步骤与画稿，实时预览只支持 v3。Cubism 导出可读到 Step06 的静态关键形，弹簧动态与联动的近似情况见导出预检。
