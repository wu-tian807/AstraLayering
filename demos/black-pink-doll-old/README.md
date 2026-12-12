# Black Pink Doll (old)

这里保存[当前 Step05 工程](../black-pink-doll/README.md)还缺少的动作及其回放依赖。请按[构建说明](../readme.md#九轴工程)生成两版工程，再在角色工作台打开输出目录中的 `black-pink-doll-old`。

- 旧版[下颌和颈部](nine-axis/step07_jaw-line/deformers.json)、[头饰](nine-axis/step09_head-accessories/deformers.json)、[歪头累计模型](nine-axis/step12_head-roll/deformers.json)、[物理](nine-axis/step13_head-physics/physics.json)与[联动](nine-axis/step14_head-coupling/coupling.json)按原编号保留。
- Studio 使用[迁移后的 v3 模型](nine-axis/step14_head-cubism-v3/)。其中的脸和头发是旧模型回放所需的关键形。构建时不会加载新版 Step05，也不会补写旧版视频、选帧、脸或头发的完成标记。
- [差异清单](delta.json)指定共享的静态成果。旧头饰和 v3 的画稿内容相同，仓库只存[一份 KRA](nine-axis/step14_head-cubism-v3/character.kra)。构建时会恢复两个模型各自使用的文件路径。
