# Step02 默认表情核验

默认正脸干净自然，无须关闭特殊表情图案。Krita 渲染的正脸特写已用 `view_bitmap` 放大检查，并与实际图层和清单比对。`groups.special` 为空，脸部图层中未发现替换瞳孔、特殊眼部覆盖层、独立红晕、汗滴、泪滴或其他表情符号。清单中的 21 个基础眼、眉、嘴部件均处于原有可见状态。 [character-facial.kra](/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step02_clean-overlays/character-facial.kra) · [facial_parts_manifest.json](/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step02_clean-overlays/facial_parts_manifest.json)

双颊渐变腮红和画面左侧的粉色颊标都绘在 `face/face_base` 中，与原画对应。正脸仍呈现常规虹膜、高光、上眼睑投影，以及刘海上的爱心和十字发夹。 [原画](/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/input/original.png)

**隐藏图层列表为空（0 层）。** KRA 与上游 Step01 画稿逐字节一致。`deformers.json`、`parameters.json`、`physics.json`、`vtube.json` 和 `shadows.json` 的 SHA-256 均与核验前一致。

![Krita 渲染的默认正脸](review/front-face.png)
