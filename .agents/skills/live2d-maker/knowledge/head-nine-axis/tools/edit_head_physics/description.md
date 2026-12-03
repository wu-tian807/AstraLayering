读取或编辑当前步骤的 `physics.json`。可绑定范围来自已完成的九轴模型。

- `inspect` 返回当前文档（缺失时为空草案）、画布坐标下的部件边界及可随动的投影。
- `replace` 接收完整 `document`；`upsert_group` 按 `group.id` 更新或新增；`remove_group` 按 `groupId` 删除。
- 文档为 `version: 1`、`kind: "physics"`、`fps: 60`、`groups`，可选 `gravity`（默认 `[0,1]`）／`wind`（默认 `[0,0]`）。组包含 `id`、`name`、`inputs`、`pendulum`、`outputs`、`primitives`（组内可覆写 `gravity`/`wind`）。
- 输入含 `param/type/weight`（0–1），可选 `reflect`、`normalization: {min,center,max}`：`x`/`y` 归一化后以悬挂点平移产生惯性（收敛回 0）；`angle` 按角度旋转局部重力方向（`weight: 1` 时稳态摆锤在世界空间保持垂直向下）。摆段含 `length/mobility/delay/acceleration`。
- 输出含 `id/vertex/scale/weight`，可选 `type: angle/x/y`、`reflect`，`vertex` 从 1 起。`type: angle`（默认）读取相邻摆段相对角（弧度），经 `clamp(弧度 * scale * weight, -1, 1)` 输出；`type: x/y` 读取相对静止的位置差。
- 原语含 `partId`、`type`、`anchor`、`maxAngle`（度），可选 `followShadows`（默认开）、`outputX`、`outputY`、`verticalAmplitude`（px），通道可跨组用 `groupId/outputId` 引用。`sway` 支持点或线段锚点，另需单位 `direction`、`fixedRatio`（0–0.7）、`segments`（1–3）；`rigid` 仅接受单点枢轴。
- 角度求值：当段绑定了角度输出通道时，该段网格转角为 `output * maxAngle`（沿段累计并限幅在 `±maxAngle`），因此 `scale = (180 / π) / maxAngle ≈ 57.3 / maxAngle` 时物理摆角与网格转角 1:1 对应（`maxAngle` 仅作安全限幅，不小于歪头上限即可在歪头稳态准确垂直下垂）；若组内未为该段声明角度输出，则直接按 1:1 物理弧度求值。
- 写入先校验配置与极限输出下新增的网格翻折，通过后原子替换并返回各组绑定摘要。失败保留原文件。
