读取或编辑当前步骤的 `physics.json`。可绑定范围来自已完成的九轴模型。

- `inspect` 返回当前文档（缺失时为空草案）、脸部参考高度 `headHeight`（画布 px）、画布坐标下的部件边界及可随动投影。
- `replace` 接收完整 `document`；`upsert_group` 按 `group.id` 更新或新增；`remove_group` 按 `groupId` 删除。
- 文档为 `version: 1`、`kind: "physics"`、`fps: 60`、`groups`，可选 `gravity`（默认 `[0,1]`）／`wind`（默认 `[0,0]`）。组含 `id`、`name`、`inputs`、`pendulum`、`outputs`、`primitives`（组内可覆写 `gravity`/`wind`）。
- 输入含 `param/type/weight`（0–1），可选 `reflect`、`scale`（0–1000，默认 1，仅缩放 `x`/`y` 平移加速度，不改变 `angle` 稳态）、`normalization: {min,center,max}`：`x`/`y` 归一化后产生悬挂点平移惯性（稳态归零）；`angle` 按角度旋转局部重力方向（`weight: 1` 时稳态摆锤沿世界重力方向）。摆段含 `length/mobility/delay/acceleration`；运行时头挂点世界位移与倾角自动注入。
- 输出含 `id/vertex/scale/weight`，可选 `type: angle/x/y`、`reflect`，`vertex` 从 1 起。`type: angle`（默认）读取相邻摆段相对角（弧度），经 `clamp(弧度 * scale * weight, -1, 1)` 输出；`type: x/y` 读取相对静止的位置差。
- 原语含 `partId`、`type`、`anchor`、`maxAngle`（度），可选 `followShadows`（默认开）、`outputX`、`outputY`、`verticalAmplitude`（px），通道可跨组用 `groupId/outputId` 引用。省略 `outputY` 且 `verticalAmplitude > 0` 时，由与摆链同节数、同阻尼节奏的内建纵向阻尼弹簧驱动（响应 `y` 输入与头挂点世界纵向运动）。
  - `sway`：点或线段锚点，需单位 `direction`、`fixedRatio`（0–0.7，起弯边界占比）、`segments`（1–3），可选 `flare`（0–10，内建纵向通道默认 `1.8`，纵向位移触发的外扩系数）。
  - `rigid`：单点枢轴，刚体旋转与平移。
  - `jelly`：单点 `anchor`，需 `squash`（0–0.35，外缘近似保形挤压伸展幅度）、`maxAngle`（0–45），可选 `fixedRatio`（0–0.7，默认 `0.18`，固定核半径占比）。
- 角度求值：绑定角度输出通道时，网格转角为 `output * maxAngle`（沿段累计并限幅在 `±maxAngle`，`scale = (180 / π) / maxAngle` 为 1:1 映射）；未声明角度输出时直接按 1:1 物理弧度求值（`jelly` 在 `±maxAngle` 内平滑软限幅）。
- 写入前校验 schema、引用范围与极限输出下新增的网格翻折，通过后原子替换并返回各组绑定摘要；失败保留原文件。
