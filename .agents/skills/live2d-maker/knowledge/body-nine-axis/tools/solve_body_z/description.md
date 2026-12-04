基于 Step 02 已标定的骨架（`rig.json`）、Step 03 的身体方案（`plan.json`）与 Step 04 累计模型，确定性求解并烘焙身体 Z 轴（`ParamBodyAngleZ` 的 `-10 / -5 / 0 / +5 / +10`），同时完整保留上游已完成的身体 Y 轴与 X 轴。工具只写累计模型 `deformers.json` 与 Z 轴求解记录 `z.json`。

- **空参读取 `{}`**：返回 `revision`、`plan`（`deformationStyle`、`binding`、`reason`）、既有 `rig`、图层绑定 `parts`、当前 `headCoupling`、已有 `solveZ` 或参考初值，以及诊断信息。
- **写入须带最新 `revision`**：
  - `assignments`（可选）：在既有骨架归属基础上微调个别图层的 `region` 或 `depth`，不改写上游源文件。
  - `headCoupling`（可选）：设置模型自带的 Z 轴头身联动增益 `z`（`0–1`，表示头部歪满时身体 Z 走到满程的比例，默认 `1`）及跟随缓动 `lagMs`（`0–500`），写入 `deformers.json`。
  - `solveZ`：求解并烘焙 `ParamBodyAngleZ` 的 `-10 / -5 / 0 / +5 / +10`。方向按 `plan.binding.z` 自动映射极性（`forward` 时 `+10` 向右倾、`reverse` 时 `+10` 向左倾，`-10` 自动对称取反）。参数包括胸腔侧倾角 `chestTiltDeg`（`0–18°`）、骨盆侧倾角 `pelvisTiltDeg`（`-12..12°`，正值与胸腔同向适配 `c_sway` / `upright`，负值与胸腔反向顶胯适配 `s_curve`）、骨盆横向重心位移 `pelvisShiftX`（`-80..80px`，正值同向顺移，负值反向顶胯，配合锁脚拉出清晰的双腿重心转移）、颈部与 `head_mount` 延续倾角微调 `neckTiltDeg`（`-10..8°`）、双臂重力垂落补偿 `armGravity`（`0–1`，保持手臂与手掌刚体等比不变大小，并随重力自然微垂不僵硬翘起）、裙摆跟随 `skirtFollow`（`0–1`，向下摆顺势舒展跟摆）与全身锁脚 `footLock`（默认继承 Step 02）。左右不对称时可用 `neg`（`-10`）/ `pos`（`+10`）覆盖单侧。
- **诊断与安全约束**：求解自动检查局部面积比（`MIN_BODY_JACOBIAN`）、全身双脚锁地误差（`< 0.5px`）、双腿间距和 `head_mount` 实际倾角，超限时自动限幅并在 `diagnostics.z` 返回限幅原因、实际幅度比例 `factor`、关节角、锁地误差与 `headMountTiltDeg`。
