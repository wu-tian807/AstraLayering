结论：需要修复

在 49 个终止衣片的 68 个 KRA 绘画层中确认了 46 处问题。影响最大的几处是短裙腰褶根贯穿缺口、长裙与白衬裙上的上层轮廓残留、右腋下透底和双袖口后唇外凸。建议先补齐这些结构及遮挡关系，再按编号修复接边、描线与纹样。

## 检查范围与证据

- 从 `clothing-raster-layering/step01/clothing-depth.kra` 在 Krita 重新打开保存版本，导出了 68 张单层独显、68 张逐层隐藏上方绘画层的局部、18 张同一逻辑衣片的多深度分片合并图及默认合成。逐张看过这些状态，对边缘、转折与遮挡接点做了原尺寸和放大对照。49 个终止 ID 及各层深度与 `groups.json`、`occlusion.json` 一一对应。色块来自 `clothing-part-layering/parts/` 的终止部件 SVG，正式绘画记录为 `clothing-raster-layering/step01/report.md`。
- 根节点下全为 68 个可见的原生绘画层，无显隐蒙版，启用与停用检查没有可切换的对象。袖口、领口、环孔、带间隙等由绘画层的透明像素形成，按独显和合成核对。独显与合成只检查衣服，穿衣角色参考用于判定实际着装形态。
- 位置为原画布的 `[x, y, 宽, 高]`，图左和图右按读图方向。局部对照的左侧是未挪位的纯衣服参考，右侧是 KRA 指定显隐状态。被衣片盖住的补全区用当前独显、参考中的覆盖关系及上游色块来判断。腕口穿衣图按原角色坐标单独裁出。
- 整体对照及默认合成框选见 [参考、当前与原穿衣角色](review-01-evidence/overview.png) · [合成框选](review-01-evidence/composite/marked.png) · [其余合成局部框选](review-01-evidence/composite-detail/marked.png)

## 裙身与衬裙

### R01 短裙褶根有贯穿缺口

图层 `046  high_waisted_skirt/upper_skirt_tier`、`056  high_waisted_skirt/fitted_waist`  
位置 `[1258, 1953, 213, 287]`，证据画面为046 独显。

独显时，中央腰口下被切出深 U 槽，槽底还保留一圈描边。隐藏前腰后能透见红色后身、背景及下层。色块图也沿前腰槽尾剪出了该口，纯衣服参考显示此处由前腰覆盖，短裙两侧的褶线在腰下同向展开。短裙独立移动时会露出结构性空洞。把 `046` 的褶根跨过裁切口画成连续布面，顺原有中褶拉到腰根，在 `056` 下留搭量并清掉旧 U 形线。保持外露腰口位置及两层深度。

[局部对照（左参考、右当前）](review-01-evidence/short-skirt/R01-comparison.png) · [框选](review-01-evidence/short-skirt/marked.png) · [独显、色块与隐藏前腰](review-01-evidence/detail/R01.png)

### R02 长裙上有短裙卷口残影

图层 `040  skirt_lower_tier`、`046  high_waisted_skirt/upper_skirt_tier`  
位置 `[770, 2472, 1040, 395]`，证据画面为040 独显。

只显示 `040` 时，裙腹中央还出现与 `046` 同位置的浅描边、两段上翻卷唇及暗色内翻面。纯衣服参考的这一圈边属于其上的短裙，长裙自己的宽卷在下方。两层相对位移时会同时出现两道短卷。沿 `040` 自有纵褶和布面明暗覆盖这圈轮廓，把被挡的布纹自然接到下方自有宽卷，保留长裙本身的外摆、卷底和侧回折。用隐藏 `046` 的状态核对。

[局部对照（左参考、右当前）](review-01-evidence/long-skirt/R02-comparison.png) · [框选](review-01-evidence/long-skirt/marked.png) · [短裙、长裙分别独显与合成](review-01-evidence/detail/R02.png)

### R03 白衬裙上留有长裙的锯形遮挡线

图层 `038  underskirt`、`040  skirt_lower_tier`  
位置 `[520, 2790, 1707, 339]`，证据画面为038 独显。

`038` 独显时，白褶上有一整道阶梯状横线和紫灰边，位置与 `040` 卷口及卷间空区吻合。纯衣服参考里暗裙卷压在白裙前，其边界由长裙自身形成。现有横线截断白褶的纵向明暗，合成时还会在长裙卷边下露出浅紫双边。沿每个白褶的正面与折回重画被盖区，使纵褶连到自身折边，恢复参考的深浅细描边，清除上层的轮廓和投影残留。保留白裙自身的褶口阴影与透空。

[局部对照（左参考、右当前）](review-01-evidence/underskirt/R03-comparison.png) · [框选](review-01-evidence/underskirt/marked.png) · [独显、隐藏上层与合成](review-01-evidence/detail/R03.png)

### R04 白衬裙补全腰根的边线不连续

图层 `038  underskirt`  
位置 `[968, 2214, 806, 193]`，证据画面为038 独显。

`038` 单层的上弧两端带有明显深灰紫边，中段靠近 x1200–1540 的一长段突然变成浅裸边，前后没有收笔。色块图给出连续的腰根弧，此处在纯衣服参考中藏在暗裙后。上层移开时，上缘会读成中间被截掉一段。顺同一腰根弧把两端线宽与夹缝明暗收细接上，保持腰根外形与现有白褶走向。

[局部对照（左参考、右当前）](review-01-evidence/underskirt/R04-comparison.png) · [框选](review-01-evidence/underskirt/marked.png)

### R05 粉斜叠片外白边和被盖布面缺画

图层 `042  skirt_right_overlay`、`049  skirt_right_overlay`  
位置 `[1524, 2200, 388, 638]`，证据画面为042/049 同衣片合看。

`042` 和 `049` 合看，粉幅外侧在下道腰带到上挂片之间失去了细白收边，挂片转折处则留有黑色折角与暗粉楔。参考里粉幅外侧有窄白边伸入挂片后，折角的深边形状属于上方挂片。这使独显时粉布自带另一衣片的轮廓，默认合成也露出一段多余的折线。沿同一斜率续画外白边、粉幅与下包边，在 `042/049` 的下带遮挡内对齐笔触和彩边，把挂片的线留给挂片。保留叠片内侧白 L 边。

[局部对照（左参考、右当前）](review-01-evidence/overlay/R05-comparison.png) · [框选](review-01-evidence/overlay/marked.png) · [分片合看、色块与合成](review-01-evidence/detail/R05.png)

### R06 粉片与短裙右卷之间露白刺

图层 `042  skirt_right_overlay`、`046  high_waisted_skirt/upper_skirt_tier`  
位置 `[1535, 2704, 122, 123]`，证据画面为合成。

图右，粉斜片的白 L 横边由短裙卷口盖住。当前组合在卷尖靠粉片一侧约 x1590、y2770 处又露出一颗白细刺和窄反光。参考两者沿完整暗卷边衔接，折进去的白条只从卷外露出。这个错边会被误读成短裙破口。修顺 `046` 的卷尖，给 `042` 的白边留受遮挡的净搭宽，并在两者开启时把白条的露出端收在参考拐点。

[局部对照（左参考、右当前）](review-01-evidence/composite/R06-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R07 图左短裙卷口在独显时被切碎

图层 `046  high_waisted_skirt/upper_skirt_tier`  
位置 `[550, 2487, 602, 326]`，证据画面为046 独显。

短裙左侧多个卷段在约 x570–1100、y2500–2770 处以短刺和斜切边终止。参考中这些小卷能沿翻面接到相邻布面，前后叠边有延续的包边。现在短裙离开深色长裙就会露出阶梯形残边。沿可见卷口的切线补完每段暗内面与上缘细线，把离散尖角画成明确的折回。露在长裙前的卷口位置和打开方向依参考定位。

[局部对照（左参考、右当前）](review-01-evidence/short-skirt/R07-comparison.png) · [框选](review-01-evidence/short-skirt/marked.png)

## 腰身、裙带和裙侧五金

### R08 后腰回片带有前腰槽唇的复印形状

图层 `007  high_waisted_skirt/fitted_waist`、`056  high_waisted_skirt/fitted_waist`  
位置 `[1026, 1629, 685, 392]`，证据画面为007 独显。

后腰 `007` 独显可见两条与前腰槽唇相似的双纵线，两线在上口突然拐成横向硬折，侧边和后摆下缘又没有衔接的收边。色块和深度说明后幅从腰口绕回，参考中的中槽和斜系带属于前幅。后幅被单独翻出时像第二片前腰。用本腰片的暗布纹理重画后幅，去掉成对前槽唇形状，沿后腰口及侧转点连续画完整的后幅边与合理内侧明暗。与 `056` 保持各自独立深度，沿同一侧转点接回。

[局部对照（左参考、右当前）](review-01-evidence/back-waist/R08-comparison.png) · [框选](review-01-evidence/back-waist/marked.png) · [后腰独显与前后腰合看](review-01-evidence/detail/R08.png)

### R09 腰封横线穿进前腰中槽

图层 `056  high_waisted_skirt/fitted_waist`  
位置 `[1263, 1880, 227, 363]`，证据画面为056 独显。

`056` 独显时，腰封两道横边跨进中槽，两边各留一小节黑端，约 y2010 还有一道横线跨整个槽底。槽唇下段的侧线有截断和浅碎边。参考的竖槽底持续向下，腰封两侧收在槽唇外。因此 X 带下面会露出硬横线。清掉槽底上横穿的线，将束腰横边收到两侧槽唇，沿槽的纵向接匀底布和窄边，带间透出的槽底保持干净。

[局部对照（左参考、右当前）](review-01-evidence/front-waist/R09-comparison.png) · [框选](review-01-evidence/front-waist/marked.png)

### R10 中槽交叉系带缺交点并露出断端

图层 `054  skirt_lacing/cross_lacing`、`060  skirt_lacing/cross_lacing`  
位置 `[1305, 1737, 135, 480]`，证据画面为合成。

两深度合看，中段约 y1940–2070 的左右斜带成为数个张开的 C 形，裹入槽唇的回端有小尖和断缝。默认合成还有一处斜带在交叉处上、下描边对不上。参考是一组带有明确压叠的连续 X 带，端头沿各自斜率入槽。按参考逐根补回中段交点与带宽，配准 `054` 的藏段和 `060` 的露段，把藏段的短搭放到槽唇后。保留斜带之间透出槽底的菱形间隙。

[局部对照（左参考、右当前）](review-01-evidence/composite/R10-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [中槽独显及交叉系带分片合看](review-01-evidence/detail/R10.png)

### R11 腰蝴蝶结两圈缺边线

图层 `079  skirt_lacing/left_bow_loop`、`080  skirt_lacing/right_bow_loop`  
位置 `[1189, 1724, 368, 265]`，证据画面为合成。

两环从结头外展的上弧与内臂有数段只有色块边，图左环顶变成软钝线，图右环左内边在腰布上接近消失。参考两环都有连续外边、内孔边，以及翻折处由窄到宽的明暗。现在两侧腰面与环臂容易混读。分别补上本环的长边及内边，在转角接好浅边和折回暗面，保持环孔和根部在结头后的关系。

[局部对照（左参考、右当前）](review-01-evidence/composite/R11-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R12 腰结两条长垂带的长边失线

图层 `076  skirt_lacing/left_bow_tail`、`077  skirt_lacing/right_bow_tail`  
位置 `[1268, 1735, 206, 604]`，证据画面为合成。

这两条垂带的中段与底段有长距离只剩暗色剪影，贴中槽的一侧有小锯齿，跨低位双带处线宽也会突然变化。参考的两长边和斜底边连续可追，带根折面逐渐收窄。带端在深裙上缺少清楚厚度。按参考的原有斜率沿两条长边和底边补墨线与本带厚度，消掉局部毛边，保留卷折根的本体暗面。

[局部对照（左参考、右当前）](review-01-evidence/composite/R12-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R13 图左双横带截在吊条旁

图层 `009  skirt_waist_straps`、`065  skirt_waist_straps`、`044  left_skirt_tag/suspension_tabs`、`062  left_skirt_tag/suspension_tabs`、`067  left_skirt_tag/suspension_tabs`  
位置 `[878, 2078, 191, 172]`，证据画面为合成。

环后到左吊牌两条吊条的范围内，`065` 的上下横带各缺一段可见面。现有上、下带从裙里突然冒出，靠右吊条旁可见向左的细尖。参考两道带从图左裙侧连续走过吊条，亮条只在约 x940–1025 一带按实际交点穿进穿出。现在条带像挂空，吊牌的悬挂路径也难辨。把 `009/065` 接界前移到真实回折处，在裙前恢复横带露段，再用 `044/062/067` 在真实交点安排短藏量和亮色露段。两条吊条要顺各自轴线接到红牌背部。

[局部对照（左参考、右当前）](review-01-evidence/composite/R13-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [吊条、腰带各自分片合看](review-01-evidence/detail/R13.png)

### R14 图右双带绕髋端有碎头和台阶

图层 `009  skirt_waist_straps`、`065  skirt_waist_straps`、`033  right_skirt_buckle_tabs/upper_buckle_tab`、`073  right_skirt_buckle_tabs/upper_buckle_tab`  
位置 `[1793, 2094, 188, 249]`，证据画面为合成。

上带回头在外弧上方露出一截黑色皱团，下带回折有角状断接，同区还露出 `073` 上缘的尖切口。参考是两道各自连续的圆顺暗带，最高白扣压住下带附近的承托布。现在短根互相穿出，曲线在外侧失去厚度。把 `009/065` 的各自弧顶、内外边和带面明暗对齐，对下带保留适当搭量，让承托片的短根藏回去。依参考保留最高扣的露出量。

[局部对照（左参考、右当前）](review-01-evidence/composite/R14-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [双腰带分片合看与挂片独显](review-01-evidence/detail/R14.png)

### R15 图右上挂片的暗布有多边形拼缝

图层 `033  right_skirt_buckle_tabs/upper_buckle_tab`、`073  right_skirt_buckle_tabs/upper_buckle_tab`、`034  right_sleeve_buckle_strap`  
位置 `[1880, 2175, 224, 258]`，证据画面为033/073 同衣片合看。

只开 `033/073` 时，最高白扣右上直至大袖扣下方的暗布出现浅色多边形边和局部突变，接界形状仍可从一侧完整追到另一侧。深度图明确两段是同一块承托布，大袖扣遮其中的短桥。白扣与暗布的关系在参考中连续。沿挂片斜向布纹接齐两段的亮暗与外边，将搭接放入真正受扣底遮挡的面积。保持两分片的深度和本挂片上的三枚白扣。

[局部对照（左参考、右当前）](review-01-evidence/right-tab/R15-comparison.png) · [框选](review-01-evidence/right-tab/marked.png) · [挂片分片合看与合成](review-01-evidence/detail/R15.png)

### R16 图右上下挂片叠边漏出红三角

图层 `071  right_skirt_buckle_tabs/lower_buckle_tab`、`073  right_skirt_buckle_tabs/upper_buckle_tab`  
位置 `[1938, 2367, 160, 167]`，证据画面为合成。

上挂片有一段锐角悬在下挂片根部之上，两片之间可见红袖三角与平行灰线。参考该处以暗布窄叠边直接相接。转动挂片时这处缺量会进一步暴露。按实际斜接线补足 `071` 上根的遮挡量，修顺 `073` 下缘，两层在微移时依旧有净搭接。保留相邻裸露红袖和白扣轮廓。

[局部对照（左参考、右当前）](review-01-evidence/composite/R16-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R17 红牌漏了原有白色小弧

图层 `070  left_skirt_tag/tag_plate`  
位置 `[763, 2220, 326, 295]`，证据画面为合成。

中央数字两侧原有的两枚浅白小弧不见了，字样周围的牌面局部明暗也被压平。侧脚外缘一带出现贴得很近的第二根细线。参考能同时看见黑字、白包边、两小弧和侧脚的单道外缘。缺失改变了牌面图样。参考取样或按原位置复绘小弧和红面内部的轻微明暗，用单一平滑外缘接侧脚。保留牌面数字和浅侧脚的小开口。

[局部对照（左参考、右当前）](review-01-evidence/composite/R17-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R18 吊牌白线圈的根部和边线有拼接痕

图层 `069  left_skirt_tag/hanging_cord_loop`、`070  left_skirt_tag/tag_plate`  
位置 `[658, 2490, 216, 295]`，证据画面为合成。

线圈上方，牌底下额外露出一片白色接头和横缝，线圈两侧有断续细线和毛边。参考从下方一个可见接头连续转到细长白线，尾端和圈内保持开。当前上根像多叠了一枚分离的小零件。让接头在 `070` 正下方留下适量隐藏搭量，把多余横缝融回本体，沿原线宽清理整段边线。保留尾尖到主线的开口及圈孔。

[局部对照（左参考、右当前）](review-01-evidence/composite/R18-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R19 图左白环的圆周和孔后露布有误

图层 `074  left_hip_ring`、`025  cropped_jacket/right_sleeve/sleeve_body`、`046  high_waisted_skirt/upper_skirt_tier`  
位置 `[766, 2100, 153, 153]`，证据画面为合成。

白环外上沿与内下沿出现双细线和碎点，孔内右下则露出颜色过硬的深灰三角。参考外环轮廓为连续的深边，孔内斜界两侧仍有暗红过渡。当前孔像被另一块黑三角插进来。用 `074` 恢复一道平滑外廓和自然的孔唇厚度，再核对 `025/046` 在孔下的可见交接，沿参考露布恢复斜界边的暗红关系。保持孔心透空及环外的裙袖覆盖。

[局部对照（左参考、右当前）](review-01-evidence/composite/R19-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R20 图右后垂片长短斜尖缺外轮廓

图层 `011  skirt_back_tails/left_tail`  
位置 `[1899, 2912, 373, 788]`，证据画面为合成。

`011` 的短折片斜底和长片尖端几乎只剩裁切边，长片靠右下的斜边有局部阶梯。参考的深线从外缘连续转过两个斜尖，中央纵折线一直落到底。当前两尖显得薄且有断续切边。顺各自原外轮廓从底斜线接回侧边，补足尖端墨线和布边厚度，修平小台阶，保留中间折线和内外长短差。

[局部对照（左参考、右当前）](review-01-evidence/composite/R20-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R21 图左后垂片的斜底线与尖端失接

图层 `012  skirt_back_tails/right_tail`  
位置 `[461, 2910, 364, 792]`，证据画面为合成。

`012` 长片左下的深描边半途消失，到长尖右直边又露出双线和小矩形毛刺。参考一笔深边沿斜底线回勾到尖端，内折短片和长片有明确层面。现在尖端读成裁切后未修边。把长斜底、尖端和右直边接成连续单轮廓，修去凸点，按原折线保留两折面相接的明暗。

[局部对照（左参考、右当前）](review-01-evidence/composite/R21-comparison.png) · [框选](review-01-evidence/composite/marked.png)

## 颈带、胸结和短外套

### R22 颈带的两唇拼成碎双线

图层 `001  neck_band`、`098  neck_band`  
位置 `[1220, 829, 306, 157]`，证据画面为001/098 同衣片合看。

`001/098` 组合时，前口上沿浅边时而双线、时而断开，图左口角有小尖，前片下缘的深线局部偏淡。穿衣参考的颈带在领内收紧，纯衣服参考的椭圆口沿只有一条可追的亮暗边。现有线条读成套了两层细边。沿同一口弧对齐前后两段，把浅描边放在实际近唇上，后唇内壁接齐两折点，修顺前片下缘。保留后内壁、前后独立和两粒饰钉。

[局部对照（左参考、右当前）](review-01-evidence/neck-band/R22-comparison.png) · [框选](review-01-evidence/neck-band/marked.png) · [颈带后幅独显与分片合看](review-01-evidence/detail/R22.png)

### R23 两片白翻领的折口与下缘线失接

图层 `093  blouse/left_collar_flap`、`094  blouse/right_collar_flap`  
位置 `[1043, 902, 655, 250]`，证据画面为合成。

双翻领内尖靠颈带的位置少了折口处的短线，外下边的深边变成浅灰软边，转角处有细碎残线。纯衣服和穿衣参考都可见清楚的领根折点、外下缘及立体厚度。边线丢失后白领和胸结上缘粘成一块。按参考补连续的轮廓和本领片的折回厚度，单独连好两片的内尖和外弧。保留中央领口开口与原有小图案。

[局部对照（左参考、右当前）](review-01-evidence/composite/R23-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R24 衬衣窄门襟的竖边与底扣失真

图层 `052  blouse/bodice`  
位置 `[1304, 971, 126, 708]`，证据画面为合成。

两条门襟边从白圆结饰下至入腰位置时粗时细，靠图右的竖边有一段发灰近乎消失。底扣外圆有重暗边。参考两条细深线连到腰口，扣边是一圈清楚的单线。当前门襟看起来变宽变窄，底扣也被描重。对齐上下端点，沿本门襟续好两竖线和两侧窄色阶，恢复底扣圆周和本扣的明暗，保持顶部短领口透空。

[局部对照（左参考、右当前）](review-01-evidence/composite/R24-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R25 胸结图右上展片缺整段斜描边

图层 `090  chest_bow/left_upper_flap`、`091  chest_bow/right_upper_flap`  
位置 `[1014, 1051, 709, 331]`，证据画面为合成。

`090` 从结根斜落到底角的内侧，看得到白布面和紫色折纹，原有深轮廓几乎消失。`091` 根段靠上的边线则由清线突变为浅碎边。参考两片沿各自斜边封住，折线在结头下有收笔。当前图右上片尤其容易和白下片连为一片。把各自内外长边接到尖角，按线宽渐收把结根画完整。保留独立上展片和本体灰紫折纹。

[局部对照（左参考、右当前）](review-01-evidence/composite/R25-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R26 胸结白下叠片的阶梯角有细须

图层 `085  chest_bow/left_lower_flap`、`086  chest_bow/right_lower_flap`  
位置 `[1068, 1280, 600, 285]`，证据画面为085/086 同时独显。

`085/086` 独显及合成时，靠近门襟的两个下折角都有小缺口、短飞线和墨边末端残点，外侧折角也有局部浅双边。参考是清晰的阶梯拐点和连贯单线。细须在原尺寸已经可见，拉开展片会进一步暴露。参照各自阶梯轮廓重画转折点，清掉散笔和重线，在结根下续齐轮廓与衔接布色。保留两个下叠片自己的尖角和独立层。

[局部对照（左参考、右当前）](review-01-evidence/lower-flaps/R26-comparison.png) · [框选](review-01-evidence/lower-flaps/marked.png)

### R27 短外套肩缘和翻领同一边被重复描线

图层 `004  cropped_jacket/jacket_body`、`108  cropped_jacket/jacket_body`  
位置 `[696, 958, 1344, 548]`，证据画面为合成。

红外套双肩到翻领的外侧可见一对平行细线和碎暗边。在前后身合看时，背身领弧的两端与亮红肩回折各有硬折点。参考外轮廓清楚连成一根，内壁和领边在实际折返处交接。朝胸的一侧翻领边在参考有可追的深线，当前多处只剩红白色块接界。沿外肩只留真实外缘描线，将背身和前片在肩回折处接准，并补全各自的内沿和翻领折线。保留开襟以及后身层和前身层的独立性。

[局部对照（左参考、右当前）](review-01-evidence/composite/R27-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [前后外套同衣片合看](review-01-evidence/detail/R27.png)

### R28 图右白瓣饰上角压错翻领

图层 `101  jacket_right_chest_badge`、`110  jacket_right_chest_badge`、`108  cropped_jacket/jacket_body`  
位置 `[1708, 1342, 239, 260]`，证据画面为合成。

右白瓣饰上端偏右的白尖压到红翻领正面，左下卷钩也跨到拉链齿上。参考只从翻领下缘露出白瓣、圆孔和少量下端折回。右上白尖会打断红翻领的完整轮廓。重新沿实际翻领内缘划定 `101/110` 的藏露范围，接好独显时白瓣饰外边，并让红翻领覆盖应藏的白尖。保留开放的圆孔和完整瓣形。

[局部对照（左参考、右当前）](review-01-evidence/composite/R28-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [白瓣饰分片合看与色块](review-01-evidence/detail/R28.png)

### R29 图右白瓣饰下方有三角透底

图层 `024  cropped_jacket/left_sleeve/sleeve_body`、`108  cropped_jacket/jacket_body`、`004  cropped_jacket/jacket_body`  
位置 `[1876, 1430, 76, 201]`，证据画面为合成。

约 x1883–1925、y1470–1555，红前襟竖边与右袖的斜线之间在默认合成中透出灰背景。两层各自独显可见边线在此没有搭上。参考同处红布连续，斜线位于红面上。该缺口在原尺寸已可见。沿参考的袖侧和前襟交接补画一个带真实布面明暗的相互搭接，在两侧现有线条处接顺并消除灰孔。保留附近饰件的开口与独立层级。

[局部对照（左参考、右当前）](review-01-evidence/composite/R29-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [分别隐藏袖筒和前襟的补量对照](review-01-evidence/detail/R29.png)

### R30 图右前襟白色斜记号及相邻细节漏画

图层 `108  cropped_jacket/jacket_body`  
位置 `[1697, 1523, 205, 492]`，证据画面为合成。

白色斜记号的左端少了与拉绳旁相接的细弯和一小块白色，右尖少了黑色细分线。相邻黑色图形的斜收尾也由细长尖线变成了钝头。参考这些细节连成可读的装饰笔画，拉绳只盖其中经过的部分。现在图形简化。按同坐标修复上方白记号及黑图形细尾，延伸到拉绳正常盖住的位置，保留下方四行标记的排布。

[局部对照（左参考、右当前）](review-01-evidence/composite/R30-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R31 双侧白拉链齿缝被画成双灰栅格

图层 `108  cropped_jacket/jacket_body`  
位置 `[803, 1406, 1090, 681]`，证据画面为合成。

左右弧形齿带从翻领下转折一路到下端，齿缝出现规则两条灰线和粗线屑，弯区边线反复断开。参考白齿用清楚的深线逐个分开，弧段齿形略随线转。默认大小能看出齿带发灰、重复和分格糊。按左右原齿位置分别取样或逐段描画，保持齿间线的单一和转向自然，把两边包边接到实际末齿。保留图左止端小眼及图右夹口的短净搭。

[局部对照（左参考、右当前）](review-01-evidence/composite/R31-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R32 图右拉头和方环的边缘破碎

图层 `105  jacket_zipper_pull/zipper_slider`、`120  jacket_zipper_pull/pull_ring`、`122  jacket_zipper_pull/zipper_slider`、`124  jacket_zipper_pull/pendant`  
位置 `[1610, 1985, 102, 177]`，证据画面为合成。

`105/122` 合看仍能在头部看出横缝和突出的白碎边，`120` 的方环内外周看起来像几段断续的虚线。参考方环轮廓光滑，在上端由夹口压住，下端由坠片压住。小件叠合后当前像两段错位的铰接。对齐拉头的藏露分界，修出首尾一体的夹口转面，再把方环四边画成连续的金属轮廓与适当厚度。维持方孔透空和坠片连接次序。

[局部对照（左参考、右当前）](review-01-evidence/composite/R32-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [拉头分片合看与方环独显](review-01-evidence/detail/R32.png)

### R33 图左长短拉绳拼缝与齿带相撞

图层 `103  jacket_drawcords/right_drawcord/short_tail`、`104  jacket_drawcords/right_drawcord/long_tail`、`112  jacket_drawcords/right_drawcord/short_tail`、`113  jacket_drawcords/right_drawcord/long_tail`、`108  cropped_jacket/jacket_body`  
位置 `[838, 1405, 126, 311]`，证据画面为图左两条拉绳各自的前后段同时独显。

长、短两绳各自合看时，白面根部有细斜分界，外轮廓在切换处同时改变线宽。合成时短绳根多盖了一截齿缝。参考两绳各从齿带内侧露出，白带的侧线接到底端，真正的绳根藏在翻领后。现在既露拼缝又损伤拉链纹样。按每条绳自己的轴线接匀分片内的白布和侧边，将藏露线退到齿带内缘的实际遮挡处，保留长绳的黄端和短绳独立层。

[局部对照（左参考、右当前）](review-01-evidence/left-cords/R33-comparison.png) · [框选](review-01-evidence/left-cords/marked.png) · [两条拉绳分别合看前后段](review-01-evidence/detail/R33.png)

### R34 图右长拉绳白面有斜拼缝

图层 `102  jacket_drawcords/left_drawcord`、`114  jacket_drawcords/left_drawcord`  
位置 `[1736, 1424, 83, 383]`，证据画面为102/114 同衣片合看。

`102/114` 合看，白色绳面有一根从上左到右侧上部的细斜边，绳身原有深外沿又在根段转到可见段时淡失。参考露出的白带为连续的一条，自翻领下接出至黄端。当前外套翻开时会露出明显布片接缝。沿同一绳面重接相同明度的白布和侧缘线，清除斜切线并留短隐藏搭量。保留钩住翻领的根段与前段独立。

[局部对照（左参考、右当前）](review-01-evidence/right-cord/R34-comparison.png) · [框选](review-01-evidence/right-cord/marked.png) · [图右拉绳前后段合看](review-01-evidence/detail/R34.png)

## 袖口、袖筒和局部明暗

### R35 图左袖口后唇像另挂一枚环

图层 `015  cropped_jacket/right_sleeve/cuff`、`018  cropped_jacket/right_sleeve/cuff`  
位置 `[254, 2639, 220, 129]`，证据画面为合成。

图左 `015/018` 合看，细酒红后唇整个垂到前口外，留下显眼的新月空槽，并在两端接成局部重尖。穿衣参考的手腕紧贴前唇下缘，口沿只在两侧收回。移去袖筒看补全区，后唇仍读成附加线圈。将 `015` 贴回 `018` 的腕口弧，在两个腕侧折点完整接到前唇，画出窄而有厚度的内壁。保留自然腕孔和独立前后唇。

[局部对照（左参考、右当前）](review-01-evidence/composite/R35-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [原穿衣角色腕口](review-01-evidence/detail/R35-worn.png) · [袖口前后唇合看](review-01-evidence/detail/R35-joined.png)

### R36 图右袖口后唇凸成下挂环

图层 `014  cropped_jacket/left_sleeve/cuff`、`017  cropped_jacket/left_sleeve/cuff`  
位置 `[2267, 2644, 215, 127]`，证据画面为合成。

图右 `014/017` 合看，后唇从红收口底缘垂出一圈，在靠裙侧形成暗尖。穿衣参考的腕从同一条紧凑红缘下伸出，贴外弧回进去。当前袖口外形变为一块红袖口加一枚垂环。收拢后唇的上下跨度，让两侧折点接在原前唇端点，改画合理的酒红内壁厚度，再用无袖筒和默认合成两种状态检查腕口。

[局部对照（左参考、右当前）](review-01-evidence/composite/R36-comparison.png) · [框选](review-01-evidence/composite/marked.png) · [原穿衣角色腕口](review-01-evidence/detail/R36-worn.png) · [袖口前后唇合看](review-01-evidence/detail/R36-joined.png)

### R37 图左鼓袖近腕的斜褶线断失

图层 `025  cropped_jacket/right_sleeve/sleeve_body`、`018  cropped_jacket/right_sleeve/cuff`  
位置 `[237, 2454, 332, 204]`，证据画面为合成。

鼓袖暗红面近内侧只有边缘发虚的明暗尖点，参考有一条自折点落到袖筒下缘的斜线。筒到收口的边也从参考的单道交界变为两条红黑平行线。线位错误让收口看成另贴上去的一片。沿暗红折面的参考走向接回自有褶线，对齐筒下缘与细袖口上搭，用一条连续的接边表现原厚度。

[局部对照（左参考、右当前）](review-01-evidence/composite/R37-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R38 图右鼓袖近腕折线与收口边缺接

图层 `024  cropped_jacket/left_sleeve/sleeve_body`、`017  cropped_jacket/left_sleeve/cuff`  
位置 `[2152, 2457, 335, 191]`，证据画面为合成。

右腕侧暗红折叠面目前以软色块结束，缺少从斜面收进接角的细线。外侧从筒下线转到细袖口还有一个小台阶。穿衣和纯衣服参考都能追到这一斜折尖和完整的筒口线。当前暗面失去明确折向。复绘本袖斜褶至参考接点，再对齐 `024` 的下线和 `017` 的搭边。维持收口条纹和前后独立。

[局部对照（左参考、右当前）](review-01-evidence/composite/R38-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R39 图左袖带下的袖轮廓和回带有尖折

图层 `025  cropped_jacket/right_sleeve/sleeve_body`、`021  left_sleeve_buckle_strap`、`031  left_sleeve_buckle_strap`  
位置 `[278, 1902, 174, 347]`，证据画面为024/025 同时独显。

隐藏袖束带时，`025` 在约 x410、y1950 的红黑斜纹外缘有倒刺，带下原遮挡的位置是一段带直角的长直边。束带分片合看，外回绕约 x395、y1970 还有细三角切缝。参考外袖沿斜纹平滑转入鼓面，带端在袖边圆顺回折。袖带移开时会露出裁口。沿外袖轮廓补平刺点和折台，续上薄黑纹边，再把 `021/031` 的折口及带面明暗合准。保留束带正常回折。

[局部对照（左参考、右当前）](review-01-evidence/sleeves/R39-comparison.png) · [框选](review-01-evidence/sleeves/marked.png) · [袖布独显与束带两分片合看](review-01-evidence/detail/R39.png)

### R40 图右袖带下的袖轮廓和回带有台阶

图层 `024  cropped_jacket/left_sleeve/sleeve_body`、`022  right_sleeve_buckle_strap`、`034  right_sleeve_buckle_strap`  
位置 `[2292, 1914, 188, 340]`，证据画面为024/025 同时独显。

只看袖布，`024` 外缘在约 x2325、y1950 露突角，在扣下又转成尖折直线。`022/034` 合看时，回段折口的斜缝和色差围成一小片三角。参考外袖轮廓贴着条纹延续，带端的近面与回面通过圆弧相接。硬断口会在配件移开时暴露。先补袖面独立外弧和纹样，再按同一折点与统一带宽给前后带接色、补线。

[局部对照（左参考、右当前）](review-01-evidence/sleeves/R40-comparison.png) · [框选](review-01-evidence/sleeves/marked.png) · [袖布独显与束带两分片合看](review-01-evidence/detail/R40.png)

### R41 胸结白圆扣的外圈描重

图层 `096  chest_bow/center_knot`  
位置 `[1321, 1121, 94, 90]`，证据画面为合成。

圆扣下半外侧出现双黑边和细碎锯齿，圆面底部原有的淡灰体积渐变较弱。参考外圈、浅环和内圆线之间间距清楚。当前圆扣贴到深结根时显得像叠了两条外框。沿参考清成一道外圈，补回浅环及圆面自己的色阶，与深色结布相接处留下准确遮挡，保留内圈。

[局部对照（左参考、右当前）](review-01-evidence/composite/R41-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R42 两腰眼的圆边不连续

图层 `057  skirt_lacing/horizontal_lacing`、`058  skirt_lacing/waist_eyelets`、`082  skirt_lacing/horizontal_lacing`  
位置 `[1223, 1680, 294, 76]`，证据画面为合成。

两腰眼上缘、眼内边各有一圈间断的深线和多余的浅细边，图右眼在短带穿入处还有厚度跳变。参考是可追的单一眼缘，短带沿内唇进孔。当前远近面的交关系模糊。清顺 `058` 的内外缘，沿同一孔唇对齐 `057/082` 的回端与露带边线，保持实际孔内透空和露带跨度。

[局部对照（左参考、右当前）](review-01-evidence/composite/R42-comparison.png) · [框选](review-01-evidence/composite/marked.png)

### R43 图右椭圆翻领饰外圈有双线

图层 `117  jacket_lapel_fittings/left_lapel_eyelet`  
位置 `[1874, 1252, 120, 126]`，证据画面为合成。

椭圆饰上部和外右沿出现分离的两道暗边，部分亮边像虚线。参考只有一个连贯的外边，厚度主要由下方紫灰侧面表现。当前外形发毛。沿参考曲率接为平滑单边，保留紫灰侧面和中心椭圆的原明暗。

[局部对照（左参考、右当前）](review-01-evidence/composite-detail/R43-comparison.png) · [框选](review-01-evidence/composite-detail/marked.png)

### R44 图左袖宽斜纹的暖灰亮面被压黑

图层 `025  cropped_jacket/right_sleeve/sleeve_body`  
位置 `[508, 1326, 362, 574]`，证据画面为合成。

图左袖远离前襟的宽斜条也整体呈近黑色，白色肩条几个分格线偏宽发虚。参考在相同的无遮区保有暖灰黑亮面和清晰的小段深线。两条黑纹由宽到窄的层次被削弱。用原始可见布色恢复宽条的暖灰亮面与暗边，按参考修细白肩条分隔，并接顺至领下隐藏段。保留已清理的配件投影区域。

[局部对照（左参考、右当前）](review-01-evidence/composite-detail/R44-comparison.png) · [框选](review-01-evidence/composite-detail/marked.png)

### R45 图右袖宽斜纹的明暗和白肩条走样

图层 `024  cropped_jacket/left_sleeve/sleeve_body`  
位置 `[1901, 1339, 331, 561]`，证据画面为合成。

图右宽暗条的外半段同样被压成近黑，白肩条在上肩衔接处变宽，分格线模糊。参考不受外套覆盖的部分保有柔和灰黑色阶，白条沿肩线转向。颜色和线宽变化让左右肩条都比参考沉重。按该侧参考恢复斜纹的暖灰色阶和肩条的分段，在 `024` 自己的补全段延续相同轮廓和布色。

[局部对照（左参考、右当前）](review-01-evidence/composite-detail/R45-comparison.png) · [框选](review-01-evidence/composite-detail/marked.png)

### R46 白衬衣露布有多组新增灰褶

图层 `052  blouse/bodice`  
位置 `[997, 1329, 743, 338]`，证据画面为合成。

胸结两侧到腰口，在参考相对平整的露布上，当前出现多组深而宽的斜褶和明显的收腰扇形暗带。隐藏胸结、白领时可追到这些线是 `052` 的布面。大面积新增褶形改变了胸布的体积，还把门襟外围变暗。以纯衣服参考的白布底色、局部自褶和窄侧灰边重画露布，把补全折纹渐收在遮挡内。衬衣底下保持连续白布，只保留本衣片的明暗。

[局部对照（左参考、右当前）](review-01-evidence/composite-detail/R46-comparison.png) · [框选](review-01-evidence/composite-detail/marked.png)
