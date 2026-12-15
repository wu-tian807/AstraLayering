# 嘴部绑定制作与验收

`facial-mouth` 的 `mouth-shape` 使用 `ParamMouthOpenY` 的 `0 / 0.25 / 0.60 / 1` 与 `ParamMouthForm` 的 `−1 / −0.35 / 0 / +1`。默认仍为 `(0.25, 0)`，对应原画微张的 `rest`。15 个其余关键形写入正式形组。参数表、物理与 `vtube.json` 均与本步继承快照逐字节一致。

## 原画与拆层

- 塑形前核对嘴矩阵参考 `/private/tmp/astra-facial-run/.agents/skills/live2d-maker/knowledge/facial-rig/step03_mouth/references/mouth-matrix-4x4.jpg`。保留当前立绘纤细的唇线和高对比口腔，按参考区分撇嘴、圆口、自然和上扬四组轮廓。
- 对照 `/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step02_clean-overlays/facial_parts_manifest.json` 与 `/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step02_clean-overlays/character-facial.kra`，在同一取景下查看合成及独立图层。`upper_lip` 和 `lower_lip` 分别提供上、下接触边和外侧肤色。上缘的白色来自独立 `upper_teeth`，可见边为一整片牙板。暗酒红来自 `mouth_interior`，下缘粉红主要来自 `tongue`。独立 `lower_teeth` 位于原画开口下方。嘴角是唇线与 `face/mouth | 参考开口` 的交会点。组内蒙版已启用，口腔底完整。[拆层对照](review/mouth-materials.png)

## 收口与遮挡

- 原生口腔组蒙版随 `mouth_interior` 的网格变形。开口小到闭合时，两片肤色边逐渐叠合。闭合键把口腔开口压进肤色覆盖内，并将下缘墨线藏在上唇下方，画面只露出一条接触线。口腔底、上牙、下牙和舌头全程保持原有不透明度，牙舌的显隐由蒙版和肤色覆盖决定。
- 开口高度主要由下唇下降提供，上唇中点活动较小。下唇带动相邻下巴肤色，补片的外缘收束在原下颌范围内，并以现有脸底裁切。下颌外轮廓由继承的头部变形控制。撇嘴张开时，下唇遮住原生蒙版拉伸后的边缘。半张和大张用完整上牙板、深色口腔和逐渐露出的舌面区分深度。

## 16 格核对

| `OpenY` | `Form −1` | `Form −0.35` | `Form 0` | `Form +1` |
| --- | --- | --- | --- | --- |
| `0.00` | 嘴角下压，弧线连续 | 嘴角内收，轻微唇峰 | 近水平闭合线 | 嘴角提起，唇线呈浅弧 |
| `0.25` | 下压嘴角，窄口露少量舌面 | 收窄成 U 小圆口，上牙短、舌面窄 | 原画，露出上牙与舌面 | 拉宽成细长 I 微笑，完整上牙填满口缝 |
| `0.60` | 下压嘴角，露出上牙和舌面 | O 圆口，牙缘集中在上方 | 自然 E，下唇下降 | 半张笑，上牙更宽，舌面留在下缘 |
| `1.00` | 倒 D 哭喊，底部较平 | 纵向大 O，嘴角仍收窄 | 自然 A，开口主要向下 | 宽月牙大笑，上牙连贯，牙舌均收在唇内 |

![嘴部 4×4 矩阵](review/mouth-matrix.png)

## 连续过渡与转头

- 四列分别检查 `OpenY=0.03、0.095、0.14、0.20、0.41、0.79`。临近闭口时，口缝从接触线内逐步打开。牙齿与舌头在唇缘内逐步露出，肤色边缘无牙缝、灰色重影或粉色外漏。[近闭过渡](review/mouth-opening-near-closed.png) · [半张与大张过渡](review/mouth-opening-intermediate.png)
- 在四个开度分别检查 `Form=−0.68、−0.18、0.31、0.65`，另查看两条同时改变形状与开度的路径。嘟嘴收窄和微笑拉宽可连续衔接，牙板与舌面贴合开口。[形状过渡](review/mouth-form-intermediate.png) · [双轴过渡](review/mouth-diagonal-intermediate.png)
- 用上游 `ParamHeadInputX/Y` 驱动实际 `ParamAngleX/Y` 到四组 `±30° / ±25°`，逐组比较原画嘴形、闭口笑以及 I、O、哭喊或大笑。口形随下颌中线转动，低头大张时下唇肤色边缘贴合脸底。[斜向转头对照](review/mouth-head-xy.png)
- 462 个开合与形状组合通过不透明度和网格检查。口腔网格最小雅可比为 `0.0310`，其余口部网格最低为 `0.2948`，均高于相应阈值。15 个关键形相对 `rest` 的最大单轴顶点位移为 `16.21–71.15 px`。闭口四键及四个形状插值与隐藏口腔组的对照中，每帧至多 2 个像素相差 1 级。复位恢复原画几何，WebGL 对照的最大通道差值为 1 级，无明显像素差异。制作工具的闭口接触与默认帧复核无诊断。
