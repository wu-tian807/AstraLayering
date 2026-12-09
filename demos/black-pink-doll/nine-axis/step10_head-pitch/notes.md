## up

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


## down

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
