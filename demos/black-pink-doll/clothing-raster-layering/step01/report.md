# Black Pink Doll 衣服分层绘画报告

## 交付与验收

- 绘画工程为 [clothing-raster-layering/step01/clothing-depth.kra](clothing-raster-layering/step01/clothing-depth.kra)，画布 2736 × 4096，RGBA 8 位。49 个终止衣片对应 68 个 Krita 原生绘画层。层表按从后到前排列，默认显隐已经保存。
- 正式工程保存并关闭后由 Krita 重新打开。逐层核对名称、顺序、UUID、边界、显隐和画素，68 层一致。合成导出与保存前一致，逐层独显结束后恢复的合成也一致。视觉验收检查了原尺寸的接边、领口、袖口、带端、扣环和裙摆。
- 分组中 `hiddenInReference` 为 `true` 的衣片数量为 0。本工程无需专用透明度蒙版或剪贴组。袖口、门襟短缺口、方环、腰眼及系带圈使用有透明像素的绘画层表达实际开口。深度分片在各自真实叠放的部位衔接。
- 每片先使用 `prepare_part_reference` 生成灰底和三色图。小件按原配准位置组成配对图集后生成，关键衣片与疑难部位先后独立生成。图集拆回各自原始位置，应用现有轮廓与实际深度分界。Krita 局部修复白胸结描边和根部、腰槽及结环边、拉链末端和贴腕内壁的接色。

## 参考对照与上游差异

- 场景参考为 [纯衣服原参考](clothing-part-layering/references/clothing.png) 和 [原穿衣角色](part-layering/references/simplified-subject.png)。纯衣服参考用于画布坐标配准，穿衣参考用于确定收口和颈带的前后交接。
- 图左和图右袖口的上游开口位于裙侧的延出段。按穿着图把后唇移至红色收口下摆，改成贴腕窄内壁，近唇与后唇在两侧折点衔接，斜孔透空。预览中露出的窄酒红边来自后唇。
- 图右前襟原色块把齿带区域延到方环内。将齿末收在拉头夹口，调整短摆内边，并按外翻领、肩侧与腋下的交接把背身和前片分开。背身专绘肩口回片、内壁和后摆。方环独显用完整的顶杆和底杆，合成时由前夹和坠片覆盖连接处。
- 保留裙面自有褶皱明暗，清除了衬衣上的白胸结阴影、袖筒上的扣带和袖口跨色块的锐角投影。裙面、袖筒和补全衣片的褶线强弱及隐藏褶位采用了重绘版本。
- 裙腰束带、吊牌吊条、腰槽交叉带、领口颈带以及袖束带等仍按各自遮挡关系保留既有深度分片。裙内暗片、白底裙和长后飘带独立。最终图层与更新后的色块和深度表逐项核对。

首轮绘画曾写回以下三个终止部件 SVG。本轮返修的范围见文末。

- [clothing-part-layering/parts/cropped_jacket/left_sleeve/cuff.svg](clothing-part-layering/parts/cropped_jacket/left_sleeve/cuff.svg)
- [clothing-part-layering/parts/cropped_jacket/right_sleeve/cuff.svg](clothing-part-layering/parts/cropped_jacket/right_sleeve/cuff.svg)
- [clothing-part-layering/parts/cropped_jacket/jacket_body.svg](clothing-part-layering/parts/cropped_jacket/jacket_body.svg)

分组说明通过 `edit_groups` 写入 [groups.json](clothing-part-layering/groups.json)，完整 49 条部件深度通过 `edit_occlusion` 写入 [occlusion.json](clothing-part-layering/occlusion.json)。两项工具均通过校验并生成深度预览。

## 复用与图层映射

袖口、颈带和配件的多深度分片共享各自的衣片绘画来源。外套背片单独生成。后腰回片于本轮以同件灰底参考及三色图重绘，直接保留连续的后腰布面和回口。左右衣片独立配准。生成来源编号见表后。

| 原 part ID | 实际绘画层 | Krita UUID | 深度 | 区域与顺序依据 | 生成来源 |
| --- | --- | --- | ---: | --- | --- |
| `neck_band` | `001  neck_band` | `1d5ab193-2735-4062-af4c-f3440e0e445b ` | 1 | 后幅内壁为上方深色椭圆中从后上缘到前幅上缘下凹弧之间的区域，位于颈后；沿连接左右口角的同一条下凹弧接前幅，穿戴时颈部盖住后片相交处。 后内壁止于近唇，从左口约 (1236,870) 经 (1373,896) 接到右口约 (1507,866)，在实际颈后。 后内壁沿同一原口弧在前片后。左口在约 (1236,867)，弧中约 (1371,897)，右口约 (1507,864)。边线弱于前唇。 | G01 |
| `cropped_jacket/jacket_body` | `004  cropped_jacket/jacket_body` | `dc64124e-fa96-47e1-8f43-33da28e4a43c ` | 4 | 两肩衬衣上沿后的暗红肩口回片及从后领凹缘到后摆的连续背身，在 blouse/bodice、袖山及前腰衣装后。沿两肩回片转入亮红外翻领的沿口弧划分，经遮挡内顺袖山肩缝延至腋下，同前身连续。 深红后片独立画出肩口、内壁、两侧边及后摆，外翻领图案及齿带归 108 层。 后领两端的弧肩回入袖筒和落在白衬衣之后，有连续内壁。 | G02 |
| `high_waisted_skirt/fitted_waist` | `007  high_waisted_skirt/fitted_waist` | `a7beba18-4449-4f94-8f45-5e61e6ebd098 ` | 7 | 腰口左右侧折点绕向后腰、从后腰口弧到藏在腰髋后的后腰下缘的连续回片。以后腰口与前口的两端及各侧转缝下接腰髋为接界。位于腰背及衬衣入腰处后、短外套背身前；腰口保留穿入空间。 后腰画连续回片及两端侧转，原前槽复印形状已清除。 | G03 |
| `skirt_waist_straps` | `009  skirt_waist_straps` | `4d02f8ab-619a-4f7b-b6d8-8fc8907a7b54 ` | 9 | 双带越过图右髋外侧弧形折返线后贴向后腰的回绕段，以及图左从腰侧、短摆遮挡内接进前带的后返搭接。以各道带由前腰横扫转为沿髋侧后行的切线，和图左从遮挡内转到前腰的出带线，分别连续接前带；藏在裙侧及腰髋之后。 图左在 x908 前与上带的斜侧转点回入裙后。图右约 x1892–1912 的上带端和 x1937 以右转端进入腰后，分界藏在髋侧。 左侧上带约 x918 与下带约 x904 之前为回绕端。右侧上弧端随 y2150–2178 的 x1910–1917 转入背面，下回约 x1940–1955 位于后髋。 | G04 |
| `skirt_back_tails/left_tail` | `011  skirt_back_tails/left_tail` | `a5252435-c3b4-48f6-85a3-af1a953a013e ` | 11 | 图右长斜尖与内侧短折面沿纵折线连续。根段藏在 underskirt 与裙层后，默认露在白褶下，摆入腿的投影范围时可由同侧腿及腿装遮挡。 | G04 |
| `skirt_back_tails/right_tail` | `012  skirt_back_tails/right_tail` | `7696a01e-7124-4444-b9c5-b94d7a8fcbf3 ` | 12 | 图左长斜尖与短折面同深度。根段短搭入 underskirt 与裙层后，默认露在白褶下，与同侧腿重叠时处在腿及腿装之后。 | G04 |
| `cropped_jacket/left_sleeve/cuff` | `014  cropped_jacket/left_sleeve/cuff` | `12c08f24-8c92-4051-bdfb-bae3fa2abe24 ` | 14 | 图右腕孔后唇与酒红内壁，沿红色收口下摆斜弧在约 (2290,2738) 至 (2460,2674)两端回接前唇。整个回缘在腕后，并处于图右袖筒 24 层、短裙 46 层及斜挂片后方。保留细长的透空开口。 后唇与内壁在腕后，墨红窄口不从近幅下方挂出，保持袖口实际通孔。 有面积的后内壁和回弧全在前片后侧，前后角处短搭，自身保留穿腕空间。 | G05 |
| `cropped_jacket/right_sleeve/cuff` | `015  cropped_jacket/right_sleeve/cuff` | `b194c405-e2cb-4db1-8c49-1e87831e6306 ` | 15 | 图左腕孔后唇与酒红内壁，沿红色收口下摆斜弧在约 (281,2677) 至 (448,2736)两端回接前唇。整个回缘在腕后，并处于图左袖筒 25 层与短裙 46 层后方。保留细长的透空开口。 后唇与内壁在腕后，墨红窄口不从近幅下方挂出，保持袖口实际通孔。 有面积的后内壁和回弧全在前片后侧，前后角处短搭，自身保留穿腕空间。 | G05 |
| `cropped_jacket/left_sleeve/cuff` | `017  cropped_jacket/left_sleeve/cuff` | `b1d52b99-623c-4b45-a73f-40757272e928 ` | 17 | 图右条纹收口近幅、弧形前唇与两端折口。以约 (2290,2738) 至 (2460,2674)为两端侧转点接后唇，在腕前，顶部伸进图右袖筒 24 层、短裙 46 层及斜挂片下方。 近幅在腕前，鼓袖覆盖上唇，保留条纹到侧转点的续接。 前唇和红黑条纹前幅共用后口两端，袖筒折线在同一腕角接入。 | G05 |
| `cropped_jacket/right_sleeve/cuff` | `018  cropped_jacket/right_sleeve/cuff` | `6c9e53b1-c423-41b9-b812-1a52db744e8d ` | 18 | 图左条纹收口近幅、弧形前唇与两端折口。以约 (281,2677) 至 (448,2736)为两端侧转点接后唇，在腕前，顶部伸进图左袖筒 25 层与短裙 46 层下方。 近幅在腕前，鼓袖覆盖上唇，保留条纹到侧转点的续接。 前唇和红黑条纹前幅共用后口两端，袖筒折线在同一腕角接入。 | G05 |
| `left_sleeve_buckle_strap` | `021  left_sleeve_buckle_strap` | `70114ae2-bc04-47a2-a038-c5336c75f63a ` | 21 | 图左宽束带在袖子最外侧绕入后方的回段；沿外侧凸出的带端与红袖轮廓相切、带面转向背侧的折线接前段，回带在 cropped_jacket/right_sleeve/sleeve_body 后。 贴袖的短回段在鼓袖后，边圈及带宽沿同一弧接前。 | G06 |
| `right_sleeve_buckle_strap` | `022  right_sleeve_buckle_strap` | `b383c192-ffa0-48c1-9129-a7055cfb451c ` | 22 | 图右宽束带越过红袖外轮廓后折的段落，沿外侧突出转点处的带宽折线连续接前段，在 cropped_jacket/left_sleeve/sleeve_body 后。 贴袖的短回段在鼓袖后，边圈及带宽沿同一弧接前。 | G06 |
| `cropped_jacket/left_sleeve/sleeve_body` | `024  cropped_jacket/left_sleeve/sleeve_body` | `2637084f-cff0-45a2-9dba-201f517f45f8 ` | 24 | 图右鼓袖连续到约 (2467,2499)–(2196,2629) 的斜下缘，压 cropped_jacket/left_sleeve/cuff 上搭。外翻领、跨缝的瓣饰、短裙和髋侧挂片在其前。right_sleeve_buckle_strap 的近面在袖前、远回段在袖后，袖面与条纹在带下连续。 图右腋下延进 108 前襟和白饰后约 x1858–1951、y1425–1637，袖筒在 4 后身前。近腕斜褶接入 17 的前缘，宽灰条与肩白条归本袖。 图右袖在白瓣孔背延至约 x1847–1973、y1360–1620，压住透明缝。局部下折向前襟已有包边转入。 | G07 |
| `cropped_jacket/right_sleeve/sleeve_body` | `025  cropped_jacket/right_sleeve/sleeve_body` | `16aa224e-de2f-4b54-947d-f208e19ce04f ` | 25 | 图左鼓袖上接肩缝、下压 cropped_jacket/right_sleeve/cuff，上侧由外套翻领遮，内侧由短裙侧折和白环遮。left_sleeve_buckle_strap 的前带在袖前、外侧回带在袖后，袖布完整。 图左袖带下回边有连续弧线，近腕斜褶接进 18 的前缘，自有暖灰宽斜纹完整。 图左袖身绕过髋白环，孔后红布与袖身连续；恢复肩白条、斜纹、卷袖至腕口的暗折线。 | G07 |
| `left_sleeve_buckle_strap` | `031  left_sleeve_buckle_strap` | `6220e6c2-a018-43c7-82be-73c854edb3d7 ` | 31 | 图左沿袖面斜跨的宽带、矩形带袢、多边形框扣及其上下两处内端。由袖外折线到裙侧同一斜折边，内端顺该边继续短搭入 high_waisted_skirt/upper_skirt_tier 后；扣和前带在鼓袖前。 可见带面在鼓袖前，外侧跨过折点即由袖筒遮住后片。 | G06 |
| `right_skirt_buckle_tabs/upper_buckle_tab` | `033  right_skirt_buckle_tabs/upper_buckle_tab` | `ed11b702-c65d-4f57-89de-992a2b33e21c ` | 33 | 同一承托布的两处短藏段：上端伸入图右髋双带下的根；临图右袖大扣处，沿深色底座左下斜边入底、到其下缘旁重新露出间的短桥。分界依双带捕捉根端的边缘与袖扣底座两段边缘，均顺斜布走向续前段。在鼓袖前、腰带与大扣底座后。 上根在腰带及袖扣下，扣底内短桥沿约 x1971 后、y2284+0.69(x−1980) 之上的斜接。 横过髋带和袖扣下的整段藏桥，主要切线在 x1965 前的 y2232 及其右侧的斜线。 | G06 |
| `right_sleeve_buckle_strap` | `034  right_sleeve_buckle_strap` | `6ed38774-9047-4b37-96c5-30ec114816f7 ` | 34 | 从外侧折线沿袖前直到深色多边形扣底、矩形带袢和跨面框，含从扣底内侧上、下露出的窄带端。底座压住 right_skirt_buckle_tabs/upper_buckle_tab 的局部承托布，内端沿同一斜挂片前缘转入该挂片的可见前段后方。 可见带面在鼓袖前，外侧跨过折点即由袖筒遮住后片。 | G06 |
| `underskirt` | `038  underskirt` | `7d1e67a7-1560-4c37-b5b5-82ed75dbe7e9 ` | 38 | 白褶层正面及折回保持连续，位于两条后垂片之前、skirt_lower_tier 之后。默认从深色卷口下露出，裙层遮住上搭，白褶遮住两条后尾根。 纵褶连续接到白裙的横向折回及最下缘。腰弧在暗裙后连续收边，保留白裙自己的折回明暗。 | G08 |
| `skirt_lower_tier` | `040  skirt_lower_tier` | `36db54c0-0470-4087-a62d-ccc6407e6c9a ` | 40 | 深色长裙的展开面、折回内面和两端窄回折随同一裙摆，位于白衬裙之前、短裙、右斜叠片、两髋挂片及裙牌线环之后，默认保持各卷口之间的可见叠边。 裙腹只保留本长裙纵褶，自有下侧宽卷由原位置接续。短裙卷口位于 46 层。 | G08 |
| `skirt_right_overlay` | `042  skirt_right_overlay` | `321f6166-fc4c-499d-aec0-6b5f9b469c02 ` | 42 | 从下道横绕带下缘后的斜叠片过渡到下方主体：内侧白色 L 形细边、粉宽边、外收细边和斜下包边。沿下带遮挡内、横穿斜片全宽接上端；内缘伸到 high_waisted_skirt/upper_skirt_tier 的斜褶和短卷口后，粉边与下包边在 skirt_lower_tier 前，外收边伸入髋侧扣带下方。 下段在约 y=2312+0.092(x−1610) 及其以下，处于短裙内侧卷口之后。 主体在下腰带覆盖后的斜界以下，白边和暗包边分别沿本版的内外侧。 | G09 |
| `left_skirt_tag/suspension_tabs` | `044  left_skirt_tag/suspension_tabs` | `7dd0f929-bf20-4509-90c0-640abe5a82dc ` | 44 | 图左吊条下端从约 (956,2205) 的亮段下缘到约 (937,2230) 红牌上缘的暗回接，在 high_waisted_skirt/upper_skirt_tier 后，顺左条斜走向接可见分片，末端连续守在牌背锚点。 图左吊条 x957 左、y2204 下方的暗根收入红牌之后。 图左 x957 前、y2200 下方的暗尾处在短裙后。 | G04 |
| `high_waisted_skirt/upper_skirt_tier` | `046  high_waisted_skirt/upper_skirt_tier` | `8761c153-8060-4553-b2ff-29a90f99b90a ` | 46 | 短裙褶根在 high_waisted_skirt/fitted_waist 束边后，贴髋布面与短褶、卷底连续，压裙侧袖缘、长裙及右斜叠片的下部内缘。右斜叠片的上端白细边、双腰带和裙牌在其前。仅遮左吊接条亮段至牌面的隐蔽回接。 约 x1258–1471、y1953–2240 的褶根跨过旧 U 槽，连续短裙补面位于 56 层前腰之下。左右卷口沿自身折回连续。 本轮沿髋部参考续接细折，去除错画转折。图左髋环后的裙侧暗边退到实际袖面前沿，袖片连续露于白环孔中。 | G10 |
| `skirt_right_overlay` | `049  skirt_right_overlay` | `067eeae5-b2cf-41f6-919c-828cdc3b49d7 ` | 49 | 从上道带上方的小白尖，经上道带下的连续根、双带之间的白细边，到下道带覆盖内的连接段；以下道带遮挡内的横切线接主体。位于短裙贴髋布面前、双带之后，白尖与带间小段默认可见。 上段在同一斜界以上，跨短裙片根并收入前腰带之后。 顶尖约 (1573,2205)，外露双段延续到下腰带下方约 y2312 的斜接界。 | G09 |
| `blouse/bodice` | `052  blouse/bodice` | `8b3444e2-1936-435a-8fd5-e70b851ab341 ` | 52 | 肩胸、深横缘与门襟连续，位于短外套后肩回片前、前襟与胸结及两白领之后。下固定圆钮归本片，衬衣下缘收入 high_waisted_skirt/fitted_waist 前片后。默认保持中央短领口缺口透空，胸结遮盖连续门襟。 小 V 下转用中央接线，两条下门襟边藏在结头之后。底扣圆周及其下的白布压入前腰后。 | G11 |
| `skirt_lacing/cross_lacing` | `054  skirt_lacing/cross_lacing` | `1fd5ed9a-f330-40c6-91d4-a28daa4cd5d9 ` | 54 | 沿中槽左右槽唇、每处斜带刚转入槽边的真实短回头。以每段斜带被槽边截断的连续边界接露段，回头在 high_waisted_skirt/fitted_waist 的对应前槽唇后。 后片收在槽唇的左右短回端。x 分界从上端约 1338、1406 渐转至下端约 1334、1416，在 56 之前的实际露段以外。 左右短回在槽唇后，随图左 x1330–1338 与图右 x1403–1421 的纵向变窄位置分切。 | G12 |
| `high_waisted_skirt/fitted_waist` | `056  high_waisted_skirt/fitted_waist` | `77e4b672-af29-48f8-b754-cd75c5272fd4 ` | 56 | 由相同侧转点展开的前腰片，含可见腰口、贴腰束边、连续中槽布底及槽侧布边；下止前束边下缘和低位上带上缘后的槽尾。压在 blouse/bodice 入腰下缘及短裙褶根前，位于外套前襟下；槽底在露出的斜系带后，槽唇盖住实际入槽的回段。 前槽底约 x1323–1427、y1850–2217，由窄纵唇护住斜带藏端，腰封横向终止在槽外。 图左唇约 x1330–1338，图右唇约 x1403–1421，从前腰横束边处连续向下；腰封横向止于槽唇外。 | G13 |
| `skirt_lacing/horizontal_lacing` | `057  skirt_lacing/horizontal_lacing` | `785884f9-860a-49e7-8027-2c42504e6a90 ` | 57 | 左右端在浅色眼圈孔沿转入孔内的短回段，以各自近结头侧孔唇曲线连接外露横带；在环缘后及前腰布面前，实际孔唇默认覆盖，孔内仍可透出。 左右终端在 x1261、x1478 附近进入眼圈边，深于 58。 横带两端在 x1262 及 x1476 附近收进 58 的孔唇背。 | G12 |
| `skirt_lacing/waist_eyelets` | `058  skirt_lacing/waist_eyelets` | `0cb7360f-c17f-4a5f-8f4c-72c24b723985 ` | 58 | 两浅环位于前腰布面前。孔心透空，skirt_lacing/horizontal_lacing 的回端在环唇后，露出带身在环唇前，两环作为同一固定绘画 part。 两眼圈按同一真实外轮廓保留内壁和透空孔，近带与眼圈后的回端都保留可显隐。 | G12 |
| `skirt_lacing/cross_lacing` | `060  skirt_lacing/cross_lacing` | `3c079f66-c693-44c0-9fb5-272c12e2644d ` | 60 | 槽内可见的中央交叉斜带、结头后的上根及低位上带后的短尾。各斜段在布底前、保持自身交点的压叠和间隙；顶部压在结头后，下端沿上道横带上缘入带后，相交处仅短搭。 前片在纵向槽唇之间。本带在藏端短搭时位于 56 前片前，在蝴蝶结垂带后。 左右槽唇间露出连续压线，保留自然间隙，结头和下腰带覆盖真实起止点。 | G12 |
| `left_skirt_tag/suspension_tabs` | `062  left_skirt_tag/suspension_tabs` | `06f70415-7899-45ae-9afa-8fe02fa5736e ` | 62 | 双条在横绕带边缘实际截断的入带回折段，沿各交点的实际带缘短搭。位于短裙面前、相应的 skirt_waist_straps 前带后；与露出段共用两条条身的轴线。 在真实横带边附近短搭于 65 后，其余纵向画面属 67。 仅保留 65 的两个带缘覆盖范围内的相应暗端。 | G04 |
| `skirt_waist_straps` | `065  skirt_waist_straps` | `6c7241cb-a355-4120-8abe-5bcf40530d7c ` | 65 | 两道带越过前髋、覆盖前裙面、中槽下端与斜叠片片根的部分，保留图右可见弧端及下带在最高白扣上缘内的短搭，到髋侧折返点接回段。图左两条吊接条跨带处由亮条压带，回入处带压在吊接条上。 图左跨两吊条的带面压过暗入带端，亮条可跨到前面。图右可见弧沿髋线，在 73 层最高白扣顶弧后短搭。 近幅盖住短裙与粉片片根，左侧亮吊条穿过双带，右侧回弧分别转入 9 层后的两处藏边。 | G04 |
| `left_skirt_tag/suspension_tabs` | `067  left_skirt_tag/suspension_tabs` | `aebb7061-0b19-4b36-a7e3-e1acc8ea513e ` | 67 | 双条的可见桥接段、下带上的亮条与带下露段，包含图左约 x959–976、y2148–2178 的亮边及灰楔，和图右约 x995–1011、y2168–2193 的连续灰窄段；仅在带缘实际挡住处接入带后，图左末端由约 (956,2205) 接裙后层，图右下尖接牌背。 跨腰带的亮条和两段可见尾在 65 前，向牌背连续短接。 两带露段及位置约 x979–993、y2204–2233 的白斜尖，带根进入牌背。 | G04 |
| `left_skirt_tag/hanging_cord_loop` | `069  left_skirt_tag/hanging_cord_loop` | `dc4dc611-a060-46a6-ace9-23443a39a649 ` | 69 | 主接头、主线和回环依次跨在短裙面、短卷口、裙长层前，沿全线同深。顶部少量搭接由 left_skirt_tag/tag_plate 底边遮住，环内与回曲末端的缺口按参考透出下层。 上接头止于 y2510 左右，沿自身斜面过渡到主线，环和尾尖的开口保留。 | G14 |
| `left_skirt_tag/tag_plate` | `070  left_skirt_tag/tag_plate` | `712f32c3-be8b-4b49-86b4-f52bc3620466 ` | 70 | 图左斜牌、侧支脚及无续线小接头在短裙之前。牌上缘压 left_skirt_tag/suspension_tabs 末端，底缘压 left_skirt_tag/hanging_cord_loop 根的短搭。侧支脚缝与小接头上方间隙保持开，背景透出。 | G04 |
| `right_skirt_buckle_tabs/lower_buckle_tab` | `071  right_skirt_buckle_tabs/lower_buckle_tab` | `2bb44abc-94e5-45d2-a851-51feb7b97d00 ` | 71 | 下组由斜接边接在上组之后，整体位于相邻袖布、斜叠片、长裙前，顶部露段自大扣底座以下始。三白扣贴深带的短折边随本片。上组遮本片根段，其余默认露出。 上根延至 y2372 左右，在 73 上挂片下形成连续暗布搭量，周边天然空隙开放。 回转上根约自 y2371 向下连续，藏入 73。明暗来自同片圆顺折面，下部露边与三扣保持独立。 | G06 |
| `right_skirt_buckle_tabs/upper_buckle_tab` | `073  right_skirt_buckle_tabs/upper_buckle_tab` | `d1e6f66a-7f6d-4aea-a1ac-d352faaac807 ` | 73 | 从腰带下露出的斜承托面、袖扣底座下缘旁续出的承托布、上组三枚浅扣及完整深色挂片，止于与下组的斜接边。最高浅扣顶弧位于下腰带回折边前，前缘盖袖扣内端；主体在侧斜叠片及下挂片根前。 可见承托布、三枚白扣和同幅下缘位于袖扣局部之上，根部藏入双带内，盖住 71 的延长上根。 对齐 33 的同幅暗面，外侧斜布与三枚银白扣归本层，覆盖 71 的上根。 | G06 |
| `left_hip_ring` | `074  left_hip_ring` | `eb89d361-4f75-4958-b48e-0f80009db981 ` | 74 | 图左厚白环横跨红袖与深色裙侧折边，整体在交界前。中心开孔透出实际红袖与裙侧斜界，环缘随裙侧锚点默认可见。 | G04 |
| `skirt_lacing/left_bow_tail` | `076  skirt_lacing/left_bow_tail` | `3ba9d980-c5bb-4f66-a066-68fdcc8c58f2 ` | 76 | 图右长垂带压交叉带、短裙及低位双带，窄根进入 skirt_lacing/left_bow_loop 内臂和结头后。整尾跨两道带均保持同一前深度。 | G12 |
| `skirt_lacing/right_bow_tail` | `077  skirt_lacing/right_bow_tail` | `30902b88-2432-4150-8538-acff9a1e0688 ` | 77 | 图左长垂带压交叉带、短裙及低位双带，窄根由 skirt_lacing/right_bow_loop 内臂和结头覆盖。两条长边和近直底边默认露出。 | G12 |
| `skirt_lacing/left_bow_loop` | `079  skirt_lacing/left_bow_loop` | `fe411807-fe69-4668-9198-31acf5e63cba ` | 79 | 图右完整回环越过贴腰固定束边，内臂在同侧尾根前，两端由横带与结头盖住，环孔透出裙面。 | G12 |
| `skirt_lacing/right_bow_loop` | `080  skirt_lacing/right_bow_loop` | `647d19b5-8aea-4cd7-93a6-7c70f18e584b ` | 80 | 图左完整回环位于同侧长尾根及腰身前、横带与结头后。可见内外环线连续，环内透出前腰片。 | G12 |
| `skirt_lacing/horizontal_lacing` | `082  skirt_lacing/horizontal_lacing` | `c3c329cb-8e10-42dd-8718-06f592c295fd ` | 82 | 两眼圈之间横向可见带身与结头下连续的中间短搭接，从两孔唇出带线接回段。压眼圈的内侧近缘及两结环的根，在结头后保持连续。 两眼之间的露段位于孔缘前，真实孔边继续覆盖藏段。 在孔唇前的连贯横带由 83 盖住中心，近幅上缘、下缘与左右短回共用切线。 | G12 |
| `skirt_lacing/center_knot` | `083  skirt_lacing/center_knot` | `cd5057ed-38d1-4e60-9ffe-db304ca4a4c8 ` | 83 | 中央深色束结压住横带中央、交叉带上端与两侧结环／长尾的根，默认显。沿实际相接边给各根留搭接并作为随动锚。 | G12 |
| `chest_bow/left_lower_flap` | `085  chest_bow/left_lower_flap` | `b65ab275-910b-4b1c-9a67-dc1a1352e873 ` | 85 | 图右白阶梯下叠片在胸布前、同侧上展片和深尾后。内尖与上圆饰围出中央门襟，短根在结头后。 靠门襟一侧只保留连续斜切线，外侧仍有该片设计的阶梯转折。 | G15 |
| `chest_bow/right_lower_flap` | `086  chest_bow/right_lower_flap` | `17e06745-d235-456d-9d14-231f413a1a87 ` | 86 | 图左白阶梯下叠片盖胸布，露在同侧上展片及深尾下，内侧白尖邻门襟，根部由结头压住。 靠门襟一侧只保留连续斜切线，外侧仍有该片设计的阶梯转折。 | G15 |
| `chest_bow/left_tail` | `088  chest_bow/left_tail` | `e3787edb-fab7-4dc0-aed4-89ca893d4799 ` | 88 | 图右深尾在同侧白下叠片前，窄根在中心结瓣和圆饰后，斜底边与门襟之间仍见白尖。 | G15 |
| `chest_bow/right_tail` | `089  chest_bow/right_tail` | `33af809d-a590-4c61-badf-b067a3c0bb28 ` | 89 | 图左深尾在同侧白下片前，由圆饰旁窄根连续下垂至斜底。根短搭到结头后。 | G15 |
| `chest_bow/left_upper_flap` | `090  chest_bow/left_upper_flap` | `c5972084-ee61-4ee2-a70c-ad99032d8729 ` | 90 | 图右宽白展片斜下缘压住白叠片。短根在中心结后，贴领处在 blouse/left_collar_flap 下弧后。斜宽面默认露出。 | G15 |
| `chest_bow/right_upper_flap` | `091  chest_bow/right_upper_flap` | `be5e222b-fe24-43a1-bc27-e230cbe0c922 ` | 91 | 图左宽白展片压同侧下叠片和胸布。顶边贴 blouse/right_collar_flap 下弧，靠中央根部由结头遮。 | G15 |
| `blouse/left_collar_flap` | `093  blouse/left_collar_flap` | `9fbd1a1c-1cc1-45b8-a255-d375ae0e7cc8 ` | 93 | 图右白翻领及方贴面压住肩胸布与同侧上展片的贴领短边，领根由 neck_band 前幅下弧遮，外端与外套门口邻接。 | G01 |
| `blouse/right_collar_flap` | `094  blouse/right_collar_flap` | `5b8247dd-bb44-41a1-8d99-c8bddb4ec7b5 ` | 94 | 图左白翻领及方贴面压在肩胸布和同侧展片贴领段前，根埋在 neck_band 前幅下弧后，保留中央短领缺口。 | G01 |
| `chest_bow/center_knot` | `096  chest_bow/center_knot` | `9ad74550-4738-4405-a2a1-4ddd264d97da ` | 96 | 中央结头含小结瓣与上方白圆饰，位于两翻领内端之间，压住全部胸结片根与门襟起点。默认可见，圆饰下弧保留至下纽的连续露出门襟。 | G15 |
| `neck_band` | `098  neck_band` | `fbf69da6-fdac-4003-b4cf-a6e072cd66d0 ` | 98 | 从同一条连接左右口角的前幅上缘弧向下至下弧的整个正面，含两枚浅色圆饰；在颈根和 blouse/left_collar_flap、blouse/right_collar_flap 根部前，口角接回后幅。 前片位于同一口沿之下，浅线只留在近唇，双饰钉归本片。 前唇沿同一原口弧着墨，前片含饰钉，在颈部与两白翻领根前。 | G01 |
| `jacket_right_chest_badge` | `101  jacket_right_chest_badge` | `a235ae44-125f-43ee-a84b-4997f687dc2d ` | 101 | 图右翻领折端与斜齿带遮住的胸饰上缘、支点及必要藏根；沿折端下轮廓及齿带外缘连续交接外露瓣面。藏于 cropped_jacket/jacket_body 前片之下、袖山之前，留窄搭。 沿翻领横穿瓣尖的斜弧入后，保持在 108 后。 齿带后方的隐藏连续白布薄面，位置随真实齿带路线。 | G16 |
| `jacket_drawcords/left_drawcord` | `102  jacket_drawcords/left_drawcord` | `55ddc4ae-d1bd-43e9-92ec-83ca3932cf91 ` | 102 | 图右翻领下和斜齿带后的小段带根，沿带身两边与齿带遮挡斜边的交点连续接露段；藏在 cropped_jacket/jacket_body 的折端与齿带后。 只保留绳带收入齿带后的折空和短搭。 后藏端止于齿带前实际可见边，保留连贯短搭。 | G16 |
| `jacket_drawcords/right_drawcord/short_tail` | `103  jacket_drawcords/right_drawcord/short_tail` | `9d8d4ef5-305b-4e08-8eb1-354328a9a51d ` | 103 | 图左斜齿带下靠开襟一侧的上根，以斜齿带遮住本短尾的那段边缘为接界，在翻领及齿带后短搭。 只保留绳带收入齿带后的折空和短搭。 后藏端止于齿带前实际可见边，保留连贯短搭。 | G16 |
| `jacket_drawcords/right_drawcord/long_tail` | `104  jacket_drawcords/right_drawcord/long_tail` | `9b52b9c1-8da6-4ca6-b73f-71427f695427 ` | 104 | 图左靠袖侧的长扁带上根，以齿带遮带的斜边、两侧交点为分界，藏在翻领及齿带后，沿原走向连前带。 只保留绳带收入齿带后的折空和短搭。 后藏端止于齿带前实际可见边，保留连贯短搭。 | G16 |
| `jacket_zipper_pull/zipper_slider` | `105  jacket_zipper_pull/zipper_slider` | `8b354bba-aa53-4916-9186-df169678fa11 ` | 105 | 图右末齿后窄回扣，沿末齿夹口的实际遮挡界接前夹片，短搭于 cropped_jacket/jacket_body 齿带后。 | G16 |
| `cropped_jacket/jacket_body` | `108  cropped_jacket/jacket_body` | `1bcbd6ce-365e-4c38-8411-0fc72421e64c ` | 108 | 由该沿口弧向外翻到前胸的左右外翻领、红色前襟、齿带与短摆束边，沿同侧肩缝并入腋下。位于袖山、白衬衣外侧和裙腰之前；翻领、齿带压住图右胸饰上缘、三根抽带的藏根，末齿盖住拉头后回扣。中央开襟留空。 图右齿带止于约 (1638–1658,2017) 的夹口，之后沿短摆内侧至 (1668,2119)，方环孔暴露下方裙面。 前襟两斜齿列覆盖相邻绳根。图右在 x1670–1689 的窄弧短摆位于方环右侧。 | G17 |
| `jacket_right_chest_badge` | `110  jacket_right_chest_badge` | `0c8a4556-4105-4220-a2b0-a032c80cf643 ` | 110 | 从折端与齿带边缘向红前襟及袖山露出的瓣面和跨过肩侧接界的弧瓣，位于前襟布底和 cropped_jacket/left_sleeve/sleeve_body 之前；靠开襟处有一段被同侧抽带上段压住。 外露白瓣留在 108 前，下勾与后端的纹样和边缘连续。 外侧可见白瓣和小卷尖，透明开口露出 24 层的暗红袖料。 | G16 |
| `jacket_drawcords/right_drawcord/short_tail` | `112  jacket_drawcords/right_drawcord/short_tail` | `cb7d6be5-9e61-4196-b894-3d4e9ad0f76f ` | 112 | 自同一斜齿带边露出的图左短白带，止于独立短底；红前襟在后，jacket_drawcords/right_drawcord/long_tail 沿靠袖边压本段。 过齿带斜边的露段在外套前襟上，带白面与本带后段连续。 可见前段自齿带下沿之后约 3 像素露出，齿缝保持清楚。 | G16 |
| `jacket_drawcords/right_drawcord/long_tail` | `113  jacket_drawcords/right_drawcord/long_tail` | `bc7c660d-3b84-4b6a-8fa7-3543dde674ac ` | 113 | 自该边出带后的长白带及黄末端，在红襟和 jacket_drawcords/right_drawcord/short_tail 邻边之前，黄端随整尾弯摆。 过齿带斜边的露段在外套前襟上，带白面与本带后段连续。 可见前段自齿带下沿之后约 3 像素露出，齿缝保持清楚。 | G16 |
| `jacket_drawcords/left_drawcord` | `114  jacket_drawcords/left_drawcord` | `29df6e9e-76bc-418b-8231-419d162a5aae ` | 114 | 从同一斜边出带后到端头的白扁带及黄端，连续垂在图右红襟上，前段叠过 jacket_right_chest_badge 的靠襟瓣沿。 过齿带斜边的露段在外套前襟上，带白面与本带后段连续。 可见前段自齿带下沿之后约 3 像素露出，齿缝保持清楚。 | G16 |
| `jacket_lapel_fittings/right_lapel_fittings` | `116  jacket_lapel_fittings/right_lapel_fittings` | `6facde21-0b1f-4873-95cb-80a4ff2eab1c ` | 116 | 图左黄斜方徽件及椭圆眼圈固定在同侧翻领表面，部件间留露布，眼圈保留中心内椭圆。两件均显于翻领前且无需额外插层。 | G16 |
| `jacket_lapel_fittings/left_lapel_eyelet` | `117  jacket_lapel_fittings/left_lapel_eyelet` | `5c70dc3c-e41a-4cdd-8977-8efb57444a0a ` | 117 | 图右单眼圈完整贴在折端外表面，前于翻领。默认保留内椭圆和底侧缘，抽带与胸饰由下方折端遮挡。 | G16 |
| `jacket_zipper_pull/pull_ring` | `120  jacket_zipper_pull/pull_ring` | `748c02d1-f98e-4b7d-b579-32b55a1d9696 ` | 120 | 镂空方环整体在短摆、前裙腰之前。顶杆中央由 jacket_zipper_pull/zipper_slider 前挂舌遮，底杆由 jacket_zipper_pull/pendant 短接片遮。环孔透出短摆。 方环内外轮廓与底杆均为本件金属。上、下遮挡分别来自拉头与坠片，孔透出实际下层。 | G18 |
| `jacket_zipper_pull/zipper_slider` | `122  jacket_zipper_pull/zipper_slider` | `7f2fdde8-3c2c-45e0-b2e0-8aaf3ab52f6c ` | 122 | 跨过齿带末端的正面夹片与中央挂舌，以夹口处与后回扣相接。在末齿、短摆及 jacket_zipper_pull/pull_ring 顶横杆前。 | G16 |
| `jacket_zipper_pull/pendant` | `124  jacket_zipper_pull/pendant` | `80cc1f24-ba03-4b2b-8390-47277ac165e3 ` | 124 | 短接片跨方环底杆，长矩形坠前于短摆下缘、裙腰与两道腰带，随方环挂点摆。接片只在底杆附近搭接，其他环孔仍默认透空。 | G16 |

### 生成来源

- G01 [call_60e78dc09365466189b141571b97140f.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_60e78dc09365466189b141571b97140f.png)
- G02 [call_a530293dfaec496e83d35a01ec7bdaff.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_a530293dfaec496e83d35a01ec7bdaff.png)
- G03 [call_856ab50decb04dd1bb4e91cf0bb754f7.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_856ab50decb04dd1bb4e91cf0bb754f7.png)
- G04 [call_908b01a0947a4cf6a09421a5e59173c5.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_908b01a0947a4cf6a09421a5e59173c5.png)
- G05 [call_0edcd71c5d8047e5854a03b2b7cb54e2.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_0edcd71c5d8047e5854a03b2b7cb54e2.png)
- G06 [call_bf75209e87144ed4a966b42650775805.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_bf75209e87144ed4a966b42650775805.png)
- G07 [call_38beba6e2bc5498f83d3c1a5311bac7e.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_38beba6e2bc5498f83d3c1a5311bac7e.png)
- G08 [call_2644fe3c2d614f19aa4af9a17f0a6c1a.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_2644fe3c2d614f19aa4af9a17f0a6c1a.png)
- G09 [call_7770edd7f6e242e4b714c74fef2c43d4.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_7770edd7f6e242e4b714c74fef2c43d4.png)
- G10 [call_ffc56f928c6447129f5cf483220698cb.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_ffc56f928c6447129f5cf483220698cb.png)
- G11 [call_d971b6b87f124f46b7d20a6068a9fade.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_d971b6b87f124f46b7d20a6068a9fade.png)
- G12 [call_8acc3925e7164cd0a2b59952abf9eded.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_8acc3925e7164cd0a2b59952abf9eded.png)
- G13 [call_985bae612fdf408e9525a928a8491af7.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_985bae612fdf408e9525a928a8491af7.png)
- G14 [call_305e899bbfc44020814172df2af80de8.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_305e899bbfc44020814172df2af80de8.png)
- G15 [call_c8d0ecb9aa0e41bf9572c3f4e81f0810.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_c8d0ecb9aa0e41bf9572c3f4e81f0810.png)
- G16 [call_03446d973b7548ffa21cb6ecdf21ec16.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_03446d973b7548ffa21cb6ecdf21ec16.png)
- G17 [call_ebbf05d2947a403abd75a4dd45435ce4.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_ebbf05d2947a403abd75a4dd45435ce4.png)
- G18 [call_dc7e5021d0da40e9b800cb09670b4b83.png](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_dc7e5021d0da40e9b800cb09670b4b83.png)

## 首轮绘画记录

- 总览含纯衣服参考、重开工程合成与穿衣参考。[总览](evidence/overview.jpg)
- 局部对照覆盖颈带、翻领、花瓣饰、齿带、腰槽、两道裙带、斜叠片和白裙褶。[衣身和裙腰](evidence/upper-details.jpg)　[裙摆](evidence/skirt-details.jpg)
- 贴腕端和领口对照包含前后分片的独显及穿衣开口形状。[袖口合成细节](evidence/cuff-details.jpg)　[前后唇独显与穿衣对照](evidence/worn-edge-comparison.jpg)
- 在重开工程中，按逻辑衣片关闭其他衣层，观察补全布面、折边及整片连续性。独显页 [1](evidence/parts-1.jpg)　[2](evidence/parts-2.jpg)　[3](evidence/parts-3.jpg)　[4](evidence/parts-4.jpg)　[5](evidence/parts-5.jpg)
- 在重开工程中，按实际绘画层逐层独显，核对分界和重叠范围。深度页 [1](evidence/depths-1.jpg)　[2](evidence/depths-2.jpg)　[3](evidence/depths-3.jpg)　[4](evidence/depths-4.jpg)　[5](evidence/depths-5.jpg)

## 第一轮返修

- 完成 R01–R46 的重画和接边修复。最终项目有 49 个逻辑衣片及 68 个原生绘画层，修改 62 层。Krita 重开检查确认图层 ID、名称、显隐和像素一致，透明输出 RGBA 2736 × 4096。[验收 PNG](clothing-raster-layering/step01/clothing-depth.png) · [合成总览](repair-01-evidence/overview.png)
- 结构修订包括短裙腰根搭量、粉斜叠片上下分界、腰带与吊条穿插、交叉带藏端、上下挂片搭量、颈带两唇、白瓣根、齿带与三根拉绳、两袖口和袖带的回段。深度与分区已在上表更新。裙后回片、腕后唇和颈后内壁仍可单独显示。隐藏区域的褶位沿相邻可见布纹延续。
- 返修期间发现并清除方环边缘的碎亮点、吊牌接头上端的重复白台、袖纹内人为的亮度界线，以及右下挂片补根上被带入的浅色碎块。验收页包含返修前后、相关层独显、隐藏上层和最终合成。[1](repair-01-evidence/check-1.png) [2](repair-01-evidence/check-2.png) [3](repair-01-evidence/check-3.png) [4](repair-01-evidence/check-4.png) [5](repair-01-evidence/check-5.png) [6](repair-01-evidence/check-6.png)
- 已用结构工具校验 11 处轮廓以及 68 个深度区域。控制归属与每层 UUID 见映射表。[groups.json](clothing-part-layering/groups.json) · [occlusion.json](clothing-part-layering/occlusion.json)

### 本轮变更的终止衣片轮廓

- [cropped_jacket/left_sleeve/cuff.svg](clothing-part-layering/parts/cropped_jacket/left_sleeve/cuff.svg)
- [cropped_jacket/left_sleeve/sleeve_body.svg](clothing-part-layering/parts/cropped_jacket/left_sleeve/sleeve_body.svg)
- [cropped_jacket/right_sleeve/cuff.svg](clothing-part-layering/parts/cropped_jacket/right_sleeve/cuff.svg)
- [cropped_jacket/right_sleeve/sleeve_body.svg](clothing-part-layering/parts/cropped_jacket/right_sleeve/sleeve_body.svg)
- [high_waisted_skirt/upper_skirt_tier.svg](clothing-part-layering/parts/high_waisted_skirt/upper_skirt_tier.svg)
- [left_skirt_tag/hanging_cord_loop.svg](clothing-part-layering/parts/left_skirt_tag/hanging_cord_loop.svg)
- [right_skirt_buckle_tabs/lower_buckle_tab.svg](clothing-part-layering/parts/right_skirt_buckle_tabs/lower_buckle_tab.svg)
- [right_skirt_buckle_tabs/upper_buckle_tab.svg](clothing-part-layering/parts/right_skirt_buckle_tabs/upper_buckle_tab.svg)
- [skirt_lacing/cross_lacing.svg](clothing-part-layering/parts/skirt_lacing/cross_lacing.svg)
- [skirt_right_overlay.svg](clothing-part-layering/parts/skirt_right_overlay.svg)
- [skirt_waist_straps.svg](clothing-part-layering/parts/skirt_waist_straps.svg)

### 本轮生成与复用

- 裙身与两层衬裙取本衣片配准图集。[生成图集](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_60c6c15547f84af5b779d45fdba3e703.png)
- 双袖口取本衣片配准图集。[生成图集](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_8a60a7d5c63341cf82be0dc53f281160.png)
- 后腰、白胸布与粉斜叠片取本衣片配准图集。[生成图集](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_82da353265f44f68b94d7e3e69fec676.png)
- 已重新配准图集中的裙片、后腰、胸布和斜叠片。双袖口保留各自原来的近唇纹理和独立后内壁，用重绘图集细化近唇的上接边。腰带两端和窄五金沿本件颜色取样修画。

## 第二轮返修

- 处理 R01–R41。Krita 重开核对 68 层的名称、UUID、显隐、边界和像素一致，默认合成是 2736 × 4096 的透明 PNG。[验收 PNG](clothing-raster-layering/step01/clothing-depth.png) · [合成与穿衣参考](repair-02-evidence/overview.png)
- 结构范围包括肩腋和髋环背面的袖料覆盖、双腕口后壁和共同口角、颈口、腰带回绕与挂片藏根、交叉系带和眼圈、抽带入齿与方环。各处后片与近片保留为原生绘画层。最终区域说明已写入上方表格。
- 白衬裙、长裙和短裙优先采用同衣片三色图重绘，沿各自卷口配准。双袖口后壁和腰带回弧采用同衣片重绘素材，细纹、飘边、金属边和遮盖区的接色在 Krita 中续画。参考完全遮住的褶位依据相邻布面续接。[裙褶生成图集](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_e5c254d2aaf34449845809814061fa96.png) · [袖口、腰带和挂片生成图集](clothing-raster-layering/agents/2026-12-05T10-52-10-442Z-lU87aL/cli-data/codex/generated_images/01a245d5-4223-77e0-a347-5fcffaf68b57/call_219768ef18414f63b17a023c11c06e46.png)
- 复查时修整了短裙腰根的槽形色印、白裙边碎色、前襟的绳形亮块、右挂片补接和图右外腕角的细尖。逐项对照包含独显、隐藏上层和整体。[1](repair-02-evidence/check-1.png) [2](repair-02-evidence/check-2.png) [3](repair-02-evidence/check-3.png) [4](repair-02-evidence/check-4.png) [5](repair-02-evidence/check-5.png) [6](repair-02-evidence/check-6.png)
- 最终同步 22 处真实绘画边界。原 49 个逻辑终止 ID 及 68 层的前后顺序通过结构工具复核。[groups.json](clothing-part-layering/groups.json) · [occlusion.json](clothing-part-layering/occlusion.json)

### 本轮同步的终止衣片轮廓

- [blouse/bodice.svg](clothing-part-layering/parts/blouse/bodice.svg)
- [chest_bow/center_knot.svg](clothing-part-layering/parts/chest_bow/center_knot.svg)
- [chest_bow/left_lower_flap.svg](clothing-part-layering/parts/chest_bow/left_lower_flap.svg)
- [chest_bow/right_lower_flap.svg](clothing-part-layering/parts/chest_bow/right_lower_flap.svg)
- [cropped_jacket/jacket_body.svg](clothing-part-layering/parts/cropped_jacket/jacket_body.svg)
- [cropped_jacket/left_sleeve/cuff.svg](clothing-part-layering/parts/cropped_jacket/left_sleeve/cuff.svg)
- [cropped_jacket/left_sleeve/sleeve_body.svg](clothing-part-layering/parts/cropped_jacket/left_sleeve/sleeve_body.svg)
- [cropped_jacket/right_sleeve/cuff.svg](clothing-part-layering/parts/cropped_jacket/right_sleeve/cuff.svg)
- [cropped_jacket/right_sleeve/sleeve_body.svg](clothing-part-layering/parts/cropped_jacket/right_sleeve/sleeve_body.svg)
- [high_waisted_skirt/upper_skirt_tier.svg](clothing-part-layering/parts/high_waisted_skirt/upper_skirt_tier.svg)
- [jacket_lapel_fittings/left_lapel_eyelet.svg](clothing-part-layering/parts/jacket_lapel_fittings/left_lapel_eyelet.svg)
- [jacket_right_chest_badge.svg](clothing-part-layering/parts/jacket_right_chest_badge.svg)
- [jacket_zipper_pull/pull_ring.svg](clothing-part-layering/parts/jacket_zipper_pull/pull_ring.svg)
- [left_skirt_tag/suspension_tabs.svg](clothing-part-layering/parts/left_skirt_tag/suspension_tabs.svg)
- [neck_band.svg](clothing-part-layering/parts/neck_band.svg)
- [right_skirt_buckle_tabs/lower_buckle_tab.svg](clothing-part-layering/parts/right_skirt_buckle_tabs/lower_buckle_tab.svg)
- [right_skirt_buckle_tabs/upper_buckle_tab.svg](clothing-part-layering/parts/right_skirt_buckle_tabs/upper_buckle_tab.svg)
- [skirt_lacing/cross_lacing.svg](clothing-part-layering/parts/skirt_lacing/cross_lacing.svg)
- [skirt_lacing/horizontal_lacing.svg](clothing-part-layering/parts/skirt_lacing/horizontal_lacing.svg)
- [skirt_lacing/waist_eyelets.svg](clothing-part-layering/parts/skirt_lacing/waist_eyelets.svg)
- [skirt_right_overlay.svg](clothing-part-layering/parts/skirt_right_overlay.svg)
- [skirt_waist_straps.svg](clothing-part-layering/parts/skirt_waist_straps.svg)
