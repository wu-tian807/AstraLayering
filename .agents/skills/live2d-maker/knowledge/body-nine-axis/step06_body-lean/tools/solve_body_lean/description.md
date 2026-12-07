基于 Step 02 已标定的骨架（`rig.json`）与 Step 05 累计模型，确定性求解并烘焙独立的前后迫近参数 `ParamBodyDistance`（`-10 / -5 / 0 / +5 / +10`），完整保留上游已完成的身体 Y、X、Z 轴、`headCoupling` 与 `secondaryCoupling`。工具只写累计模型 `deformers.json` 与前倾求解记录 `lean.json`。

- **空参读取 `{}`**：返回 `revision`、既有 `rig`、角色体态比例 `proportion`（`torsoToHeadRatio`、`headBodyRatio`、`slenderness`）、图层绑定 `parts`、按体态自适应生成的参考初值 `suggestedLean`（`pos` 前倾与 `neg` 轻度后仰），以及已保存的 `solveLean` 与诊断信息。
- **写入须带最新 `revision`**：
  - `assignments`（可选）：在既有骨架归属基础上微调个别图层的 `region` 或 `depth`，不改写上游源文件。
  - `solveLean`：按 `pos`（`+10` 前倾迫近，主表演）与 `neg`（`-10` 轻度后仰，惯性回弹）分别求解并烘焙 `-10 / -5 / 0 / +5 / +10`。支持参数：
    - `headScale`（`0.85–1.38`）：`head_mount` 与整头的等比透视缩放（`pos` 须 `>= 1`，`neg` 须 `<= 1`）。
    - `headDropPx`（`-24..48`）：前景整头（`head_mount`）相对完整颈顶的纵向遮挡偏移（正值让下巴前压并遮挡中上段脖子，不压瘪脖子网格本身；负值用于后仰时略露颈线）。
    - `chestScale`（`0.88–1.30`）与 `pelvisScale`（`0.90–1.20`）：胸肩与腰胯透视缩放；有效放大集中在腰线以上的胸肩与头部（腰胯默认克制在 `~1.01–1.04` 保持下半身稳固，不整体吹大），后仰时宽度基本不缩窄。
    - `torsoCompress`（`-0.08..0.08`）：叠加在躯干透视放大上的轻度俯视纵向微压（建议 `0.01–0.04`，保持胸衣纵横比例舒展、不压扁）。
    - `pelvisDrop`（`-20..40`）：骨盆纵向位移（默认 `0` 保持下半身与双腿稳固不变；非零时双腿按正面透视纵向过渡且双脚锁地）。
    - `depthParallax`（`0–1.5`）：控制前景衣物前后视差与躯干肌肉/软组织反向流动强度（前倾时前胸/锁骨微下压、腰侧后缘/斜方肌微上拱、肩外缘柔和微沉；后仰时前胸/锁骨上提、腰侧微沉）。
    - `armSpreadDeg`（`-12..18`）：双臂围绕肩关节的外展微调（整臂与手掌随肩等比放大保形）。
    - `skirtFollow`（`0–1`）与 `skirtFlare`（`-0.15..0.25`）：裙摆与下肢的纵深跟随及下摆微阔。
    - `footLock`：全身锁脚策略（`both` / `left` / `right` / `none`，默认继承 Step 02）。
- **诊断与安全约束**：求解自动检查局部面积比（`MIN_BODY_JACOBIAN`）、全身双脚锁地误差（`< 0.5px`）、双腿间距与 `head_mount` 非剪切等比缩放范围（`0.82–1.42`），超限时自动限幅并在 `diagnostics.lean` 返回限幅原因、实际幅度比例 `factor`、锁地误差、`headMountScale`、`headMountDropPx`，以及头身比例一致性指标 `headToChestScaleRatio`、`headToPelvisScaleRatio`、`torsoAspectRatio`。
