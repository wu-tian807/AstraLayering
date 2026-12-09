# 完整头部低头

低头端点为 X=0°、Y=−25°。已保存作者模型 `nine-axis/step10_head-pitch/down/head-down.json`。同目录的 `nine-axis/step10_head-pitch/down/deformers.json` 与作者模型一致。画稿来自模型 `source.document` 指向的 `nine-axis/step09_head-accessories/character-nine-axis.kra`。

## 制作

- 在 15 个 `pitch/*` 承载上写入低头端点。脸底、下颌、双耳、五官和脖子继承上游，身体固定。逐项核对原有 X 键、正面、抬头和已有斜角键、父子关系、动态裁切及 UUID 绑定与层序，KRA 的 SHA-256 与制作前一致。
- 在 `nine-axis/step10_head-pitch/down/outline/` 保存发缘、发尖、发流和头饰挂点的 15 份画布坐标描线。双侧贴脸短梢拟合前用原生 alpha 与参考聚焦叠图核对。低头时两梢沿颊缘外侧保留厚度与腮红留白，发侧遮住双耳，耳后后冠收在下颌后。按发缝与高光校正银侧前发、深侧挑染和后冠搭接，额前分缝与脸部沿正中俯转。两侧褶边覆盖各自的马尾根，跨出参考视框的马尾下段沿现有发流延续，保持原有尖梢和层次。
- 五层刘海与贴脸发投影随各自发束，取当前脸底 alpha 裁切。两层发夹投影随十字与爱心各自变形，取当前银色刘海 alpha 裁切。对比正面、Y=−12.5°、低头端点的开关原色图，核对额角、颊缘和发夹受影位置。端点投影开关的青色轮廓叠图逐像素一致。发冠与耳后发片的原画明暗、高光随贴图变形。

## 对照与验收

- 正面和低头参考分别为 `nine-axis/step02_video/upper-body.png` 和 `nine-axis/step03_frames/down.png`。参考动画 `nine-axis/step02_video/down.mp4` 在工程中保存为视频链接记录，本轮读取提帧阶段已下载的 `nine-axis/step03_frames/workspace/recovered-video/down.mp4` 核对发冠、褶边和马尾根的运动。端点使用上游注册好的第 72 帧。
- 用统一画布视框 `[714, 54, 1263, 1263]` 查看本轮独显、整头原色及青色外缘叠图，复查正面至端点的四分点和原有 X=±15°、±30°。采用同一网格求值器，以 0.5° 步长采样低头轴全程的 44 个承载或随动部件。四分网格的三角形均保持正面积。正面和上述四个 X 采样姿态与制作前逐点一致，程序的方向交付校验通过。
- 上游参考事项。视频端点是闭口浅笑，模型保留上游开口表情。放大时中央弧发内侧可见一点继承的细暖边，银侧后发和马尾尖有原稿细暗线，正常观看尺寸下不影响搭接与丝束走向。

[深色短梢叠图](review/short-dark-trace.png) · [银色短梢叠图](review/short-silver-trace.png) · [本轮独显](review/isolated.png) · [低头原色](review/down.png) · [端点轮廓](review/down-edge.png)

[低头过渡](review/pitch.png) · [原有左右姿态](review/yaw.png) · [完整马尾](review/full-ponytails.png) · [投影开关](review/shadow-toggle.png)
