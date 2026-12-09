# 完整头部抬头

完成 `X=0°、Y=+25°` 的头发、头饰和关联投影承载。作者文件 `nine-axis/step10_head-pitch/up/head-up.json` 与本方向累计发布文件 `nine-axis/step10_head-pitch/up/deformers.json` 一致。像素来自模型的 `source.document`，绑定的 KRA 为 `nine-axis/step09_head-accessories/character-nine-axis.kra`。

## 承载与对照

- 以 `nine-axis/step02_video/upper-body.png` 和 `nine-axis/step03_frames/up.png` 在同一画布坐标对照。`nine-axis/step02_video/up.mp4` 是下载记录。动画复核使用上游已恢复的 `nine-axis/step03_frames/workspace/recovered-video/up.mp4`，端点参考来自第 44 帧，中段核对第 32 帧，采用已有选帧的 1263 px 视框和 `(-1,+14)` px 偏移。
- `nine-axis/step10_head-pitch/up/outline/` 保存原画布坐标的描线与接点。两束贴脸发先经 `inspect` 核对颊侧内缘、短梢和外缘，再拟合到 4×4 承载。深色和银色短梢分别上收约 30 和 27 px。颊缘、短梢及外缘各段的拟合平均偏差都小于 1 px。原色中左右短梢均贴着颊外过渡，耳缘在短梢下露出，腮红留白连续。 [深色短梢](review/trace-short-dark.png) · [银色短梢与分缝](review/trace-short-silver.png)
- 以前发分缝、银发内弧和深发桃红发流定位头球，再对齐后冠外弧与双耳后的盖量。抬头时中缝与面部中轴相接，银发高光沿弧面延续，褶边随下缘露出，马尾的发根留在褶边下。两枚发夹按各自的银发挂点做微量透视修正。参考视框以下的马尾沿可见段的位移平顺延伸。 [头顶分缝](review/up-crown.png) · [端点独显与全头原色](review/up-color.png)
- 五层发束投影分别随对应刘海或贴脸发承载，动态裁到脸底。十字和爱心投影随对应发夹承载，动态裁到银色刘海。投影开关改变额角、颊侧及银发夹下的明暗，青色合成外缘叠图逐像素一致。发冠、耳后与发流的明暗主要来自原画纹理，开关投影时均可辨认。 [投影开关](review/up-shadows.png)

## 复核

- 正面、中段和端点均用 `reference + edge` 检查。回看 `Y=0、6.25、12.5、18.75、25` 的原色合成及 `X=−30、−15、+15、+30` 的原有转面。沿 `Y=0…25` 每 0.25° 采样 44 个受本轮影响的合成网格，每格细分四份，未检出翻折。 [正面轮廓](review/front-edge.png) · [中段轮廓](review/mid-edge.png) · [抬头轮廓](review/up-edge.png) · [抬头过渡](review/front-to-up.png) · [左右转面](review/yaw.png)
- 保存前后 98 个节点逐项核对。仅 15 个承载写入正 Y 端点，脸部、脖子、图层绑定、原生层序、四角关键形和另一方向的作者数据逐项一致。`Y=0` 从 `X=−30` 到 `+30` 每 0.5° 的网格坐标逐点相同。工具限定本方向的俯仰预览，低头以数据对照复核。中心负 Y 半程、端点和两个负 Y 角点的求值坐标与制作前逐点一致。
- 供上游参考。银发分缝上端在原画布放大预览中仍有细浅边，耳后后发底缘有几枚细碎发尖。脸部沿用上游张口表情，抬头实帧是闭口微笑。常规尺寸下这些差异不影响头部转面与遮挡。
