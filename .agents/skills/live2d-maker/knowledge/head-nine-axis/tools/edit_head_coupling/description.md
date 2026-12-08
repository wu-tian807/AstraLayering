查看角色头部合成图与物理分组摘要、按前端同源渲染管线（`HeadNineAxisRenderer` + `PhysicsSimulation` + `evaluateHeadCoupledPose` + `lagMs` 随动平滑）预览任意关键帧或连续头部 `X-Y` 摆动轨迹，以及校验并保存 `coupling.json`。

- **1. 静图与摘要模式**（空参，或仅传顶层 `crop: [x, y, w, h]`、`scale: 0.25..8`）：返回已保存 KRA 的角色合成预览图、各参数合法区间、`angleLimits`（当前头部 `x/y/z` 角度范围）、`step13_head-physics` 物理分组摘要，以及当前已保存的 `coupling.json`（若存在）。
- **2. 提交并渲染验证模式**（传入以下 5 个字段，可选附带 `preview`；不可混用顶层 `crop`/`scale`）：
  - `headXYToZ`（`0 ~ 1`）：斜向 `X·Y → Z` 歪头增益，作用在 `ParamAngleZ` 行程上。
  - `curve`（`0.5 ~ 2`）：斜向乘积 `|nx·ny|^curve` 的响应曲线指数（`< 1` 中段起势更快、`1` 线性球面、`> 1` 中心缓入更平滑）。
  - `headXToZ`（`-0.3 ~ 0.3`）：纯水平转头 `X → Z` 的微歪增益（`0` 为水平转头不歪头）。
  - `lagMs`（`0 ~ 150`）：头部诱导 Z 轴的随动平滑时间（毫秒，`0` 为即时跟随）。
  - `reason`：简明中文说明。
  - 校验通过后原子写入 `nine-axis/step14_head-coupling/coupling.json`，并自动渲染一张 2×4 验证联图（默认 `preview.mode = "overview"`；若传入自定义 `preview` 则按该配置渲染），返回 `{ saved: true, coupling, preview }` 与联图。
- **3. 仅预览 / 轨迹试看模式**（传入 `preview` 且不传 `reason`，不可混用顶层 `crop`/`scale`）：不修改 `coupling.json`，使用本次传入的参数（缺省字段沿用已保存 `coupling.json`）按 Studio 同源 60Hz 渲染，返回 `{ saved: false, candidate, preview }` 与联图。
  - `preview.mode`：
    - `"overview"`（默认）：上排 4 帧为左侧跨越 `Y=0` 的 60Hz 连续点头轨迹（含 `lagMs` 随动滞后与头发/饰品物理），下排 4 帧为纯左/正面/纯右/右上稳态关键帧。
    - `"diagonal"`：60Hz 连续斜向扫动轨迹（左上 → 右下 → 稳态）。
    - `"horizontal"`：60Hz 连续水平摇头轨迹（纯左 → 纯右 → 回中），检查 `headXToZ` 与发束摆动。
    - `"keyframes"`：按 `preview.frames: [{ x, y, label? }]`（1~12 帧）渲染指定姿态的稳态关键帧。
    - `"trajectory"`：按 `preview.trajectory: [{ x, y, durationMs?, holdMs?, label? }]`（1~16 个航点，单段 `durationMs`/`holdMs` 各 `0..2000`，总时长 `≤ 8000ms`）以 60Hz 线性插值 `X-Y` 模拟真实摆动与 `lagMs` 滞后、物理跟动，按 `preview.sampleCount`（`2..12`，默认 `8`）采样输出连续帧联图。
  - `preview.crop` / `preview.scale`（`0.25..4`）：可选裁剪与缩放；每帧标题标出时间戳、`X / Y / Z` 实际角度及滞后目标 `→targetZ`。
