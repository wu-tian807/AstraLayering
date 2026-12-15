# Step01 五官画稿审计

已复开 [character-facial.kra](/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step01_artwork/character-facial.kra)，并对照 [初始五官清单](/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step01_artwork/facial_parts_manifest.json) 核对正面合成与独立图层。初始清单的基础部件齐全，实际画稿需要分离上睫毛和补齐唇部遮盖结构。

- **双眼。** 两侧均有完整眼白、含瞳孔且向上眼睑后延伸的常规虹膜、独立高光与眼睑折痕。新增 `face/eyes/eye_left/upper_eyelashes` 和 `face/eyes/eye_right/upper_eyelashes`，分别紧邻同侧 `upper_eyelid` 上方。沿原有外角上挑尖与下垂尖、内角分叉的根部拆分，根部保留短搭接，主弧连贯。复开后的双眼合成与原稿相比，8 位通道值最大相差 1。
- **眉毛与表情。** `eyebrow_left`、`eyebrow_right` 各自独立，眉尾按原画收入刘海。图层树和正面合成中均未发现独立的特殊表情图案。保留脸底的原画腮红和头发上的爱心发夹。
- **睫毛投影。** `lid-left-eye` 和 `lid-right-eye` 均能按原 UUID 对上 KRA。分别切换投影图层核验，影子确实落在同侧眼白与虹膜上，边缘受原有裁切约束。沿用 [shadows.json](/Users/wutian/Desktop/coding/AstraLayering/.run/black-pink-doll-facial-v2/facial-rig/step01_artwork/shadows.json)。
- **嘴部。** 原上下唇只有描线。以 Krita 导出的正面与原嘴特写为 ImageGen 参考，从生成稿抠取透明部件并在原图层上修整 `upper_lip`、`lower_lip`、`mouth_interior`、`upper_teeth`、`tongue`。以原嘴角和唇缘定位，参考开口位于画布 `x=1309–1382, y=883–922`。上唇向上铺设贴合脸底的肤色，覆盖延长后的上牙根与口腔上沿。下唇用 U 形肤色包住嘴角和口腔下沿。上牙紧贴唇线，舌面沿下弧，原 `lower_teeth` 保留在下唇后。更新 `face/mouth | 参考开口` 的透明蒙版内容，保留原图层 UUID 与层级。
- **复核。** 对照默认开口、临时关闭口腔裁切、局部加宽开口和上下唇合拢的静态试片，检查牙根、嘴角与牙舌遮挡。默认开口及加宽试片的上牙与上唇线之间无暗缝，合拢时口腔内容可完整遮住。此次验证限于画稿，正式开合关键形由后续步骤制作。

![KRA 复开后的正面脸部](review/face.png)

![双眼细节](review/eyes.png)

![嘴部细节](review/mouth.png)
