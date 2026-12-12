# Pink Doll (old)

旧版头部和身体九轴工程。身体前倾使用独立的 `ParamBodyDistance`，负值后仰、正值前倾，范围为 −10 到 +10。Step06 保留同批 Step05 的原有形变和头身联动。上游分层、头部与身体 Step01–04 沿用仓库中的 [Pink Doll](../pink-doll/README.md) 成果。

- [原始参考](input/original.png) · [组装画稿](character-assembly/step01/character-assembled.kra) · [阴影画稿](shadow/step01_mask/character-shadowed.kra)
- [头身共用 KRA](nine-axis/step09_head-accessories/character-nine-axis.kra) · [头部累计模型](nine-axis/step12_head-roll/deformers.json) · [头部物理](nine-axis/step13_head-physics/physics.json)
- [身体 Z 轴](body-nine-axis/step05_body-z/deformers.json) · [前倾累计模型](body-nine-axis/step06_body-lean/deformers.json) · [前倾求解记录](body-nine-axis/step06_body-lean/lean.json)

[制作笔记](body-nine-axis/step06_body-lean/notes.md) 里记有试调时的前倾参数。回放以 Step06 保存的累计模型为准，其中 `forwardBodyYMax` 为 `-5.5`。

这里保留 v2 原始模型，适合用支持该格式的旧版工作台查看。当前工作台可以查看步骤与画稿，实时模型预览只支持 v3。Cubism 导出读取 Step06，弹簧动态等近似项以导出预检为准。

[文件清单](manifest.json) · [案例索引](../readme.md)
