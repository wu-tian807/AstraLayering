结论：需要修复

# 第一步独立 Review

本轮确认 22 处需要修复。优先处理双耳透底、肩肘与掌指搭接、胸部归属，以及四张用于整件显隐的蒙版。表中的左右均指**画面方向**，图层名仍使用角色自身的左右。

## 检查范围

- 从正式工程 `raster-layering/step01/character-depth.kra` 重新导出。依据绘制报告 `report.md` 所链接的整图对照确认参考为 `part-layering/references/base-subject.png`。用相同画布和合成方式重现报告参考栏，三张候选中该图像素吻合。正式目录现有绘制报告，未找到单独的正式 review 或 repair 文件。上游 `occlusion.json` 仍包含此前修复的层序说明。
- 对照 `part-layering/parts/`、`part-layering/groups.json` 和 `part-layering/occlusion.json`。在中性灰上逐层查看 78 个逻辑部件的全部 88 个绘画层，关闭蒙版查看完整底画，9 个多深度部件逐片和合并均看过。层名及深度与底表逐项对应。[独显 01](review-evidence/review-01/coverage/solos-01.png) · [02](review-evidence/review-01/coverage/solos-02.png) · [03](review-evidence/review-01/coverage/solos-03.png) · [04](review-evidence/review-01/coverage/solos-04.png) · [05](review-evidence/review-01/coverage/solos-05.png) · [06](review-evidence/review-01/coverage/solos-06.png) · [07](review-evidence/review-01/coverage/solos-07.png) · [08](review-evidence/review-01/coverage/solos-08.png) · [多深度合并](review-evidence/review-01/coverage/depth-unions.png)
- 在 Krita 保持实际深度，移开遮挡后叠看双肩、双肘、双腕、双手掌指、颈胸、腰腹与骨盆、骨盆与双腿根。再恢复默认整图并核对原图。双腿根在裤口后均有可见的实心圆端和搭接余量。重新开启蒙版和恢复原显隐后的合成与初次打开一致。[上肢关节](review-evidence/review-01/coverage/limb-joins.png) · [颈胸、腰、骨盆腿根](review-evidence/review-01/coverage/body-joins.png) · [默认整图对照](review-evidence/review-01/coverage/compare-whole.png)
- 启用和停用全部 11 张原生透明度蒙版，核对了父层和合成。工程当前没有继承 Alpha 的绘画层。双眼各自的眼白、虹膜、高光分别保有底画，蒙版位于各自眼口，眼睑、眼褶与发束走实体深度。口内四个组件可独显，口内组在开关两态分别显示完整口内与闭口零投影。四件遮挡物的蒙版及上下唇接边见 R17–R21。[画面左眼](review-evidence/review-01/details/e-eye-right.png) · [画面右眼](review-evidence/review-01/details/e-eye-left.png) · [口内组开关](review-evidence/review-01/details/mouth-group-toggle.png)

## 定位与修复

每条对照为左参考、右当前。关节问题的当前栏采用指定图层叠放，蒙版问题的当前栏采用停用态。上游切片和原图共同用于判断结构，参考中藏住的接头以接头两侧可见的走向与上游的覆盖职责为依据。笔触软硬、线条轻重、局部精对齐留到第二步。修补接缝时使用部件自身底色和形体明暗，依赖相邻部件的投影或接触暗面留给阴影阶段。

### 耳部、颈胸及躯干

- **R01／画面左耳开口上沿和两侧。** `face/ears/ear_right/ear_interior · 17`、`face/ears/ear_right/ear_shell · 21`。浅色耳内面没有伸到粉耳缘背后，灰底沿内边漏出，局部完全透明。参考同段为连续的浅色内面接粉耳缘。向外补足 17 的不透明底面，覆盖到 21 的开口边背后，再叠放耳毛复查。保留耳缘的真实内孔和耳毛归属。[对照](review-evidence/review-01/default/R01-comparison.png) · [内面与耳壳独显](review-evidence/review-01/details/e-ear-left.png)
- **R02／画面右耳开口上弧、靠发侧和外侧内沿。** `face/ears/ear_left/ear_interior · 16`、`face/ears/ear_left/ear_shell · 20`。内面上方可见连续透底灰缝，原图在该处耳缘和内面闭合。沿上弧与两侧补实 16，使之进入 20 后方，检查耳壳与耳毛显隐切换时开口内均有内面承托。[对照](review-evidence/review-01/default/R02-comparison.png) · [内面与耳壳独显](review-evidence/review-01/details/e-ear-right.png)
- **R03／两侧耳罩与颈之间。** `headphones/headband · 13.5`、`headphones/headband · 22.25`、`neck · 22`。前后片合看能接成连接带，复装后两端在颈前露出两块平顶深色断面。参考在颈侧与耳罩间露出顺着颈缘的浅色短接头，深色带体退在后方。仅把实际位于颈前的短接头留在 22.25，将平顶断面和多余的深色带体退回 13.5 并由颈遮挡。两段合看仍需连续。[对照](review-evidence/review-01/default/R03-comparison.png) · [连接带合并及前片](review-evidence/review-01/details/e-neck-band.png)
- **R04／露肤上胸与抹胸下缘。** `body/breast · 35`、`body/torso · 34`。独显时两个层都画有双乳起伏和同一组布褶。叠放后上胸浮出双瓣补全边，抹胸下缘出现两套交叉弧线。参考上胸只有一次体积起伏、抹胸下段只有一道连贯边界。让 34 提供饱满、完整的胸廓底和自身衣边，去掉重复的双乳造型与其随动布褶。将这些内容统一归 35，修顺 35 与底体的搭接，保留抹胸下带连续。单独移开 35 时底体也应保持实心完整。[对照](review-evidence/review-01/default/R04-comparison.png) · [胸与躯干独显对照](review-evidence/review-01/details/e-breast.png)
- **R05／肚脐下方 y1810 横接线及腰两侧。** `body/torso · 34`、`body/torso · 32.5`、`pelvis · 33`。默认合成中，34 的下缘与其下方露出的 33 髋前肤面形成整条横向底色台阶，画面右侧腰缘在此处也有小折点。34 和 32.5 合并独显时，下腹圆帽两侧仍有突出的平直台肩。参考从肚脐到裤腰是同一片完整肤面。按同一腹部形体续接 34 和 33 交界底色，收圆 32.5 圆帽两侧的外轮廓并保留实心搭接，复核 33 仍正常压住圆帽的隐藏外线。[对照](review-evidence/review-01/default/R05-comparison.png) · [躯干合并与腰盆叠放](review-evidence/review-01/details/e-waist.png)

### 肘、腕、掌指与肩根

- **R06／画面左肘。** `arms/arm_right/upper_arm · 26`、`arms/arm_right/forearm · 32`。叠放时前臂补全端凸出自然臂线，半圈帽边和帽内暗面留在连接处。原图沿上臂到前臂是连续转折。把 32 的插接圆端收回两侧臂线内，并向上补足 26、32 的实心重叠。将帽内随接缝出现的暗面清回臂面底色。[关节对照](review-evidence/review-01/elbows/R06-comparison.png)
- **R07／画面右肘。** `arms/arm_left/upper_arm · 25`、`arms/arm_left/forearm · 31`。31 的近端在臂内留下弧形帽边，靠身一侧接点形成小钩。参考同处外线平顺转入前臂。沿现有臂轴调整 31 圆端位置和 25 的搭接宽度，消掉小钩和外露覆盖线，维持两端饱满。[关节对照](review-evidence/review-01/elbows/R07-comparison.png)
- **R08／画面左手腕。** `arms/arm_right/forearm · 32`、`arms/arm_right/hand/palm · 47`。去掉腕饰后，掌根圆帽两侧在腕线形成台阶，帽边横压腕面。参考可见的腕上、腕下皮肤延续为一条斜向腕线，上游要求前臂腕端伸入掌根。将 47 内外侧按 32 的腕轴收接，补足重叠并把帽边收进覆盖区。用摘掉腕饰的叠放图验收。[关节对照](review-evidence/review-01/wrists-and-hands/R08-comparison.png) · [独显与叠放](review-evidence/review-01/details/e-wrist-left.png)
- **R09／画面右手腕。** `arms/arm_left/forearm · 31`、`arms/arm_left/hand/palm · 46`。摘掉腕饰后掌根圆端斜压前臂，靠内侧可见弧边，外侧腕线在两片相交处鼓起。参考外腕在环带两边顺接。让 31 按现有腕轴伸入 46 的实心搭接区，修 46 两侧在腕线上的凸阶及穿过腕面的帽边，复装铃和环后复查。[关节对照](review-evidence/review-01/wrists-and-hands/R09-comparison.png) · [独显与叠放](review-evidence/review-01/details/e-wrist-right.png)
- **R10／画面左手掌到食指、拇指。** `arms/arm_right/hand/palm · 47`、`arms/arm_right/hand/index_finger · 45`、`arms/arm_right/hand/thumb · 43`。掌远端的直切边穿过食指根，拇指根露出横向压边，手掌看起来分成几块。参考掌缘顺势进入食指，虎口连到拇指，指缝只出现在相应的手指之间。按掌弓重画 47 的食指侧与虎口侧实心覆接，45 和 43 的完整根端伸入掌内。保留指间真实负形和指尖。[关节对照](review-evidence/review-01/wrists-and-hands/R10-comparison.png)
- **R11／画面右手掌到食指、拇指。** `arms/arm_left/hand/palm · 46`、`arms/arm_left/hand/index_finger · 44`、`arms/arm_left/hand/thumb · 42`。叠放时掌缘在食指根和拇指根各留下一个可辨的帽状边，虎口处还有沿接边的暗楔。参考两个根部均为一段连续的肉面。分别沿食指根、拇指根延伸实心搭接，让根端切线落在掌内，并把压边暗楔清回底色。复看外缘从掌到指的切线和真实指缝。[关节对照](review-evidence/review-01/wrists-and-hands/R11-comparison.png)
- **R15／画面左肩辫后。** `arms/arm_right/upper_arm · 26`、`body/torso · 34`。移开辫子与耳罩后，肩顶转入躯干处留下凹阶，躯干补肤呈狭长直切片并压入上臂。原图在辫外露出的肩线连续，上游给躯干覆盖侧和上臂插入侧。沿该肩线补实 34 的承接面与 26 肩端交叠，把躯干窄片下末端纳入胸廓自身形体，复验肩顶和腋侧两条线。[关节对照](review-evidence/review-01/shoulders/R15-comparison.png) · [肩层独显](review-evidence/review-01/details/e-shoulder-left.png)
- **R16／画面右肩耳罩后至腋侧。** `arms/arm_left/upper_arm · 25`、`body/torso · 24.75`、`body/torso · 34`。移开耳罩后，肩顶露出向下的短直切口，肩内还读到躯干窄片的接边。参考外肩由一个圆弧进入臂侧，上游将 24.75 放在 25 后。补足 24.75 与 34 的同件接边，调 34 上角及 25 肩根，使短直切口落在真实搭接内，正常合成中只保留合理的肩胸、腋侧关系。[关节对照](review-evidence/review-01/shoulders/R16-comparison.png) · [肩层独显](review-evidence/review-01/details/e-shoulder-right.png)

### 尾巴与环饰结构

- **R12／画面左踝两环的外侧回转。** `legs/leg_right/anklet_back · 11`、`legs/leg_right/anklet_front · 90`。粉环两端露出后片的尖三角或耳形凸起，浅环靠外端的回转也像另接一片。原图前后缘在腿两侧形成连续环体。把后段两端接到各自同色前段背后，恢复环身的弧形回转，保留正面铃、前段和后段的真实深度。[对照](review-evidence/review-01/default/R12-comparison.png) · [踝环前后片独显](review-evidence/review-01/details/e-anklet.png)
- **R13／裆下双腿之间。** `tail · 0`、`legs/leg_right/leg · 24`、`legs/leg_left/leg · 23`。腿间尾缘成了较宽的圆弧，到画面左腿内缘前急折，改变了原图从画面右腿内缘斜入左腿的负形。按参考走向在 0 层画回有毛缘转折的斜边，并让补全继续伸进两腿后方。保持尾根单件、实心。[对照](review-evidence/review-01/default/R13-comparison.png)
- **R14／画面右大腿外侧、腿环以上。** `tail · 0`、`legs/leg_left/leg · 23`。尾巴从腿环上方提前露出一块连续粉色外展，原图在接近环上缘处才从腿后探出。收回该段尾肩，使尾巴先在腿后，再从参考的交点接入首个可见毛束。保持下方长尾的外轮廓和整件连续。[对照](review-evidence/review-01/default/R14-comparison.png)
- **R22／画面左腕浅环与粉环回转端。** `arms/arm_right/bracelet_cream_back · 29`、`arms/arm_right/bracelet_cream_front · 52`、`arms/arm_right/bracelet_pink_back · 30`、`arms/arm_right/bracelet_pink_front · 49`。浅环后段在前段之外露出灰绿楔片，粉环外端少了能读出绕腕的回转边。参考两条各自是连续的环。分别在前后片同色端建立实心嵌接，顺着腕轮廓恢复两环各自内孔与回转，保留腕皮夹在前后片之间。[对照](review-evidence/review-01/bracelets/R22-comparison.png)

### 蒙版与口唇

R17–R20 的默认全闭蒙版在底表有原备注。本轮按当前验收标准，配饰和叠指的遮挡都由实际图层承担。移除蒙版前先把各件在默认姿态中的几何、位置与覆盖关系校好，并保留完整可绘制部件。

- **R17／画面右大腿腿环后弧。** `legs/leg_left/thigh_band_back · 10`、`legs/leg_left/leg · 23`、`legs/leg_left/thigh_band_front · 32.75`。`腿环后片 · 参考闭合` 把整条后弧关掉。停用后大部由腿和前环遮住，但后弧颜色轻微透进腿面，说明遮挡区有未填满的不透明度。把 23 在被后弧经过的内部补为实心，调整后弧端点包向前环，用深度 10、23、32.75 完成参考姿态的遮挡并撤掉蒙版。[停用/参考](review-evidence/review-01/masks-off/R17-comparison.png) · [启用、停用与后弧独显](review-evidence/review-01/details/e-thigh-band.png)
- **R18／画面左手叠指下的小指。** `arms/arm_right/hand/little_finger · 37`，覆盖侧为同手掌、中指与无名指。`右小指 · 参考叠指闭合` 全闭时小指本层无投影，停用后图层保有完整指形，默认合成只有少量指间叠边变化。参考不露小指。保留独立、实心的指身与根部，把仍露出的叠边埋进正常掌指覆盖范围，用实体覆盖保持默认姿态并撤掉蒙版。[停用/参考](review-evidence/review-01/masks-off/R18-comparison.png) · [启用、停用与小指独显](review-evidence/review-01/details/e-pinky-left.png)
- **R19／画面右手叠指下的小指。** `arms/arm_left/hand/little_finger · 36`，覆盖侧为同手掌、中指与无名指。`左小指 · 参考叠指闭合` 控制整个小指。停用后绝大部分已经被实际层遮住，只在指间叠边留下很小的变化。参考同样不露小指。让剩余边缘也被掌指实心覆盖，使用 36 的正常层序，撤掉蒙版并保留小指可单独移动。[停用/参考](review-evidence/review-01/masks-off/R19-comparison.png) · [启用、停用与小指独显](review-evidence/review-01/details/e-pinky-right.png)
- **R20／画面左侧辫尾发绳。** `head_accessories/hair_tie_back · 56`、`hair/braid_right · 57`、`head_accessories/hair_tie_front · 88`。`发绳后片 · 参考遮挡` 把整条后弧关掉。停用后它会沿前结边露出。参考有窄的侧缘回转，后侧大部分由辫体盖住。修正 56 后弧的位置、弧宽及两端进入 88 的搭接，用 57 和 88 承担遮挡，只留下参考所需的侧缘回转，再撤掉蒙版。[停用/参考](review-evidence/review-01/masks-off/R20-comparison.png) · [启用、停用与后弧独显](review-evidence/review-01/details/e-hair-tie.png)
- **R21／闭嘴线与上下唇内缘。** `face/mouth/upper_lip · 79`、`face/mouth/lower_lip · 78`。78 独显只有肤色遮挡片，上沿缺少闭口线。79 的口线在肤色盖片内部，与实际切边错开。参考为一条短闭口线，`groups.json` 将这条线作为两片唇合拢时的共同边。把口线画到上下各自的实际口缘，闭合时重合为一条，临时拉开时能由吻合的上、下口缘围住口腔。保留独立的口内四层和真实口内蒙版。[下唇独显/参考](review-evidence/review-01/lower-lip/R21-comparison.png) · [上下唇独显](review-evidence/review-01/details/e-mouth.png) · [口内组开关](review-evidence/review-01/details/mouth-group-toggle.png)

## 框选索引

| 当前图状态 | 整图框选 | 原画布坐标与相关图层 |
| --- | --- | --- |
| 正常合成 R01–R05、R12–R14 | [框选图](review-evidence/review-01/default/marked.png) | [坐标](review-evidence/review-01/default/regions.json) |
| 双上臂与前臂 R06–R07 | [框选图](review-evidence/review-01/elbows/marked.png) | [坐标](review-evidence/review-01/elbows/regions.json) |
| 双腕与掌指 R08–R11 | [框选图](review-evidence/review-01/wrists-and-hands/marked.png) | [坐标](review-evidence/review-01/wrists-and-hands/regions.json) |
| 双肩、胸及颈的叠放 R15–R16 | [框选图](review-evidence/review-01/shoulders/marked.png) | [坐标](review-evidence/review-01/shoulders/regions.json) |
| 蒙版停用 R17–R20 | [框选图](review-evidence/review-01/masks-off/marked.png) | [坐标](review-evidence/review-01/masks-off/regions.json) |
| 下唇独显 R21 | [框选图](review-evidence/review-01/lower-lip/marked.png) | [坐标](review-evidence/review-01/lower-lip/regions.json) |
| 正常合成腕环 R22 | [框选图](review-evidence/review-01/bracelets/marked.png) | [坐标](review-evidence/review-01/bracelets/regions.json) |
