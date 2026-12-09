读取或编辑当前步骤的 `physics.json`。可绑定范围来自已完成的九轴模型。

- `inspect` 返回当前文档（缺失时为空草案）、脸部参考高度 `headHeight`（画布 px，可用于按分辨率尺度匹配 `verticalAmplitude`）、画布坐标下的部件边界及可随动的投影。
- `replace` 接收完整 `document`；`upsert_group` 按 `group.id` 更新或新增；`remove_group` 按 `groupId` 删除。
- 文档为 `version: 1`、`kind: "physics"`、`fps: 60`、`groups`，可选 `gravity`（默认 `[0,1]`）／`wind`（默认 `[0,0]`）。组包含 `id`、`name`、`inputs`、`pendulum`、`outputs`、`primitives`（组内可覆写 `gravity`/`wind`）。
- 输入含 `param/type/weight`（0–1），可选 `reflect`、`scale`（0–1000，默认 1，仅对 `x`/`y` 平移生效，用于放大转头／俯仰的瞬时平移惯性而不破坏歪头重力的 1:1 稳态；横向摆角驱动强度随 `scale / pendulum[0].length` 增长）、`normalization: {min,center,max}`：`x`/`y` 归一化后以悬挂点平移产生惯性（收敛回 0）；`angle` 按角度旋转局部重力方向（`weight: 1` 时稳态摆锤在世界空间保持垂直向下）。摆段含 `length/mobility/delay/acceleration`。运行时身体带动头挂点产生的世界位移与倾角会自动注入，无需在配置中绑定身体参数。
- 输出含 `id/vertex/scale/weight`，可选 `type: angle/x/y`、`reflect`，`vertex` 从 1 起。`type: angle`（默认）读取相邻摆段相对角（弧度），经 `clamp(弧度 * scale * weight, -1, 1)` 输出；`type: x/y` 读取相对静止的位置差。
- 原语含 `partId`、`type`、`anchor`、`maxAngle`（度），可选 `followShadows`（默认开）、`outputX`、`outputY`、`verticalAmplitude`（px），通道可跨组用 `groupId/outputId` 引用。若省略 `outputY` 且设置 `verticalAmplitude > 0`，自动由与摆链同节数、同阻尼节奏的多段纵向阻尼弹簧驱动（响应 `y` 输入及运行时头挂点世界纵向运动，无需额外斜重力组）。`sway` 支持点或线段锚点，另需单位 `direction`、`fixedRatio`（0–0.7，弯曲从该边界处平滑由零起弯，仅覆盖发根或发饰压住的固定贴头段即可把主体与发梢充分释放给弹性摆动）、`segments`（1–3），可选 `flare`（0–10，受风外扩系数；使用内建纵向通道时默认 `1.8`，让发束在下坠受风时做结构性外扩蓬松、回落时柔和收拢，而非单纯垂直拉长）；`rigid` 仅接受单点枢轴；`jelly` 适用于发根／结心单点锚定、靠自身弹性撑起或蓬松回弹的立体／上翘／柔韧结构（如呆毛、翘发、丸子头、蝴蝶结、绒球、软花饰、弹性耳尖），接收单点附着中心 `anchor`，另需 `squash`（0–0.35，外缘近似保形挤压伸展幅度）、`maxAngle`（0–45，外缘软摆上限），可选 `fixedRatio`（0–0.7，默认 0.18，根部／结心固定核半径占比）。
- 角度求值：当段绑定了角度输出通道时，该段网格转角为 `output * maxAngle`（沿段累计并限幅在 `±maxAngle`），因此 `scale = (180 / π) / maxAngle ≈ 57.3 / maxAngle` 时物理摆角与网格转角 1:1 对应（`maxAngle` 仅作安全限幅，不小于歪头上限即可在歪头稳态准确垂直下垂）；若组内未为该段声明角度输出，则直接按 1:1 物理弧度求值（`jelly` 在 `±maxAngle` 内平滑软限幅）。
- 写入先校验配置与极限输出下新增的网格翻折，通过后原子替换并返回各组绑定摘要。失败保留原文件。
