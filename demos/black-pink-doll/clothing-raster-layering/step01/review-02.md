结论：需要修复

# 衣服分层第二轮独立检查

确认 41 处需要返修。优先处理图右胸饰孔后的衣料缺口、双袖口后片内壁、裙身补全褶面和腰带穿绕。其余各项按下面的画布位置修复。

## 检查范围和证据

- 在 Krita 中打开保存的 `clothing-raster-layering/step01/clothing-depth.kra`，核对 `groups.json`、`occlusion.json` 及对应 `parts/` 色块。49 个终止衣片和 68 个深度编号与工程逐一对应。逐层查看了 68 个独显和 68 个隐藏上方衣层的状态，18 个含多个深度的逻辑衣片另行合看。检查包含默认合成、原尺寸与局部放大对照、被挡布面、开口和遮挡衔接。
- 工程根节点下是 68 个绘画层，未发现显隐蒙版，启用和停用两种检查无可切换对象。通过绘画层显隐和其实际透明区域核对衣料及孔口。原穿衣角色用于核对颈口和腕口形态。本次检查范围是衣服分层。
- `clothing.png` 与当前工程使用同一画布坐标。每项框选使用 `[x, y, 宽, 高]`，图左、图右均按观看方向。对照图左为纯衣服参考，右为标出的当前状态，位置保持一致。附图中的 `solo` 为独显，`below` 为隐藏上方衣层，`part` 为同一逻辑衣片分片合看，`map` 为色块图。穿衣图局部按原位置裁取，图上标示裁切坐标。
- [整图参考、当前合成及穿衣参考](review-02-evidence/overview.png) · [默认合成框选](review-02-evidence/composite/marked.png) · [小件细节框选](review-02-evidence/composite-details/marked.png)

## 裙身与粉斜叠片

### R01 白衬裙卷口变成碎色块

图层 `038  underskirt`。画布框 `[514, 2864, 1715, 258]`。

在长裙下方露出的白裙摆，图左、中央和图右多处卷口都有灰紫横印、孤立的浅色方块和模糊的断边。参考各褶在转口处有清楚的细描边，亮正面接浅紫侧面，末端沿自己的卷唇回弯。当前合成的白裙摆读成一排拼片。按参考逐褶恢复白边下沿、转点和内折的细灰紫线，把每个侧面接回对应布面，清掉跨褶的印痕。保留褶间原有露空。

[局部对照（合成）](review-02-evidence/composite/R01-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [图左卷口](review-02-evidence/details/006-white-left.png) · [中央卷口](review-02-evidence/details/006-white-center.png) · [图右卷口](review-02-evidence/details/006-white-right.png)

### R02 白衬裙被盖区的纵褶退化为整条平带

图层 `038  underskirt`。画布框 `[570, 2226, 1600, 701]`。

在 `038` 独显及只留它与下层时，腰根到卷口上方是一组边缘近直、明暗近乎恒定的灰紫长条，多条在卷口前平截或突然变成模糊色块。纯衣服参考只露出下段，但露出的每个卷口能辨出自己的转面和曲率，色块图的上部是连续布面。显露补全区时，直条无法接到相应卷面。由可见卷口向上续画各自的褶脊与谷侧，按褶势收窄和融色，在腰弧保留自然汇褶。

[局部对照（独显）](review-02-evidence/underskirt/R02-comparison.png) · [框选](review-02-evidence/underskirt/marked.png) · [相关状态放大](review-02-evidence/details/whiteroot.png)

### R03 长裙补全褶面在卷口前断成灰雾和硬楔

图层 `040  skirt_lower_tier`、`046  high_waisted_skirt/upper_skirt_tier`。画布框 `[659, 2470, 1455, 579]`。

`040` 独显时，中央至右侧数道纵褶在相近高度突然改成灰紫雾带，卷底上方还穿出多条硬斜楔。默认合成仍能在短裙下方看到这组断面。参考的长裙宽卷各有连续的暖灰正面、暗内折和细卷唇，布面跟随自身弧度。保留已成形的宽卷外缘，从各卷的正面和侧壁反推褶势向上续画，清除横跨褶谷的散灰和楔形接边。用隐藏 `046` 与默认合成复核。

[局部对照（独显）](review-02-evidence/lower-skirt/R03-comparison.png) · [框选](review-02-evidence/lower-skirt/marked.png) · [相关状态放大](review-02-evidence/details/longskirt.png)

### R04 图左短裙卷口的缺口和叉尖仍在

图层 `046  high_waisted_skirt/upper_skirt_tier`。画布框 `[552, 2465, 566, 325]`。

在红牌白线圈上方和更靠左的卷口，`046` 的折回暗面出现小三角缺口、楔尖和细边叉开，长裙在默认合成下掩住其中一段。参考的短裙在图左外角转下，卷唇经过线圈后连到下一褶，暗内壁沿回折接住亮边。按参考转折重描图左各段卷唇和连续内壁，将断口补到同一斜率，收掉外凸线须。保留各褶的开口和长裙自己的卷。

[局部对照（合成）](review-02-evidence/composite/R04-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/hemleft.png)

### R05 右髋短裙布面缺纵褶，腰下褶带与参考失配

图层 `046  high_waisted_skirt/upper_skirt_tier`。画布框 `[1010, 1960, 910, 565]`。

参考在右短摆下方到双腰带之间能追到几道向右外展开的细折线和窄回面。当前这块布近乎平面，中央相应区域又被数道边缘笔直的宽暗带抢占，独显时自腰根直落到卷前。裙褶的方向和厚度因此丢失。以短摆、双横带之间仍可定位的线段为锚点恢复褶脊和回面，在遮挡下顺同一方向补接。保持腰根已经连通，去掉替代褶线的硬暗带。

[局部对照（合成）](review-02-evidence/composite/R05-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/shortroot.png)

### R06 粉斜叠片顶端有重复白缘和小白刺

图层 `042  skirt_right_overlay`、`049  skirt_right_overlay`、`065  skirt_waist_straps`。画布框 `[1535, 2195, 118, 161]`。

参考里上腰带上沿只露出清楚的单白尖，两腰带之间的白条与粉边各有明确边界。当前顶尖带细黑白重边，`049` 独显在下切口左侧还有三角白刺，`042` 与 `049` 合看在该处有窄白阶。以顶尖和露出的两段轨迹对齐两片，在下腰带后留有重叠，把白条和粉色斜面沿相同边线续画，消掉三角刺和双线。

[局部对照（合成）](review-02-evidence/composite/R06-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/pink.png)

### R07 粉斜叠片的下段外斜边多出白线

图层 `042  skirt_right_overlay`。画布框 `[1740, 2510, 180, 350]`。

上挂片盖住外斜边后，参考在其下方转为深色外边并接入下摆暗包边。当前 `042` 的浅白线一直沿外斜边亮到右下角，在暗包边外留出一个白端。叠片因此多了一道和内侧白色 L 线抢眼的亮边。按上下挂片之间和下摆端的参考还原深色斜边，白线只画到参考可见的位置，并顺接下包边。

[局部对照（合成）](review-02-evidence/composite/R07-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/pink.png)

## 腰身、裙带和裙侧五金

### R08 中槽交叉系带的穿绕路径错位

图层 `054  skirt_lacing/cross_lacing`、`060  skirt_lacing/cross_lacing`、`056  high_waisted_skirt/fitted_waist`。画布框 `[1313, 1740, 121, 485]`。

上下分片合看时，槽中段多出一段平行折返，下段出现规则菱形和外露圆头。默认合成的上、中、下几次压线次序也与参考的长斜带、短回折及下端连线对不上，左右槽侧能见到短弧断头。按参考从结下到两道腰带逐段描出穿入点和压线关系，`060` 留可见交叉，`054` 只画入槽的连续回段。分片在槽唇下接住，保留布底可见的空隙。

[局部对照（合成）](review-02-evidence/composite/R08-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/waistcross.png)

### R09 前腰槽唇有伸入槽底的残线和断续黑边

图层 `056  high_waisted_skirt/fitted_waist`。画布框 `[1287, 1874, 175, 359]`。

独显 `056`，在腰封横线高度，两条纵唇上留着数道短黑横刺。槽尾及两外边还出现粗细交替的黑色节段和方形接点。参考中腰封到槽侧收住，暗槽底可以从系带缝隙看到，着色与纵向布边连续。去掉伸进槽底的短笔，沿纵唇重接细线，末端转入下沿时统一线宽和明暗，保留前槽与后腰分层。

[局部对照（独显）](review-02-evidence/front-waist/R09-comparison.png) · [框选](review-02-evidence/front-waist/marked.png) · [相关状态放大](review-02-evidence/details/waistcross.png)

### R10 腰蝴蝶结两环缺少自己的翻折内侧

图层 `079  skirt_lacing/left_bow_loop`、`080  skirt_lacing/right_bow_loop`。画布框 `[1187, 1720, 380, 275]`。

两环独显都形成近乎等色的窄带，孔底位置尤其是图左外折点带尖折，内缘没有参考里沿条带转过去的狭窄暗侧面。合成时环读成平轮廓，厚度和翻折方向不清。依参考分别在 `079`、`080` 续画内唇和折面，将底弧接到两侧，保留中央透明孔与结头下的短搭接。

[局部对照（合成）](review-02-evidence/composite/R10-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/bodicechest.png)

### R11 两个腰眼孔边与横带穿入点不顺

图层 `057  skirt_lacing/horizontal_lacing`、`058  skirt_lacing/waist_eyelets`、`082  skirt_lacing/horizontal_lacing`。画布框 `[1220, 1680, 303, 84]`。

当前两只眼圈为粗亮环线，内缘的暗侧壁很窄且不连续，`057` 与 `082` 合看上、下边在结下各有小台阶。参考眼圈有清楚的内口和连续浅外圈，横带端经孔缘转入，孔在带两侧能辨出厚度。复描眼圈的自身侧壁与内外两缘，修齐横带藏段与可见段的共同轮廓，核对去掉结头和恢复合成两种状态。

[局部对照（合成）](review-02-evidence/composite/R11-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/eye.png)

### R12 图左腰带回段变成平截和针尖

图层 `009  skirt_waist_straps`、`065  skirt_waist_straps`。画布框 `[868, 2056, 275, 191]`。

`009` 独显的两根左回段一根收成细针，一根是平切碎块。和 `065` 合看，近侧上带在吊条旁有硬台阶和内折重线。参考的两道带沿髋部斜向经过吊条，分别维持平顺带宽，之后进入外套下遮挡。按参考的两条走向各补自己的回端，用同一内外弧接合前后段，把藏边留在短摆和腰髋之后。

[局部对照（合成）](review-02-evidence/composite/R12-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/hipwrap-l.png)

### R13 图右腰带绕髋端混入裙褶和挂片的线

图层 `009  skirt_waist_straps`、`065  skirt_waist_straps`。画布框 `[1760, 2073, 235, 270]`。

右侧两道带在 `009`、`065` 合看时带面夹着与下方裙褶同向的竖黑痕、与上挂片对齐的色块，低带外回有透明缺刻和叠出的尖片。参考此处两道独立的弧形带各自连续转入髋后。用各带自己的明暗重画回弧和暗侧壁，清掉跨带残线及多边形色块，同曲率接前、后片，保留两带之间的空隙。

[局部对照（合成）](review-02-evidence/composite/R13-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/hipwrap-r.png)

### R14 图右上挂片根部仍有腰带残线和矩形拼补

图层 `033  right_skirt_buckle_tabs/upper_buckle_tab`、`073  right_skirt_buckle_tabs/upper_buckle_tab`。画布框 `[1895, 2174, 214, 288]`。

`033` 与 `073` 合看，最高白扣后面有平底暗块、横竖线和剪出的三角边。合成时在低腰带及袖扣之间还能看到方台，外侧斜布面上也有灰暗接痕。参考最高扣后是一条连续回绕的本件暗带，压叠关系由真实外缘形成。先覆盖两片中的腰带残线，按最高扣后弯折画同一暗布透视，再接顺两片的斜外缘及穿插位置，保持袖扣独立。

[局部对照（合成）](review-02-evidence/composite/R14-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/hipwrap-r.png)

### R15 图右下挂片藏根有硬切暗块

图层 `071  right_skirt_buckle_tabs/lower_buckle_tab`、`073  right_skirt_buckle_tabs/upper_buckle_tab`。画布框 `[1970, 2350, 220, 249]`。

`071` 独显时，最高一枚白扣上方的暗布根出现椭圆暗块和折角分明的多边形，左缘还散成尖缺。隐藏 `073` 后也能看出补面与外侧回弧没有接成一个平面。参考只露出根部向下扣延续的近侧，色块图显示这里应是同一根连续挂片。沿露出段的斜势重画 `071` 的藏根和内折，清掉切片、杂线和尖缺，让新布根搭入 `073` 后方。

[局部对照（独显）](review-02-evidence/lower-buckle-tab/R15-comparison.png) · [框选](review-02-evidence/lower-buckle-tab/marked.png) · [相关状态放大](review-02-evidence/details/lower-tab-root.png)

### R16 图左吊条少了白尖，分片接点发毛

图层 `044  left_skirt_tag/suspension_tabs`、`062  left_skirt_tag/suspension_tabs`、`067  left_skirt_tag/suspension_tabs`。画布框 `[921, 2088, 133, 174]`。

参考中两条吊条在腰带处交错，图右一条在红牌上方还有明显的白色斜尖。当前该段变成薄暗尖，白片在其上方平截。三深度合看时白段与暗段还有阶梯，`062` 独显可见细白碎点。沿参考两条各自的走向补回斜白尖，将三层的布边及侧线对齐，去掉残点，核对穿过两道横腰带的遮挡。

[局部对照（合成）](review-02-evidence/composite/R16-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/tags.png)

### R17 图左红牌的红面和厚边出现拼块

图层 `070  left_skirt_tag/tag_plate`。画布框 `[748, 2208, 348, 347]`。

当前红底出现几块直边分明、饱和度跳变的红色补块。黑白数字及外框局部有平行细线和毛齿，右下侧厚边被压成一条细灰线。参考的红面有连续明暗、单道清楚的白框和连贯的灰紫侧壁。用原牌同位置的笔触恢复红面过渡和侧壁转折，收成单一轮廓，保留数字、两枚白小弧、白侧脚及各自分界。

[局部对照（合成）](review-02-evidence/composite/R17-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/tagplate.png)

### R18 图左髋白环的孔后露出灰黑裙楔

图层 `074  left_hip_ring`、`025  cropped_jacket/right_sleeve/sleeve_body`、`046  high_waisted_skirt/upper_skirt_tier`。画布框 `[765, 2100, 160, 151]`。

纯衣服参考的孔内两侧均为红布，间隔一条细暗折线。当前孔内右下约三分之一落成灰黑楔，缘内还有粗暗边。`025` 与 `046` 独显确认这块暗面出自下层交界，`074` 的孔为透明。把孔后的可见区域交给袖身补足暗红折面，局部收顺裙侧交叠线，从环层自身收细孔唇边。保留真实透空，检查单独移动白环时仍可见正确下层。

[局部对照（合成）](review-02-evidence/composite/R18-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/ring.png)

## 颈口、胸结和前襟

### R19 颈带前后唇仍有重复口线

图层 `001  neck_band`、`098  neck_band`。画布框 `[1224, 830, 298, 99]`。

前后片合看及默认合成时，近唇中段到右口角有两道粉灰阶梯线，右口角和上弧还有细碎墨边。参考为单条轻薄近唇弧，暗色后壁顺势接到两个口角。沿参考弧统一前后片的共同边界，把近唇高光留给 `098`，`001` 画完整后内壁并在口角搭接。保留颈口和两枚白饰钉。

[局部对照（合成）](review-02-evidence/composite/R19-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/neck.png)

### R20 两片白翻领失去下缘的连贯厚度

图层 `093  blouse/left_collar_flap`、`094  blouse/right_collar_flap`。画布框 `[1045, 956, 654, 191]`。

参考白领尖转到下弧时有细深线及窄侧面，折回一直收至两片领根。当前下弧多处只剩淡灰细边，图左领尖附近有碎像素，根部短折线失接，白领叠在胸结上时两者读成相贴的薄纸。按各自领尖与根部的原转点续接边线和自有折面，薄厚沿弧变化，保留领尖贴面图案、中央开口和两片独立层。

[局部对照（合成）](review-02-evidence/composite/R20-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [图左翻领](review-02-evidence/details/bodice-collar-l.png) · [图右翻领](review-02-evidence/details/bodice-collar-r.png)

### R21 白衬衣领口下的门襟接线位置错误

图层 `052  blouse/bodice`、`093  blouse/left_collar_flap`、`094  blouse/right_collar_flap`。画布框 `[1311, 973, 124, 96]`。

参考的小 V 口底往下至胸结前是一条中央接线，伴随两侧短折口。当前此处空缺中央线，两条门襟直边一起上伸，在胸结上缘撑出平直白条。保留小 V 口的留空，先在 `052` 从口底连一条中央近线至结头下，再将下部门襟的两侧长边收在结后。仅在翻领自己的画层续上各自领根的短折口。

[局部对照（合成）](review-02-evidence/composite/R21-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/blouse.png)

### R22 白衬衣底扣下弧被横向切掉

图层 `052  blouse/bodice`。画布框 `[1321, 1586, 108, 76]`。

`052` 独显与默认合成均可看到底扣圆环在接近腰线上缘时被水平截成一道平白线，两侧门襟又在同一高度折出尖角。参考为闭合圆钮与连续的两条窄边，底扣和腰口各有轮廓。恢复圆下弧和按钮明暗，接顺两侧竖线至腰口后，给纽扣留出本身的轮廓间隔。

[局部对照（合成）](review-02-evidence/composite/R22-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/blouse.png)

### R23 胸结白下叠片末端多了内侧锯口

图层 `085  chest_bow/left_lower_flap`、`086  chest_bow/right_lower_flap`。画布框 `[1068, 1285, 610, 288]`。

`085`、`086` 靠门襟的两条底边多出小 V 缺口、短勾和双细线。参考内边沿连续斜面落到门襟，仅靠外侧有设计上的阶梯折口，转面有清楚的浅紫自有折边。按左右可见的斜边接到各自终点，删掉内侧新增的 V 口和短勾，恢复外侧原阶梯的窄边与折面。布面和门襟保持各自归属。

[局部对照（合成）](review-02-evidence/composite/R23-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [图左下叠片](review-02-evidence/details/bodice-lowerflap-l.png) · [图右下叠片](review-02-evidence/details/bodice-lowerflap-r.png)

### R24 外套前后片的两个肩口回转点有拼接台阶

图层 `004  cropped_jacket/jacket_body`、`108  cropped_jacket/jacket_body`。画布框 `[946, 958, 851, 227]`。

只看 `004` 和 `108` 时，前片亮红包边在两端硬截入后片暗红领弧，交会处各出现一个抬高的尖角及叠线。参考露出的肩口亮边平顺转成后侧暗面，色块图也给的是同一外套轮廓。沿左右肩转点分别接顺内外弧，重画断阶两侧的短段包边，共用切线和渐变。核对合看及加回白衬衣后的肩缘。

[局部对照（衣片合看）](review-02-evidence/jacket-body/R24-comparison.png) · [框选](review-02-evidence/jacket-body/marked.png) · [相关状态放大](review-02-evidence/details/closed-shoulders.png)

### R25 图右胸饰环孔后仍透出背景，腋下补面留有重线

图层 `024  cropped_jacket/left_sleeve/sleeve_body`、`108  cropped_jacket/jacket_body`、`101  jacket_right_chest_badge`、`110  jacket_right_chest_badge`。画布框 `[1850, 1373, 99, 173]`。

纯衣服参考的白瓣开口透出连续暗红布。当前孔右半有一块真透明，画面背景穿过衣服，向下又沿右前襟露出近乎平行的两道暗线和斜形接片。隐藏胸饰前层后间隙更清楚。沿 `024` 与 `108` 的肩下斜褶补足各自应有的红布覆盖，清除拼接重线，在孔背面形成连续的实际衣料。保留 `101`、`110` 自己的孔和翻领遮住的边。

[局部对照（合成）](review-02-evidence/composite/R25-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [胸饰及孔后](review-02-evidence/details/badgen.png) · [袖身及前襟接缝](review-02-evidence/details/sleeve-top-r.png)

### R26 图右胸饰白瓣的外缘有灰楔和硬接线

图层 `101  jacket_right_chest_badge`、`110  jacket_right_chest_badge`。画布框 `[1719, 1350, 229, 244]`。

`101`、`110` 合看，两个中间白瓣末端有厚灰色切面，瓣谷留黑尖和双细边，最下卷尖也有一处生硬的明暗切换。参考相邻的白瓣由清楚的细深边和连续弧度区分，厚度随弧改变。沿原瓣谷与卷尖逐一续画，整理两深度分界处的同色布面和线宽，保留胸饰环孔及齿带压住的藏角。

[局部对照（合成）](review-02-evidence/composite/R26-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/badgen.png)

### R27 图左两根抽带盖到白拉链齿面

图层 `108  cropped_jacket/jacket_body`、`103  jacket_drawcords/right_drawcord/short_tail`、`104  jacket_drawcords/right_drawcord/long_tail`、`112  jacket_drawcords/right_drawcord/short_tail`、`113  jacket_drawcords/right_drawcord/long_tail`。画布框 `[848, 1388, 135, 164]`。

参考斜齿列连续从红翻领尖下经过长短绳根，抽带从齿后露出。当前白绳面擦过数颗齿的下缘，分隔黑线成了碎点。`108` 独显在齿下还有两段与绳根对应的浅灰残条。恢复白齿下沿及齿缝，清掉前襟中跟随绳根的灰白条。将长、短绳各自的两段交界退入齿带之后并接好边线，保留两条绳的区别及长绳黄端。

[局部对照（合成）](review-02-evidence/composite/R27-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/cordl.png)

### R28 图右长抽带与齿列交接处有双边

图层 `108  cropped_jacket/jacket_body`、`102  jacket_drawcords/left_drawcord`、`114  jacket_drawcords/left_drawcord`。画布框 `[1713, 1388, 174, 170]`。

图右绳根在白齿下方夹着灰白碎边，齿线局部被削成细须。`108` 独显有一条平行于齿带、带锯口的浅灰片沿。参考此处先读到完整齿列，长绳从齿后露出。按参考把齿列恢复到同一斜线，前襟只保留实际齿带和自己的窄边，在齿后平接 `102` 与 `114`。合成时齿缝与绳面都应连续。

[局部对照（合成）](review-02-evidence/composite/R28-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/cordr.png)

### R29 图右拉头和方环的金属边线、摆口相接失准

图层 `105  jacket_zipper_pull/zipper_slider`、`108  cropped_jacket/jacket_body`、`120  jacket_zipper_pull/pull_ring`、`122  jacket_zipper_pull/zipper_slider`、`124  jacket_zipper_pull/pendant`。画布框 `[1601, 1979, 126, 178]`。

当前 `120` 的内肩和底杆有方缺、灰碎边，`105` 与 `122` 合看在挂舌处显硬切。合成中 `108` 的直黑摆边侵入方环右侧，形成一条与环杆平行的黑带。参考的方环有连续的窄金属侧边，长孔露出下面腰布，坠片在底杆处连接。复描夹口、挂舌、内外缘和完整底杆，收顺短摆内边至环右侧，保留 `124` 的压叠和中央孔。

[局部对照（合成）](review-02-evidence/composite/R29-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/zipper.png)

### R30 右前襟白色斜划仍有断笔和杂点

图层 `108  cropped_jacket/jacket_body`。画布框 `[1764, 1510, 123, 137]`。

参考白划有一条明确的长尖和旁边短白笔，细黑尾线转折自然。当前白面边留着锯点，细尾成了突出的深黑楔，旁边散着单个暗点。参原位置续画长短两笔和细尾，把白划与红底的接边收干净，保留附近独立的黑纹排布。

[局部对照（合成）](review-02-evidence/composite/R30-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/marks.png)

## 袖身和袖口

### R31 图左肩白条失宽，隐藏袖山带硬接片

图层 `025  cropped_jacket/right_sleeve/sleeve_body`。画布框 `[600, 1173, 312, 448]`。

参考白肩条是一组沿外斜边等势收窄的短白面，下面红布的细斜褶接到翻领后。当前白条上半向内扩开，在切口留小红尖和暗线；`025` 独显时袖山还有明显红块硬边，参考可见的红布斜褶又缺下段。按白条两边重画宽度、原分刻与袖山藏端，用过渡红接顺本件褶势至翻领下。

[局部对照（合成）](review-02-evidence/composite/R31-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/sleeve-top-l.png)

### R32 图右肩白条首段有折钩和深红接片

图层 `024  cropped_jacket/left_sleeve/sleeve_body`。画布框 `[1892, 1234, 268, 342]`。

参考白条从翻领肩后窄窄连续下行，短分线跟随同一条外沿。当前首段在翻领侧做成宽钩状，`024` 独显上缘有红尖、内侧有独立深红块，切线突然变向。恢复白条的两条斜边和原分刻，沿袖山自己的边收窄并接到下方已连续的白面，融掉红块的硬界。

[局部对照（合成）](review-02-evidence/composite/R32-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/sleeve-top-r.png)

### R33 图左宽斜纹末端有硬黑三角，入袖带处起台阶

图层 `025  cropped_jacket/right_sleeve/sleeve_body`、`021  left_sleeve_buckle_strap`、`031  left_sleeve_buckle_strap`。画布框 `[370, 1740, 357, 300]`。

`025` 独显及合成中，靠外轮廓一端的暖灰宽纹被直切成暗三角，窄黑纹和红细条在袖扣下方又收成一截凸台。参考宽条自身从暖灰缓变到侧暗，窄条沿圆袖斜着进入袖带。重接同一弧上的宽纹渐变，让红、黑窄纹保持原走向和线宽进入回带，消掉暗补片的竖边及扣底尖缺。

[局部对照（合成）](review-02-evidence/composite/R33-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/sleeve-line-l.png)

### R34 图右斜纹边缘有直拼界，窄纹在袖扣前被横截

图层 `024  cropped_jacket/left_sleeve/sleeve_body`、`022  right_sleeve_buckle_strap`、`034  right_sleeve_buckle_strap`。画布框 `[2042, 1735, 363, 311]`。

`024` 独显可看到宽纹最外段有明显垂直色阶切换，靠袖带的黑窄纹在合成中还出现横向黑楔与红唇。参考宽纹到侧缘连续变暗，窄条顺斜势进入袖带。用原暖灰至暗部的过渡重画宽纹，修顺窄条在 `022`、`034` 之间的进带口，保持袖带前后为独立绘画层。

[局部对照（合成）](review-02-evidence/composite/R34-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [相关状态放大](review-02-evidence/details/sleeve-line-r.png)

### R35 图左鼓袖近腕缺斜褶，接袖口有双红沿

图层 `025  cropped_jacket/right_sleeve/sleeve_body`、`018  cropped_jacket/right_sleeve/cuff`。画布框 `[233, 2400, 333, 331]`。

纯衣服参考和穿衣图中，鼓袖的暗折面有一条斜细线收至内侧腕角，与袖口上沿汇成一点。当前暗面末端化成圆软块，细线没到腕角，袖身下沿又与 `018` 上沿露出两道平行红线。重画 `025` 自身斜褶至原腕角，并在腕角让鼓袖边和袖口上缘顺接，保存原红黑斜条的方向。

[局部对照（合成）](review-02-evidence/composite/R35-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [穿衣腕口、分片及合成](review-02-evidence/wrist-left.png)

### R36 图右鼓袖与腕角缺少同一折线的接点

图层 `024  cropped_jacket/left_sleeve/sleeve_body`、`017  cropped_jacket/left_sleeve/cuff`。画布框 `[2146, 2400, 353, 345]`。

参考中暗折面沿细斜线从袖面接到靠裙一侧腕角，曲面在该处收尖。当前 `024` 的暗斑边融成半圆，斜线和原尖角都没接到 `017`，合成在腕角看到平直的红边。将袖身前折线接至原腕角，按参考恢复折角至外轮廓间的本体明暗，在同一落点接续袖口边。

[局部对照（合成）](review-02-evidence/composite/R36-comparison.png) · [框选](review-02-evidence/composite/marked.png) · [穿衣腕口、分片及合成](review-02-evidence/wrist-right.png)

### R37 图左后袖口没有连续的内壁面

图层 `015  cropped_jacket/right_sleeve/cuff`、`018  cropped_jacket/right_sleeve/cuff`。画布框 `[265, 2648, 200, 91]`。

`015` 独显只见两根红线围出椭圆。与 `018` 合看，线环被近片压住，仍看不到一段有厚度的后壁向两端回接。穿衣图显示近口贴着腕侧收拢，口沿的两个转点可以用来定位该开口。以近口底弧定位两端，在后层画出有宽度的暗红内壁和回边，与近唇共用同一组口角。保留中间的穿腕空间，避免外圈向下挂出。

[局部对照（独显）](review-02-evidence/cuff-image-left/R37-comparison.png) · [框选](review-02-evidence/cuff-image-left/marked.png) · [穿衣腕口、分片及合成](review-02-evidence/wrist-left.png)

### R38 图右后袖口缺贴腕的回壁与共用口角

图层 `014  cropped_jacket/left_sleeve/cuff`、`017  cropped_jacket/left_sleeve/cuff`。画布框 `[2275, 2646, 201, 89]`。

`014` 是窄双线圆环，环围出的透明区域和 `017` 的近口折边互相错开。穿衣图在裙侧和袖外侧各有一个收拢口角，近唇贴着实际腕部。按这两个转折点重设后唇的暗红面和折返边，使前后弧在穿腕口两侧连接，保留两层深度与适当的开口。合看时内壁应读成袖口本身的回面。

[局部对照（独显）](review-02-evidence/cuff-image-right/R38-comparison.png) · [框选](review-02-evidence/cuff-image-right/marked.png) · [穿衣腕口、分片及合成](review-02-evidence/wrist-right.png)

## 小件轮廓

### R39 胸结白圆饰的外圈有灰台阶和白刺

图层 `096  chest_bow/center_knot`。画布框 `[1338, 1133, 76, 74]`。

当前 `096` 独显即可见白圆饰右缘翘出白刺，底弧的暗边变成较粗的灰阶梯，圆饰和深色结头相遇处有硬直切点。参考保留一条连贯的外圈和一条略内收的暗线。依原圆心和半径整理外弧连续性，修净白刺并让接点落在结头下，保留白亮面和内部细圈。

[局部对照（合成）](review-02-evidence/composite-details/R39-comparison.png) · [框选](review-02-evidence/composite-details/marked.png) · [相关状态放大](review-02-evidence/details/chest-button.png)

### R40 图右椭圆翻领饰外缘发毛成双边

图层 `117  jacket_lapel_fittings/left_lapel_eyelet`。画布框 `[1877, 1255, 111, 120]`。

`117` 独显时上缘和左缘都有灰色外线接出第二道浅边，右下侧的灰紫窄壁与边线粘在一起。参考的外侧是一根明确细深线，窄壁有自己的灰紫过渡。以原椭圆轮廓理顺单线和侧壁，去掉重描毛边，保留原灰紫中心和金属倾斜方向。

[局部对照（合成）](review-02-evidence/composite-details/R40-comparison.png) · [框选](review-02-evidence/composite-details/marked.png) · [相关状态放大](review-02-evidence/details/silver-r.png)

### R41 吊牌白线圈的外轮廓及接头倒角失线

图层 `069  left_skirt_tag/hanging_cord_loop`。画布框 `[654, 2497, 228, 284]`。

`069` 的圈外弧和直杆侧边在深裙上大段只见白色，方接头上缘、右倒角有碎灰白。参考线圈细外缘连续至开口，方接头有清晰的短暗边和转面。沿原曲线补本件自己的细轮廓及倒角明暗，修净碎点，保留线圈端与直杆间的开口。

[局部对照（合成）](review-02-evidence/composite-details/R41-comparison.png) · [框选](review-02-evidence/composite-details/marked.png) · [相关状态放大](review-02-evidence/details/cord-hook.png)
