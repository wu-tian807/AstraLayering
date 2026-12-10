# 人物分层与补全

交付 2736 × 4096 人物原画工程，66 个普通绘画层按深度从后到前排列。Krita 原生结构包括 3 个开合组和 3 个透明度蒙版。[character-depth.kra](raster-layering/step01/character-depth.kra) · [透明合成 PNG](raster-layering/step01/character-depth.png)

画布、姿态和颜色对照使用上游 `base-subject.png`。部件按完整 ID 单独制作、等比配准。本轮重生成双眼眼白、画面左耳、后发的耳侧区、底躯干衣面和画面右手食、中指。其余修改以同部件的原画局部取样和 Krita 原生笔刷为主。[当前整图对照](repair-02-evidence/full-comparison.png) · [配准与生成文件记录](raster-layering/step01/workspace/registered/manifest.json)

## 组装与逐件核对

根据第二轮复核的位置逐项检查 36 处。原画布像素下比对双眼睫缘、眼白转折、虹膜亮区及独立高光。眼内组启闭检查过，另独显右睑褶和隐藏口部检查脸底。[画面左眼](repair-02-evidence/screen-left-eye.png) · [画面右眼](repair-02-evidence/screen-right-eye.png) · [独立睑褶](repair-02-evidence/right-crease-closed.png) · [脸底](repair-02-evidence/clean-face-without-mouth.png)

肩、双肘、腕掌、手指、腰胯都按原有深度叠放。局部参考和返修后的独显、隐藏上层和合成使用同一坐标。[证据坐标和图层](repair-02-evidence/regions.json) · [完整人物](repair-02-evidence/full-comparison.png)

## 形状与接缝修画

- 嘴口仍由原来的一张共用蒙版控制。底腔已经补为连续的独立腔面，上齿仅有牙面，深度 390 的整排下齿仍在默认的下唇后。参考张口幅度增加时可见完整下齿。[口部开合](repair-02-evidence/R10-mouth-aperture.png)
- 参考层级内修整了左耳内根的伸入量、银白发钩的原位回锋、躯干两肩藏在臂后的形体、腕掌搭接与卷指末端、裆底包边。各自以绘画层保存。左右手和左右眼白独立制作，使用各自坐标与部件配准。
- 预先标注的多深度部件为 0，本轮新增多深度部件为 0。当前项目的 part ID、图层名与 UUID、实际父组和层次与上游相符。

## 原生开合与默认显隐

| 所属组或层 | 所属 UUID | 蒙版名 | 蒙版 UUID | 控制区域与参考姿态 |
| --- | --- | --- | --- | --- |
| face/eyes/eye_left ｜ 开合组 | `{b1aa629d-16bb-4ca2-9e57-bae3ab003b5f}` | face/eyes/eye_left ｜ 参考睁眼 | `{6eada706-6f3b-41d1-b15c-0b3e96499234}` | 画面右眼上睑内缘和眼白下沿围成同一开口，共同控制眼白、虹膜和一枚高光。默认睁眼。 |
| face/eyes/eye_right ｜ 开合组 | `{94358cc0-7f70-4909-96d5-c19a5bd22477}` | face/eyes/eye_right ｜ 参考睁眼 | `{504b8214-f69c-4ac4-a44b-9538b445a1db}` | 画面左眼上睑内缘和带外下角缺口的眼白下沿围成同一开口，共同控制眼白、虹膜和两枚高光。默认睁眼。 |
| face/mouth ｜ 开合组 | `{41afac64-50aa-4651-aa71-b88479b34961}` | face/mouth ｜ 参考开口 | `{e91a5245-7416-42c4-a59f-85d1af90ad22}` | 上下唇沿在两侧嘴角围住的区域。口内底腔、舌、上下齿共用。默认微笑开口。有效选择区域 `[1311, 887, 70, 35]`。 |

`choker/choker_back` 在默认姿态由颈部与前颈圈覆盖。独显和切换叠层核对过后圈纹理与实际遮挡。

## 图层映射

绘画层使用下表的原始 part ID 作为原生图层名。下表深度为 KRA 的实际次序。所有绘画均为逐件制作，组中的子层仍有各自的原生 UUID。

| 原 part ID 和实际图层名 | 原生 UUID | 深度 | 区域与层序理由 | 绘画来源 |
| --- | --- | ---: | --- | --- |
| `hair/ponytail/ponytail_left/outer_lock` | `{b28e7bd9-759f-47b8-aafb-a6e9d698a551}` | 10 | 画面右侧外翻银灰发面在中段与 hair/ponytail/ponytail_left/main_lock 分出开隙，下端回弯伸到主束长梢之后。根也在同侧发饰下缘之后。 | 该部件独立生图 |
| `hair/ponytail/ponytail_right/outer_lock` | `{8663bf4b-d654-40f1-acf6-39dec85c618b}` | 20 | 画面左外弧绕开中段空隙后向内回弯，在 hair/ponytail/ponytail_right/main_lock 的下延长梢后收束。 | 该部件独立生图 |
| `hair/ponytail/ponytail_left/main_lock` | `{d7d22fdf-9f56-41ab-aaeb-dc3e216e0a68}` | 30 | 褶边下靠臂宽束的长梢在下段盖住 hair/ponytail/ponytail_left/outer_lock。根在 head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_left/ruffled_panel 后，靠内发面在 arms/arm_left/upper_arm 后。 | 该部件独立生图 |
| `hair/ponytail/ponytail_right/main_lock` | `{45aee463-4f15-4682-ab5a-fb63a93f2b1c}` | 40 | 画面左侧靠臂宽面向下延成前长梢，盖住 hair/ponytail/ponytail_right/outer_lock 的回弯。下缘在 arms/arm_right/forearm 的肘外缘后，根在 head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_right/ruffle 后。 | 原生图与新单件生图局部结合，按可见区取样 |
| `hair/back_hair` | `{72e46c61-1947-451b-9ced-c52f5104e21c}` | 50 | 贴头后缘和耳后发尖在脸、耳、颈后。两侧扎点藏在头侧和褶饰下，贴头后脑面承接马尾向内的根余量，与两侧外垂的可见马尾保持各自轮廓。 | 本轮以单件生图替换耳后局部，原生描线接回短分缕 |
| `head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_left/ruffled_panel` | `{4788fb8f-96b0-46fa-acda-39b8c2f4bd41}` | 60 | 画面右侧浅褶及黑包边的下缘压住 hair/ponytail/ponytail_left/main_lock 的扎根，内缘伸入同侧 front_flap 和 hair/side_hair/side_hair_left 下。 | 该部件独立生图 |
| `head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_right/ruffle` | `{b77dab6f-d734-4587-ad9a-cd25e51f1b5c}` | 70 | 画面左侧浅褶的下包边盖 hair/ponytail/ponytail_right/main_lock，靠头端在同侧 front_panel 与 hair/side_hair/side_hair_right 后。 | 该部件独立生图 |
| `head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_left/front_flap` | `{72f41971-0568-42e7-8788-32726f788d72}` | 80 | 黑饰片折下的斜缘覆盖 head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_left/ruffled_panel，靠头端伸入 hair/side_hair/side_hair_left 下。 | 该部件独立生图 |
| `head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_right/front_panel` | `{30eaf6c2-b6cc-4143-8b00-7b6bc127afb6}` | 90 | 左画面黑饰片折下缘覆盖 head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_right/ruffle，内端被 hair/side_hair/side_hair_right 挡住。 | 该部件独立生图 |
| `choker/choker_back` | `{054feca0-a201-4cd5-b442-01319ad03b69}` | 100 | 颈圈后半环沿两侧绕到 neck 后，与 choker/choker_front 在颈侧搭接。参考中后环整体由颈和前环遮住，保留完整后环深度。 | 该部件独立生图 |
| `legs/leg_left` | `{f36c3fe2-08dd-4c53-a529-8cef571b38ea}` | 110 | 画面右侧裸露大腿从 pelvis 的连体服弧形腿口下露出，完整髋端藏在腿口包边下。长袜、粉条和完整足趾随本腿。 | 保留独立生图髋部补画，原图袜面取样配合收边 |
| `legs/leg_right` | `{65432093-19ab-489e-a45c-d5b5602c2ad2}` | 120 | 画面左侧大腿根伸入 pelvis 的左画面腿口下，外髋到内胯的衣缘在腿根之前。膝以下与对侧腿有分隙。 | 保留独立生图髋部补画，原图袜面取样配合收边 |
| `pelvis` | `{0e4f3f12-fdd6-42a8-8fa3-0012d15f0149}` | 130 | 浅色连体服下段持有两条腿口外缘和包边，压在 legs/leg_left、legs/leg_right 的髋端之前。上端圆弧搭接伸入 body/torso 的腰腹收窄面下，腹前两条纵缝在无横缝的腰处续接。 | 该部件独立生图，局部原画取样 |
| `arms/arm_left/hand/middle_finger` | `{e01990fa-1b4a-4b11-ad9b-49ef60869460}` | 140 | 画面右手叠指中从食指露缘下续出，中段被 arms/arm_left/hand/thumb 遮挡，右缘收在 arms/arm_left/hand/ring_finger 下，根伸入掌缘。 | 本轮单件生图重生成，原生笔刷修搭接及弯指末端 |
| `arms/arm_left/hand/index_finger` | `{76d2a9ea-485c-44d8-9133-d876f03316c4}` | 150 | 拇指左下最靠上的暗弧指段压在 arms/arm_left/hand/middle_finger 露缘前，本指近段藏于虎口和 arms/arm_left/hand/thumb 之后。 | 本轮单件生图重生成，原生笔刷修有效指根和转面 |
| `arms/arm_left/hand/ring_finger` | `{0b199a52-e3f6-49c9-abae-3ab8689ff0b8}` | 160 | 画面右手中央的弯指边盖中指，外缘被 arms/arm_left/hand/little_finger 截住，在拇指甲尖右侧承接指身，下端甲尖沿本指连续。 | 三色控制图重新生成，原生笔刷修甲尖与指面 |
| `arms/arm_left/hand/little_finger` | `{51441c0f-f0a9-47c0-9fe4-d4dbab6898d3}` | 170 | 画面最右指身内缘遮 arms/arm_left/hand/ring_finger，右下独立指尖留凹口。根端伸入 arms/arm_left/hand/palm 外侧。 | 该部件独立生图 |
| `arms/arm_left/hand/thumb` | `{5d3e1ea6-bf6f-4f3b-99c9-fa07dc6ff058}` | 180 | 画面右手朝躯干的弯指持有粉红甲面及下沿，覆盖 arms/arm_left/hand/index_finger、arms/arm_left/hand/middle_finger 的卷入段。根端伸入掌的虎口边，甲尖右侧与无名指相接。 | 该部件独立生图 |
| `arms/arm_left/hand/palm` | `{269a9bed-a8dc-49e9-bf46-a0afd956d732}` | 190 | 掌持有从腕后到虎口转折及各指根的连续面，盖住五指伸入端。近腕端伸入 arms/arm_left/forearm 后。参考虎口内凹须续到暗色指缘，检查掌缘填色是否越过内凹。 | 该部件独立生图 |
| `arms/arm_left/forearm` | `{e4f4d7f8-a522-438b-81e5-5b31dfd58b47}` | 200 | 肘端伸入 arms/arm_left/upper_arm 末端之后，腕端覆盖 arms/arm_left/hand/palm 的近腕端。原图肘腕连续肤色，按各自运动接合和轮廓归属定搭接。 | 该部件独立生图 |
| `arms/arm_left/upper_arm` | `{23637efe-dd65-40df-aa48-f4af69e17163}` | 210 | 画面右臂在马尾前，肘末端遮住 arms/arm_left/forearm 近端。肩端伸到 body/torso 的肩峰、肩带和袖窿走线下，胸侧有 body/breast 覆盖。 | 该部件独立生图 |
| `arms/arm_right/hand/middle_finger` | `{901b9a57-dae3-4b29-9f33-0c70fb657d11}` | 220 | 画面左手从食指靠下、无名指靠右的指端露出，近段在 arms/arm_right/hand/palm 后，拇指和无名指各覆盖部分指身。 | 该部件独立生图 |
| `arms/arm_right/hand/index_finger` | `{bcfe87a1-cc17-4fad-ac9f-1b30fa1dac0d}` | 230 | 靠虎口的暗指段及拇指右下最靠上的圆弧指端是本指，前于 arms/arm_right/hand/middle_finger 的上缘，伸入 arms/arm_right/hand/thumb 和掌缘后。 | 该部件独立生图 |
| `arms/arm_right/hand/ring_finger` | `{d8efba0c-cdf4-40c1-8883-8140db95ce61}` | 240 | 画面左手中央暗面向右下续到偏红指尖，盖过 arms/arm_right/hand/middle_finger，外段的相交边在 arms/arm_right/hand/little_finger 之后。 | 该部件独立生图 |
| `arms/arm_right/hand/little_finger` | `{2bc15255-9c52-4a74-bf7e-0cf0e7a505e7}` | 250 | 画面最左的指身和左下独立指尖连续，内缘盖 arms/arm_right/hand/ring_finger，根盖在 arms/arm_right/hand/palm 外掌缘下。 | 该部件独立生图 |
| `arms/arm_right/hand/thumb` | `{7cdfbe49-9b40-4e90-8155-a78b3a41aa7c}` | 260 | 画面左手靠躯干弯指的粉甲压在 arms/arm_right/hand/index_finger 和 arms/arm_right/hand/middle_finger 前，近根接入掌的内侧，虎口转折由掌接住。 | Krita 原生笔刷 |
| `arms/arm_right/hand/palm` | `{9adffade-7ef9-488f-b93c-c1daa3317239}` | 270 | 掌的虎口和外掌缘覆盖五指近根余量，腕根伸入 arms/arm_right/forearm 腕端下。掌与指在参考同色连续，虎口暗缘和外掌缘交接处的连线由掌边承接。 | 该部件独立生图 |
| `arms/arm_right/forearm` | `{ec4505db-87eb-44cf-b66b-9a634c42a538}` | 280 | 画面左前臂在腕处覆盖 arms/arm_right/hand/palm，肘根伸到 arms/arm_right/upper_arm 末端下，肘外缘在同侧马尾梢之前。 | 该部件独立生图 |
| `arms/arm_right/upper_arm` | `{feb32a6f-0be7-41eb-bca4-d3b1c693847c}` | 290 | 外轮廓在马尾前，肘末端遮住 arms/arm_right/forearm 近端。肩端从外臂伸入 body/torso 的肩峰和袖窿下，在胸侧也被 body/breast 覆盖。 | 该部件独立生图 |
| `body/torso` | `{b71d722a-c9d9-45fd-bb4e-755bc6f0c8fc}` | 300 | 双侧肩顶、腋下转折、肩带和袖窿连线在本件，盖住 arms/arm_left/upper_arm 与 arms/arm_right/upper_arm 的内根。胸廓在 body/breast 后，腰腹收窄处承接 pelvis 上端，近锁骨的中部由 neck 的颈根前表面连到本件肩带。 | 本轮用单件生图补底衣面，同部件原画取样和原生笔刷修接 |
| `body/breast` | `{33d3dc78-9509-4635-954a-df94538d4ddb}` | 310 | 双侧胸弧、下缘和胸前衣料体积在 body/torso 前，胸侧下弧在相邻上臂内缘前。衣片纵缝需同躯干连续。 | 该部件独立生图 |
| `neck` | `{744d3b6b-6492-497d-a2e9-2b0feb89840c}` | 320 | 颈段下接锁骨间的连续肤面，颈根前面覆盖 body/torso 的中央伸入端。下颌在 face/face_base 前缘之下，颈中夹在 choker/choker_back 与 choker/choker_front 之间，颈后短发在本件之后。 | 该部件独立生图，局部原画取样 |
| `choker/choker_front` | `{6d4f0a23-9565-451b-863e-b1acec4cd19e}` | 330 | 正面深边及两圆饰遮盖 neck 的颈前中段，两侧在同一环的后段 choker/choker_back 之前，正面带连续可见。 | 该部件独立生图 |
| `face/ears/ear_left` | `{22a97945-4cbd-4e80-9021-c84efbfa2c39}` | 340 | 画面右耳下弧从银白贴脸梢下露出，在 hair/back_hair 前、face/face_base 的颊侧接合后，耳身上段由前侧发覆盖。 | 该部件独立生图 |
| `face/ears/ear_right` | `{7a6c1bd8-725e-48fd-a9e1-78cdf96d8b7b}` | 350 | 画面左耳露出短下缘，hair/back_hair 从它下方露出，耳内端由 face/face_base 接住，上部由深色贴脸发掩住。 | 本轮按单件三色图重生成，耳根与短弧用原生笔刷修齐 |
| `face/face_base` | `{6602669b-f0ef-4fa4-9927-8af912b80032}` | 360 | 脸颊外缘接住两耳内端，下颌尖连续盖住 neck 的上端。额颊受前发遮挡，眼口与眉均在脸底之上，颊红随本件。 | 该部件独立生图，局部原画取样 |
| `face/mouth/mouth_interior` | `{d9adc1cf-8989-448b-9558-992dd2e1e21f}` | 370 | 底腔在 face/face_base 前、牙齿与舌之后。实际嘴口由 face/mouth/upper_lip 下沿与 face/mouth/lower_lip 上沿在两嘴角相接围成，仅在口内裁切 face/mouth/mouth_interior、face/mouth/upper_teeth、face/mouth/lower_teeth、face/mouth/tongue。默认微笑口张开，底腔深区露出，下齿全隐。 | 重新用 Krita 原生笔刷绘制连续口腔体积 |
| `face/mouth/tongue` | `{d4b06539-338d-4189-b21b-b98a26c9aa92}` | 380 | 粉舌在 face/mouth/mouth_interior 前，位于 face/mouth/lower_teeth 与 face/mouth/lower_lip 后，默认只露开口下部。受 face/mouth/upper_lip 下沿、face/mouth/lower_lip 上沿及两嘴角组成的口内剪贴。 | 该部件独立生图 |
| `face/mouth/lower_teeth` | `{8829ef52-671d-4376-839f-5ab6041e85dc}` | 390 | 保留整排下齿在 face/mouth/tongue 前且在 face/mouth/lower_lip 后，由 face/mouth/upper_lip 下沿与 face/mouth/lower_lip 上沿连同两嘴角限定口内。参考开口的下缘只见舌，本件默认整件隐藏，随张口幅度及下颌位置才显露。 | 独立生图，绘画层整体向下移动 15 像素 |
| `face/mouth/upper_teeth` | `{b1d43188-5e51-4771-b702-9c42edef9e3a}` | 400 | 浅齿带在 face/mouth/mouth_interior 前，上牙根伸入 face/mouth/upper_lip 下。受 face/mouth/upper_lip 下沿和 face/mouth/lower_lip 上沿合围的嘴口剪贴，默认只露开口顶部一带。 | 上齿浅面原图局部取样和原生笔刷 |
| `face/mouth/lower_lip` | `{527c273c-abc3-4b34-8283-eb6358a54f34}` | 410 | 下唇 U 形前缘从一侧嘴角绕到另一侧，盖住 face/mouth/tongue、face/mouth/lower_teeth 和底腔下缘。和 face/mouth/upper_lip 下沿围成真实口口，默认张开微笑且下齿全隐。 | 该部件独立生图 |
| `face/mouth/upper_lip` | `{2d97a4df-f8f3-4373-8e80-b68166f92bfd}` | 420 | 上唇下沿由嘴角至嘴角，压住 face/mouth/upper_teeth 牙根与底腔，与 face/mouth/lower_lip 的上沿控制口内剪贴。默认开口上端露细齿带。 | 该部件独立生图 |
| `face/eyes/eye_left/sclera` | `{3ea88526-af44-45ac-b4c1-0140ed68e56d}` | 430 | 画面右眼的眼白在 face/face_base 前、虹膜之后。以本件下沿及 face/eyes/eye_left/upper_eyelid 内缘在两眼角相接围出开口，作用于 face/eyes/eye_left/sclera、face/eyes/eye_left/iris、face/eyes/eye_left/highlight。默认睁开，眼白两侧、虹膜和一枚高光均在开口内可见。 | 本轮按单件三色图重生成，原位修接灰紫转面 |
| `face/eyes/eye_left/iris` | `{e7054177-841a-4096-aed4-f2e766f9bb3b}` | 440 | 左虹膜在 face/eyes/eye_left/sclera 前、高光及睫缘之后。随视线移动，受 face/eyes/eye_left/upper_eyelid 内缘与 face/eyes/eye_left/sclera 下沿围成的眼裂剪贴，默认露出瞳孔和下弧，上端隐。 | 该部件独立生图 |
| `face/eyes/eye_left/highlight` | `{739e64ad-e30b-4fcc-9045-a06956e12708}` | 450 | 一枚白反光在 face/eyes/eye_left/iris 左上方，随虹膜同移。受 face/eyes/eye_left/upper_eyelid 内缘及 face/eyes/eye_left/sclera 下沿组成的开口剪贴，默认睁眼时显露。 | 该部件独立生图 |
| `face/eyes/eye_left/lower_eyelashes` | `{14a2848e-9087-4348-b714-472c347e860b}` | 460 | 外下眼白边的小红弧在 face/eyes/eye_left/sclera 与 face/face_base 的邻接表面，随开口下缘动。开口下界由眼白底形承担，小红弧作独立外缘标记。 | 该部件独立生图 |
| `face/eyes/eye_left/eyelid_crease` | `{e0d71e01-3114-43ef-bb29-d2b86bb2e65f}` | 470 | 在 face/eyes/eye_left/upper_eyelid 外上方的皮肤上，睑褶和睫弧之间有肤色间隙，随上睑联动并在开口剪贴范围外。 | 该部件独立生图 |
| `face/eyes/eye_right/sclera` | `{de379739-4579-4e90-a7ac-5a070e7868bd}` | 480 | 画面左眼的眼白在 face/face_base 前、虹膜后。以本件下沿含外下角肤色尖缺口及 face/eyes/eye_right/upper_eyelid 内缘围住开口，剪贴 face/eyes/eye_right/sclera、face/eyes/eye_right/iris、face/eyes/eye_right/highlight。默认睁眼，眼白、虹膜与两高光露出，发尖在眼口之外按深度遮挡。 | 本轮按单件三色图重生成，原位修接灰紫转面 |
| `face/eyes/eye_right/iris` | `{9c4c0b75-3806-4100-84d0-ed95427cabb5}` | 490 | 右虹膜在 face/eyes/eye_right/sclera 前、高光和上睑后，上部伸到睑缘后。受 face/eyes/eye_right/upper_eyelid 内缘与 face/eyes/eye_right/sclera 下沿组成的开口约束，参考默认露中下段。 | 该部件独立生图 |
| `face/eyes/eye_right/highlight` | `{f74e8251-342a-488f-8c33-cd1221faba19}` | 500 | 两枚白点在 face/eyes/eye_right/iris 上方，随视线移动。受 face/eyes/eye_right/upper_eyelid 内缘与 face/eyes/eye_right/sclera 下沿的同一开口限制，默认睁开两点显露。 | 该部件独立生图 |
| `face/eyes/eye_right/eyelid_crease` | `{fcdaeac2-ceae-410d-ab10-d240790917b5}` | 510 | 睫缘上方的独立红褶在 face/face_base 上，hair/bangs/lock_right 的深发尖截断其中段，补全褶线埋于发下且在眼裂剪贴之外。 | 该部件独立生图 |
| `face/eyes/eye_right/upper_eyelid` | `{37352e3e-79a9-4647-ad28-23ac4cbd0081}` | 520 | 深色上睫缘压眼白、虹膜和高光，在 hair/bangs/lock_right 的垂尖后。其内缘同 face/eyes/eye_right/sclera 下沿限定 face/eyes/eye_right/sclera、face/eyes/eye_right/iris、face/eyes/eye_right/highlight 的眼裂剪贴，默认睁开，两端睫尖及外眼尾随睑缘。 | 该部件独立生图 |
| `face/eyebrows/eyebrow_left` | `{92d04d71-7369-498e-b450-d300d50919a1}` | 530 | 银发间的额面上露眉身，内外梢沿弧伸到 hair/bangs/lock_center/main_lock、hair/bangs/lock_left 后。参考发缘重叠处的纤细投影线保留为观察备注，按额面眉形置于发后。 | 该部件独立生图 |
| `face/eyebrows/eyebrow_right` | `{2ec446b2-7c45-4618-a2cc-4072317b5804}` | 540 | 两段窄肤缝中的眉线连续，完整眉弧在 face/face_base 前和 hair/bangs/lock_right 后。参考深发面也描过细线，按额面眉的实体遮挡处理。 | 该部件独立生图 |
| `hair/bangs/lock_right` | `{a72017ec-82d4-4c8c-88cb-c81e3987e151}` | 550 | 右额深发尖盖住面上眉线、右睑褶并抵上睫。外根伸到 hair/side_hair/side_hair_right 和贴脸束后，内缘及近中线发梢受 hair/bangs/lock_center/main_lock、hair/bangs/lock_center/arc_lock 覆盖。 | 该部件独立生图 |
| `hair/bangs/lock_left` | `{f183a91e-910b-4592-92f0-78608a35f9d7}` | 560 | 银白斜扫额面在 face/eyebrows/eyebrow_left 前，眼外上方的外端伸入 hair/front_side_hair/front_side_hair_left，分缝附近接在 hair/bangs/lock_center/main_lock 后，表面承接发饰。 | 该部件独立生图 |
| `hair/bangs/lock_center/main_lock` | `{5fc5355e-bede-4bfa-bbad-c2acf1c8f8ee}` | 570 | 宽银白主束盖过 hair/bangs/lock_right 与左斜扫近中线交界，长尖覆在深发梢前，窄弧 hair/bangs/lock_center/arc_lock 覆盖其左上发面。 | 该部件独立生图 |
| `hair/side_hair/side_hair_left` | `{20ad902d-83f1-4eae-bae8-78ef7c5b1121}` | 580 | 画面右侧顶外弧至颈边的银白侧发盖住 hair/back_hair、同侧耳和发饰内缘，脸颊侧内缘伸入 hair/front_side_hair/front_side_hair_left 下。 | 该部件独立生图 |
| `hair/side_hair/side_hair_right` | `{3c83e287-e525-4c9b-baf9-b60059b7deb1}` | 590 | 带粉挑染侧发沿头顶外缘盖住 hair/bangs/lock_right 的外根，靠耳压发饰内端及后短发，画面内侧由 hair/front_side_hair/front_side_hair_right 覆盖。呆毛与窄弧在分缝交接处遮其根余量。 | 该部件独立生图 |
| `hair/front_side_hair/front_side_hair_left` | `{5179c156-476c-4f09-a1c3-845556c41085}` | 600 | 银白贴脸内缘盖 hair/bangs/lock_left 的眼外端，外弧压 hair/side_hair/side_hair_left，颊梢压脸侧和耳上段。外眼角仍可见伸到相邻发缘的左上睑睫尖。 | 该部件独立生图 |
| `hair/front_side_hair/front_side_hair_right` | `{082faa35-7954-4793-8873-83ad71ed13f9}` | 610 | 深色贴脸发持有眼外至脸颊的收尖线，压在 hair/side_hair/side_hair_right 的内缘、脸颊和右耳上段之前，分缝端受中央窄弧覆盖。 | 该部件独立生图 |
| `hair/ahoge` | `{00b80f5a-c7f5-4199-a68b-34d6e8eb7c33}` | 620 | 深色立起的卷弧在头顶侧发面前，入顶短根伸入 hair/bangs/lock_center/arc_lock 抬起的根肩之后。悬空尖端与头顶保留空隙。 | 该部件独立生图 |
| `hair/bangs/lock_center/arc_lock` | `{7d21ce68-f34f-4e68-be1b-066c61ff3b37}` | 630 | 中央银白窄弧的根肩盖住 hair/ahoge 根端，窄弧从深发前下行，回弯尖端压过 hair/bangs/lock_center/main_lock，线条从根到尖连贯。 | 该部件独立生图 |
| `face/eyes/eye_left/upper_eyelid` | `{2864e1b7-16d0-47b6-9fa5-3d2d97e6cc52}` | 640 | 画面右外眼角最外黑睫尖保持锐利，贴跨 hair/front_side_hair/front_side_hair_left 的内侧发缘。上睑在眼内各件前，其内缘和 face/eyes/eye_left/sclera 下沿围出剪贴 face/eyes/eye_left/sclera、face/eyes/eye_left/iris、face/eyes/eye_left/highlight 的眼裂。默认睁眼，外睫和红色眼尾勾随睑缘。 | 该部件独立生图 |
| `head_accessories/hair_clip/hair_clip_upper` | `{77fef9ef-da1c-4f8a-86bc-a2bd6d0ce686}` | 650 | 整枚交叉夹处于 hair/bangs/lock_left 与 hair/front_side_hair/front_side_hair_left 的承托表面前，交叉中部无发丝越过。与下方心饰之间留银发间隙。 | 该部件独立生图 |
| `head_accessories/hair_clip/hair_clip_lower` | `{b6786b57-b967-4d8d-a8b7-2f0a85eadd23}` | 660 | 红心双瓣和尖端压在 hair/bangs/lock_left 与 hair/front_side_hair/front_side_hair_left 的邻接发面上，整枚轮廓连续，和交叉夹没有遮挡交会。 | 该部件独立生图 |

## 保存复核与工具记录

本轮从正式 KRA 重新打开，逐项比对 72 个原生节点的 UUID、次序、父组、显隐和边界，以及 66 个绘画层与 3 张蒙版的像素。2736 × 4096 RGBA 重新导出与保存前逐像素一致。交付 PNG 使用重开后的默认合成。[重开检查记录](repair-02-evidence/reopen.json)
