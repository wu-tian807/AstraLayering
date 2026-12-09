使用保存后的 KRA 材质、累计九轴模型和当前 `physics.json` 渲染 PNG，返回图片及保存路径。

- `mode: anchors` 绘制锚点、方向、固定区边界、`jelly` 固定核与影响半径、单点枢轴及部件 ID。可选 `x/y/z`（角度，默认正面）、`groups`、`partIds`；筛选仅作用于锚点标记。
- `mode: motion` 接收头部姿态轨迹 `path: [{ x, y, z, durationMs }, ...]`（2–12 项）与可选 `frames`（2–9，默认 6），以 60 Hz 模拟并按等时间步长输出 2×N / 3×N 连续帧网格，返回 `headHeight`（px）、各帧姿态、摆段角度、各原语网格转角（度）、纵向位移（px）与 `jelly` 挤压量，以及通道输出与峰值百分比。可用 `groups` 限定显示哪些组的摆动；跨组驱动通道仍参与求解。
- 两种模式均支持 `crop: [x,y,width,height]`（原画布坐标）和 `scale`（0.25–8）。
