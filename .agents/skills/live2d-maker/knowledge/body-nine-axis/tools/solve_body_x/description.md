基于 Step 02 已标定的骨架（`rig.json`）与 Step 03 的身体方案（`plan.json`），确定性求解并烘焙身体 X 轴（`ParamBodyAngleX` 的 `-10 / -5 / 0 / +5 / +10`），同时完整保留上游已完成的身体 Y 轴与既有其他轴向。工具只写累计模型 `deformers.json` 与 X 轴求解记录 `x.json`。

- **空参读取 `{}`**：返回 `revision`、`plan`（`deformationStyle`、`binding`、`reason`）、既有 `rig`、图层绑定 `parts`、当前 `headCoupling`、已有 `solveX` 或参考初值，以及诊断信息。
- **写入须带最新 `revision`**：
  - `assignments`（可选）：在既有骨架归属基础上微调个别图层的 `region` 或 `depth`（`front` / `mid` / `back` 或像素深度），用于调整前后景转体视差，不改写 Step 02 源文件。
  - `headCoupling`（可选）：设置模型自带的 X 轴头身联动增益 `x`（`0–1`，表示头部转满时身体 X 走到满程的比例，默认 `1`）及跟随缓动 `lagMs`（`0–500`，默认 `110`），写入 `deformers.json`。
  - `solveX`：求解并烘焙 `ParamBodyAngleX` 的 `-10 / -5 / 0 / +5 / +10`。方向按 `plan.binding.x` 自动映射极性（`forward` 时 `+10` 向右转体、`reverse` 时 `+10` 向左转体，`-10` 自动对称取反）。参数包括胸腔转角 `chestTurnDeg`（`0–26°`）、骨盆转角 `pelvisTurnDeg`（`-20..24°`）、横向重心位移 `torsoShiftX`（`-50..50px`）、前后深度视差倍率 `parallaxScale`（`0–2`）、弱透视强度 `perspective`（`0–1`，用于克制的近大远小与远侧收窄，不吹胀近侧轮廓）、细微纵向透视 `verticalPerspective`（`0–1`，克制保持肩线与下摆稳重）、双臂绕肩关节刚体微摆角 `armSwingDeg`（`0–14°`，保持手臂与手掌原有比例不变大小）、裙摆跟随 `skirtFollow`（`0–1`）、裙摆包转随动 `skirtSweep`（`0–1`）与全身锁脚 `footLock`（默认继承 Step 02）。左右不对称时可用 `neg`（`-10`）/ `pos`（`+10`）覆盖单侧。
- **诊断与安全约束**：求解自动检查局部面积比（`MIN_BODY_JACOBIAN`）、全身双脚锁地误差（`< 0.5px`）和双腿间距，超限时自动限幅并在 `diagnostics.x` 返回限幅原因、实际幅度比例 `factor`、关节角和锁地误差。
