使用保存后的 KRA 材质、累计九轴模型和当前 `physics.json` 渲染 PNG，返回图片及保存路径。

- `mode: anchors` 绘制锚点、方向、固定区边界、`jelly` 固定核与影响半径以及单点枢轴，附部件 ID。可选 `x/y/z`（角度，默认正面）、`groups` 和 `partIds`；筛选仅作用于锚点标记。
- `mode: motion` 要求 `preset: yaw | pitch | roll`。以 60 Hz 模拟，横向拼出静止、峰值、反向或回弹、稳态四帧，并返回各帧姿态、摆段角度、各原语实际网格转角（度）、纵向位移（px）与 `jelly` 挤压量，以及通道输出与峰值百分比。可用 `groups` 限定显示哪些组的摆动；跨组驱动通道仍参与求解。
- 两种模式均可用 `crop: [x,y,width,height]`（原画布坐标）和 `scale` 控制取景与倍率。
