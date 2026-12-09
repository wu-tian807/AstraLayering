结论：需要修复

# 第一步独立复核 02

在当前保存的 KRA 中确认 36 处需要修复。优先清理画面右睑褶里的整眼副本、脸底的笑口残像，以及耳根、肩肘、手腕和手指的接头，再修腰身、发束和五官的描线与色阶。

## 检查覆盖

- 依据绘画报告使用 `base-subject.png`。参考与工程同为 2736 × 4096，所有框坐标和局部都在同一画布。以下左右以画面为准，图层 ID 沿用工程里的角色左右。
- 重新打开已保存的 KRA，逐层独显 66 个绘画层，包括默认被遮住的下齿和颈圈后环。核对 `parts`、分组与深度表，实际 66 个绘画层与深度表逐项对应。`neck` 和 `pelvis` 在分组树中是有顶级 SVG 的叶组。当前工程没有一个逻辑部件分到多个深度绘画层。马尾主束和外束、头顶各发片、双眼及口部均看过各绘画层与实际叠放。
- 隐藏相关上层并叠查了耳与脸、下颌与颈、双肩、双肘、双腕、双手指根、腰身和两侧髋部。恢复默认合成后再次比对原图。两眼单独以原像素并排，在合成、独显和开合组中核对外形、睫缘、眼白、虹膜层次和高光。脸颊红底与粉色颊块仍可见。袜面、粉条、脚趾线与补全髋部均已查验。
- 三个透明度蒙版分别开、关查看过。它们控制两侧眼裂和一个嘴口，未发现画层启用继承 Alpha。默认微笑的下齿随嘴口遮挡。R01 的异常来自睑褶层自带的眼睛像素，R10 来自口底与上齿的混入笔触。复核采用原生显隐和投影导出，工程与分层输入均保持只读。
- 已依第一步分工查验。已修净的发影、颈圈影和衣缘贴边影保留干净底色。腋下、跨关节肘窝和虎口仍粘在单层的接触暗面已在下文指出。上游深度表将额面眉形置于刘海后；本轮按此关系核对眉在肤缝内的形状。参考画面只用于可见形体，遮挡区以独显、结构走势和实际搭接为依据。

[同画布参考图](part-layering/references/base-subject.png) · [完整合成框选](review-02-evidence/marked.png) · [编号、图层与原画布坐标](review-02-evidence/regions.json)

[画面左眼原尺寸](review-02-evidence/eye-screen-left-native.png) · [画面右眼原尺寸](review-02-evidence/eye-screen-right-native.png) · [画面左眼开合](review-02-evidence/aperture-screen-left-eye.png) · [画面右眼开合](review-02-evidence/aperture-screen-right-eye.png) · [嘴口开合](review-02-evidence/aperture-mouth.png)

各项的「框选局部」左为参考、右为完整合成，框号见总图。「独显／叠放」从同一画布截取实际 Krita 输出，标为 Solo 的面板仅显示指定绘画层。开合面板的 1 表示蒙版启用，0 表示停用。隐藏问题以对应独显或叠放面板为准。

## 五官、脸底与耳

### R01 · 画面右睑褶夹带了整只眼睛

图层 `face/eyes/eye_left/eyelid_crease`、`face/eyes/eye_left/sclera`、`face/eyes/eye_left/iris`、`face/eyes/eye_left/highlight`、`face/eyes/eye_left/lower_eyelashes`、`face/eyes/eye_left/upper_eyelid`  
画布框 `[1403, 691, 183, 138]`

睑褶独显时，红褶线下方仍有完整上睫、眼白、虹膜、单高光与外下红弧。盖在眼内开合组上方，导致关闭蒙版和移动眼内零件时仍有固定眼形。原图和分层说明里的睑褶是上睫外侧的一条红弧，两者之间有肤色间隙。

**修复方向**　仅提取红褶及随褶的柔和色带，清空整片下方重复眼睛。独显后关闭眼内三件，再核对睑褶上层只显示褶线，默认合成保持原位单白高光、眼尾和小红弧。

[框选局部](review-02-evidence/R01-comparison.png) · [原图、独显／叠放](review-02-evidence/R01-layer-check.png) · [独显框选局部](review-02-evidence/R01-boxed-solo-comparison.png)

### R02 · 画面左睑褶有刘海夹片

图层 `face/eyes/eye_right/eyelid_crease`、`hair/bangs/lock_right`  
画布框 `[1190, 690, 85, 37]`

去掉刘海后，红褶中段夹着一块蓝灰黑短梯形，两侧红弧被其截断。原图中断处上方确有深刘海尖覆盖，分层要求下面仍是一条连续红褶。移动刘海会露出夹在皮肤褶线里的发色。

**修复方向**　用两侧现有红褶的色相与弧势补齐中段，清除两条黑边和中间蓝灰色。默认由刘海真实遮住红褶中段。

[框选局部](review-02-evidence/R02-comparison.png) · [原图、独显／叠放](review-02-evidence/R02-layer-check.png)

### R03 · 画面左上睫缘有透白缺口

图层 `face/eyes/eye_right/upper_eyelid`、`hair/bangs/lock_right`  
画布框 `[1212, 710, 52, 29]`

刘海尖下方偏画面右有一枚横向白尖，睫缘独显也是同样的裂口。参考的刘海尖接进连续的暗红上睫，下面没有白线，裂口使睫缘成为两条。

**修复方向**　用裂口两侧同层暗红近色接回原有弧线和厚度，保留较靠内侧外伸细睫，也保留两枚虹膜高光现有位置和形状。

[框选局部](review-02-evidence/R03-comparison.png) · [原图、独显／叠放](review-02-evidence/R03-layer-check.png)

### R04 · 画面左眼白中留有虹膜轮廓和红脏边

图层 `face/eyes/eye_right/sclera`、`face/eyes/eye_right/iris`、`face/eyes/eye_right/upper_eyelid`  
画布框 `[1138, 716, 145, 122]`

眼白独显中间有虹膜大小的灰白圆斑，圆边把外侧灰紫转面从上往下切断，向鼻侧的上眼角还有粉红楔。参考灰紫主要在眼白上方，外下边的肤色尖缺口是实际开口边界。眼珠转开后圆斑和粉楔会留在眼白上。

**修复方向**　按眼球的弧度连续画过遮住的眼白中段，接顺灰紫与白面的过渡，去掉粉色污染。保留尖缺口和白面边缘，不拿后续随上睑形成的贴边影填补。

[框选局部](review-02-evidence/R04-comparison.png) · [原图、独显／叠放](review-02-evidence/R04-layer-check.png)

### R05 · 画面右眼白中留有虹膜弧和下睫色

图层 `face/eyes/eye_left/sclera`、`face/eyes/eye_left/iris`、`face/eyes/eye_left/lower_eyelashes`、`face/eyes/eye_left/upper_eyelid`  
画布框 `[1405, 715, 150, 118]`

眼白独显有垂直圆弧分界，遮住区的灰白补绘与右边可见灰紫折面突然换色。下外缘还有贴着白底的红色残像，内侧有粉楔。原图眼白在虹膜两侧有连续体积，小红弧是眼白外的独立下睫。

**修复方向**　补画连续眼球转面并清掉两角红色残迹。保留原开口边与灰紫转面，由独立下睫层承担外下小红弧。

[框选局部](review-02-evidence/R05-comparison.png) · [原图、独显／叠放](review-02-evidence/R05-layer-check.png)

### R06 · 画面左虹膜隐藏段有接色条和两枚暗印

图层 `face/eyes/eye_right/iris`、`face/eyes/eye_right/highlight`  
画布框 `[1169, 715, 95, 51]`

关掉高光后，虹膜顶部和可见段之间有一条暗弧接色带，两侧在独立高光原位各留下一个暗斑。原图这两处是白色反光，周围的暗红色面依虹膜向内转折。眼睛转动或高光层独立调整会暴露贴片边与原位暗印。

**修复方向**　沿同一虹膜色面补上两处暗印位置，把上沿暗红延续到补全段。保留黑轮廓、瞳孔反光和下方暖光，白光由现有高光层控制。

[框选局部](review-02-evidence/R06-comparison.png) · [原图、独显／叠放](review-02-evidence/R06-layer-check.png)

### R07 · 画面右虹膜顶部有横向折痕和高光暗印

图层 `face/eyes/eye_left/iris`、`face/eyes/eye_left/highlight`  
画布框 `[1426, 711, 94, 54]`

独显虹膜时，顶端暗红补全带下方有一截近水平硬痕，原白高光靠内的位置还有暗圆印。参考对应区域的暗红转面随虹膜曲率连续，只有独立白高光落在其上。补全段一旦露出就会呈现接片。

**修复方向**　顺瞳孔周围既有暗红结构重接补全段，清掉高光原位的暗圆并保留右上色瓣和下暖光。回到眼内组核对单高光与眼白的原位衔接。

[框选局部](review-02-evidence/R07-comparison.png) · [原图、独显／叠放](review-02-evidence/R07-layer-check.png)

### R08 · 脸底保留了完整笑口鬼影

图层 `face/face_base`、`face/mouth/mouth_interior`、`face/mouth/tongue`、`face/mouth/lower_teeth`、`face/mouth/upper_teeth`、`face/mouth/lower_lip`、`face/mouth/upper_lip`  
画布框 `[1302, 880, 90, 50]`

关闭所有口部层后，脸底仍有 U 形嘴沿、舌粉及口腔红褐色。参考和分层里这些都在独立口部层上。嘴形移动或闭口时原位仍会透出口洞。

**修复方向**　沿两侧同一脸底的肤色向内补成连续皮肤，清掉嘴沿、红色底和高光晕边。保持两颊自身的红晕和画面左的粉色颊面色块，将笑口完整交给现有口部层。

[框选局部](review-02-evidence/R08-comparison.png) · [原图、独显／叠放](review-02-evidence/R08-layer-check.png) · [独显框选局部](review-02-evidence/R08-boxed-solo-comparison.png)

### R09 · 画面左下颌脸底带出灰发楔片

图层 `face/face_base`、`hair/back_hair`  
画布框 `[1114, 838, 153, 125]`

独显脸底时，画面左颊至左下颌线外翻出一枚半透明灰褐色楔，带两道与颌线平行的刷痕。参考里这一侧的灰紫形体来自颌线外的后发，脸边是向下巴收的一条连续暖深线。移开后发仍会露出灰边。

**修复方向**　沿参考脸缘收净脸底轮廓外的灰楔，补齐脸内侧受污染的肤色，把线接到现有下巴尖。发灰与发缕线归后发。

[框选局部](review-02-evidence/R09-comparison.png) · [原图、独显／叠放](review-02-evidence/R09-layer-check.png) · [独显框选局部](review-02-evidence/R09-boxed-solo-comparison.png)

### R10 · 张口补全叠出舌与厚唇线，上齿带粘着红黑边

图层 `face/mouth/mouth_interior`、`face/mouth/tongue`、`face/mouth/lower_teeth`、`face/mouth/upper_teeth`、`face/mouth/lower_lip`、`face/mouth/upper_lip`  
画布框 `[1304, 875, 84, 82]`

关嘴口蒙版后，口底的上半仍有旧嘴角黑边和粉红舌弧，下半接上椭圆暗团，二者交界形成带；上齿独显的浅带下还粘着整条黑红边。原图上齿、舌和唇缘各自压在深红口底上，参考微笑的两嘴角也比现在的黑方角收得更细。改变开口会露出重复结构。

**修复方向**　用连续的深红口腔体积画通上、下补全段，将舌弧与唇线从口底层清除。上齿仅留浅牙面与属于牙齿的色转。顺嘴角收细上下唇的接笔，保留现有真实开口蒙版和下齿在默认姿态隐在下缘的关系。

[框选局部](review-02-evidence/R10-comparison.png) · [原图、独显／叠放](review-02-evidence/R10-layer-check.png)

### R11 · 画面左耳有发色碎片，耳根与脸底脱开

图层 `face/ears/ear_right`、`face/face_base`、`hair/front_side_hair/front_side_hair_right`  
画布框 `[1072, 753, 118, 170]`

隐藏前发，耳根内侧和脸边之间有一条贯通的透明缝。耳尖独显有黑三角、黑折线和向外拖开的粉色糊尾。参考耳下露出的是接入颊侧的短肤色耳廓，深发在耳外。前发一移开，耳朵会像浮在脸旁。

**修复方向**　按耳根的内转将肤色延进脸底下方，叠放时消除空隙。清掉外来深发和粉拖痕，画回原图耳廓短边并接顺内部皱褶。

[框选局部](review-02-evidence/R11-comparison.png) · [原图、独显／叠放](review-02-evidence/R11-layer-check.png)

### R12 · 画面右耳下沿由清楚的耳廓线变成红色块

图层 `face/ears/ear_left`、`face/face_base`、`hair/front_side_hair/front_side_hair_left`、`hair/back_hair`  
画布框 `[1515, 820, 105, 81]`

银发尖下方的耳弧原本有连续的暖深外缘，向脸颊一侧变窄并收进颌缘。当前耳下呈较厚的橙红面，外缘描线在最靠脸端消失，远端收成小突角。耳脸叠放已相接，问题出在露出的外耳形和固有描线。

**修复方向**　保持已搭进脸底的耳根，重画耳下轻弧与窄收笔，把耳廓描线连到被银白贴脸发挡住的段落。清理边界短突起，保持内耳起伏。

[框选局部](review-02-evidence/R12-comparison.png) · [原图、独显／叠放](review-02-evidence/R12-layer-check.png)

## 后发、刘海与马尾

### R13 · 画面左耳后发缕被断面与突舌截断

图层 `hair/back_hair`、`face/ears/ear_right`、`face/face_base`、`hair/side_hair/side_hair_right`、`hair/front_side_hair/front_side_hair_right`  
画布框 `[1107, 824, 153, 151]`

耳后两条横向分缕刻线终止在一块颜色不同的贴片里，贴片下沿在颌后伸成平钝短舌。参考可追到深侧发后下行的短发折和向内收尖，没有水平贴片边。头侧发或耳移开时，后发自身的发流接不上。

**修复方向**　从完整后脑发流沿耳后分缕接画，将局部色片边顺下去并重收短梢。保留原图耳下的两道短分缕结构及前侧发前后关系。

[框选局部](review-02-evidence/R13-comparison.png) · [原图、独显／叠放](review-02-evidence/R13-layer-check.png)

### R14 · 画面右耳后发面混入肤色，并把短勾改成阶状片

图层 `hair/back_hair`、`face/ears/ear_left`、`face/face_base`、`hair/side_hair/side_hair_left`、`hair/front_side_hair/front_side_hair_left`  
画布框 `[1420, 842, 219, 155]`

后发独显跟着颌缘有粉褐色长楔，耳侧的短暗线止于斜拼边。合成里颌后发下沿露平钝台阶及一枚宽三角。参考银发束后可辨出更短的灰紫分缕和内收钩，肤色停在耳与脸内。

**修复方向**　重画贴颌段为连续的灰紫后发，移除粉楔，在耳后沿参考恢复各短束的暗棱、分线和收尖。保留银白侧发在前的层级。

[框选局部](review-02-evidence/R14-comparison.png) · [原图、独显／叠放](review-02-evidence/R14-layer-check.png)

### R15 · 头顶分缝短线中断，呆毛根独显夹有银针

图层 `hair/ahoge`、`hair/bangs/lock_center/arc_lock`、`hair/bangs/lock_center/main_lock`、`hair/back_hair`、`hair/side_hair/side_hair_left`  
画布框 `[1288, 276, 163, 155]`

参考在窄弧内侧的紫色根窝有清楚短横分缝，再接到锐利的深色弧。当前根窝被一片灰紫补面盖平，短线中断，呆毛独显根端还伸出银灰针尖。根肩挪开就会露出串色。

**修复方向**　沿参考用细线恢复短横与弧内边的收尖，定位底发与前窄弧的搭接，清掉深色呆毛根端的银色针。保留呆毛的大环与悬空尖形。

[框选局部](review-02-evidence/R15-comparison.png) · [原图、独显／叠放](review-02-evidence/R15-layer-check.png)

### R16 · 画面右银白长侧发上根有直切补片与断描边

图层 `hair/side_hair/side_hair_left`、`hair/front_side_hair/front_side_hair_left`、`hair/bangs/lock_left`、`hair/back_hair`  
画布框 `[1342, 271, 285, 136]`

长侧发独显可见靠头顶一块直切浅片，内部暗蓝发纹和银面在直切边突然起笔。合成同区出现平行双线及突然中止的短线。原图头顶至右外侧的相应发纹连续转弧，线宽沿发向渐变。

**修复方向**　将长侧发的根部补成与本件同发向的连续亮、暗面，消掉直切色阶。把重合的外缘描线按实际前后分配，让参考的长弧一笔接到外缘。

[框选局部](review-02-evidence/R16-comparison.png) · [原图、独显／叠放](review-02-evidence/R16-layer-check.png)

### R17 · 画面右发夹之间的银发分线压宽成蓝灰带

图层 `hair/bangs/lock_left`、`hair/front_side_hair/front_side_hair_left`、`head_accessories/hair_clip/hair_clip_upper`、`head_accessories/hair_clip/hair_clip_lower`  
画布框 `[1539, 528, 45, 99]`

十字夹下到爱心上方，参考是一条细而有尖的纵向分缕线，夹子投影另在其旁。当前原缝位置出现宽而平行的两条边，夹间露出蓝灰矩形带，爱心下方的分线也突然接粗。移开饰物后同区仍有重叠层的线。

**修复方向**　用左额斜扫刘海和银白贴脸束各自发向做同位接边，给参考细发线唯一归属，恢复粗细和收尖。保留饰物原形；夹影按后续阶段处理。

[框选局部](review-02-evidence/R17-comparison.png) · [原图、独显／叠放](review-02-evidence/R17-layer-check.png)

### R18 · 眉间深刘海层有穿孔、平削和一枚小刺

图层 `hair/bangs/lock_right`、`hair/bangs/lock_center/main_lock`  
画布框 `[1290, 674, 89, 76]`

把中央银束隐藏后，右额深刘海底端出现狭长三角缺口，缺口旁的主边被削平并拖出小刺。参考银尖盖在连续的深色主发面上，附近的深尖向下收笔。发片摆离后，深刘海会露出补绘缺口。

**修复方向**　按深发面顺流向补实银尖下的三角缺口，清掉小刺，连回边线与原近端尖型。保留银尖覆盖的真实位置。

[框选局部](review-02-evidence/R18-comparison.png) · [原图、独显／叠放](review-02-evidence/R18-layer-check.png)

### R19 · 中央银主束横向拼色，发钩和回锋未接回

图层 `hair/bangs/lock_center/main_lock`、`hair/bangs/lock_center/arc_lock`、`hair/bangs/lock_right`  
画布框 `[1302, 586, 154, 151]`

粉挑色上方的主束有一条横向色阶，左侧还留一个短划。长尖下方参考为带深色回锋的银白小钩，当前钩下沿散成浅粉灰线，并在银束独显可见随额面来的肉红色边。主束摆动时会带出旧肤色。

**修复方向**　沿银主束走势重接横带两边的银白与挑色，画回 U 形回钩、深线及尖端。清掉参照肤色与发影，只给实际银发面留自身转色。

[框选局部](review-02-evidence/R19-comparison.png) · [原图、独显／叠放](review-02-evidence/R19-layer-check.png)

### R20 · 画面左马尾根部两束之间发线褪掉并形成拼接条

图层 `hair/ponytail/ponytail_right/outer_lock`、`hair/ponytail/ponytail_right/main_lock`、`head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_right/ruffle`  
画布框 `[835, 719, 168, 294]`

褶边下，参考在两束交会处有连贯深线，主束从根面自然翻到亮面。当前深线被一条薄灰缝替代，旁边亮面的转折突然接上纵向亮擦痕，主束独显也有旧亮面楔与新根的接色。两束叠放仍可见。

**修复方向**　循参考发向重接根部暗线及银面翻转，接色时跨过补全边取发束自身近色。保留已有褶边真实遮挡和下面的马尾空隙。

[框选局部](review-02-evidence/R20-comparison.png) · [原图、独显／叠放](review-02-evidence/R20-layer-check.png)

### R21 · 画面左马尾长圈线在交叠处掉线

图层 `hair/ponytail/ponytail_right/outer_lock`、`hair/ponytail/ponytail_right/main_lock`  
画布框 `[740, 1200, 244, 480]`

原图外束回弯和主束细长梢相交处，暗棱沿长弧接到下梢。当前主束横过外束前的轮廓有一段淡到断线，下圈外侧也用近乎同宽的浅边收尾。结构线减弱会让原图两层发面在这里读成一片平带。

**修复方向**　从外束薄回尖往主束下圈追踪原线，补回交叠交界及内外棱的粗细变化，保留两束之间实际的留白、臂后收尖和当前没有越出的回束量。

[框选局部](review-02-evidence/R21-comparison.png) · [原图、独显／叠放](review-02-evidence/R21-layer-check.png)

### R22 · 画面右马尾外轮廓掉线，前长梢出现深浅接笔断点

图层 `hair/ponytail/ponytail_left/outer_lock`、`hair/ponytail/ponytail_left/main_lock`  
画布框 `[1748, 1080, 196, 601]`

参考外束的大弧有连续深线，与前细梢相交时清楚断在下面。当前外束有长段只剩浅蓝边，前细梢的线在交点附近分成深段、短黑点、浅段。独显前束已能看到断点。

**修复方向**　照原图恢复外束大弧宽窄变化；用同一走向接回前细梢交点上下的暗边和内部分缕，清掉孤立黑点。保留轮廓收尖与原有空隙。

[框选局部](review-02-evidence/R22-comparison.png) · [原图、独显／叠放](review-02-evidence/R22-layer-check.png)

## 颈肩、衣身与腰胯

### R23 · 颈根与锁骨之间横向肤色色台

图层 `neck`、`body/torso`  
画布框 `[1188, 1041, 320, 99]`

隐藏颈圈后，颈根下沿仍是一道平横浅桃带，两端短三角过肩带前后时发软，叠放后与锁骨上方底色突然换阶。参考锁骨上的颈根面向两肩连续舒展。颈圈下面的参考暗影随饰件产生，现有横边是在更下方的层接缝。

**修复方向**　调颈根延续和躯干肤色为同一转面，重接肩颈外弧和锁骨红线原有高度，移除横带两端斜尖。保留锁骨自身笔触和颈柱转面，颈圈投影留后续。

[框选局部](review-02-evidence/R23-comparison.png) · [原图、独显／叠放](review-02-evidence/R23-layer-check.png)

### R24 · 领口下弧多出平行第三道线

图层 `body/torso`、`body/breast`  
画布框 `[1192, 1223, 312, 111]`

领口下弧参考只有内侧深线与外侧紫灰细线。当前两条主线仍在，但外线内侧又贴一条平行灰线，内缘最低点也略下垂。额外线在底躯干独显可见，放回胸片仍在。

**修复方向**　按原位重画清楚两道拓扑线和中间的浅包边，去掉夹在低弧的第三线，把领口内缘的曲率接回两侧肩带。

[框选局部](review-02-evidence/R24-comparison.png) · [原图、独显／叠放](review-02-evidence/R24-layer-check.png)

### R25 · 画面左肩峰错台，腋下暗尖仍画进躯干

图层 `arms/arm_right/upper_arm`、`body/torso`、`body/breast`  
画布框 `[1020, 1089, 163, 257]`

肩带外侧上臂先抬起一个小台再回落，腋下躯干独显带一枚深红 V 和硬折的浅肤边。叠放仍能看见袖窿旁的暗尖。参考外肩从衣带接出同一弧，V 位于臂与躯干的交界。

**修复方向**　顺参考肩峰调整臂根搭接量，接顺轮廓和肩色，擦掉硬边；腋下两件画成延续底色，留下实际袖窿布边与皮肤自身转面，接触暗尖移交后续阴影。

[框选局部](review-02-evidence/R25-comparison.png) · [原图、独显／叠放](review-02-evidence/R25-layer-check.png)

### R26 · 画面右肩有折线色片，袖窿旁保留接触暗尖

图层 `arms/arm_left/upper_arm`、`body/torso`、`body/breast`  
画布框 `[1513, 1088, 184, 265]`

贴肩带处肩轮廓有突起，肩面中段有浅肤的折线拼片，和躯干独显裸肤的硬锯齿缺边同位。下方 V 暗棱归在躯干上，移开上臂仍存在。参考肩顶和亮斑接在完整肤面，暗棱只在真实腋下形成。

**修复方向**　把上臂与躯干在重叠区画成连续同色，收回裸肤尖片与外缘突点。保留肩峰亮点与衣缘，腋下做干净衔接后由阴影阶段补交界。

[框选局部](review-02-evidence/R26-comparison.png) · [原图、独显／叠放](review-02-evidence/R26-layer-check.png)

### R27 · 底躯干胸侧留有前胸的轮廓与暗斑

图层 `body/torso`、`body/breast`  
画布框 `[1061, 1280, 570, 249]`

关闭前胸片后，底躯干两侧保留前胸下弧位置的紫灰斑团和横斜折边，纵缝在此变虚或偏折；合上前胸后下缘局部读成叠两道暗层。参考胸部两片立体转面应由独立前胸承接，底衣料在其下连续。

**修复方向**　重画躯干两侧为同一胸廓外转和连续衣料纵缝，清掉与独立胸片同步的旧暗斑及轮廓。保留前胸本身的下弧立体色块和上方衣领线。

[框选局部](review-02-evidence/R27-comparison.png) · [原图、独显／叠放](review-02-evidence/R27-layer-check.png)

### R28 · 腰部横向色阶截断纵缝，骨盆上端还有重线

图层 `body/torso`、`pelvis`  
画布框 `[1107, 1596, 493, 200]`

原图腰身从胸下到腿口色调连续，两条纵缝整笔通过。当前约 y=1629 有齐平紫灰换色，画面右纵缝先断再偏位，左线也变笔压。此处断点在躯干独显已经存在；骨盆上部纵缝还有重线，叠至躯干下缘又换一阶。

**修复方向**　先在躯干层连续画过横向接色线，再将骨盆补全的两个缝线端点和切线对准躯干。沿同一布料明暗画透重叠区，移除重线，保留两侧衣料由亮转暗的体积。

[框选局部](review-02-evidence/R28-comparison.png) · [原图、独显／叠放](review-02-evidence/R28-layer-check.png)

### R29 · 画面右裆底衣缘附有大腿肤色条

图层 `pelvis`、`legs/leg_left`  
画布框 `[1338, 2226, 89, 96]`

骨盆独显在画面右内腿口末端的黑包边外仍夹一条肉粉色，沿斜腿口拖到布端。参考对应粉色属于右画面的大腿，布料下缘只包括浅紫布与包边。腿和骨盆错开时衣片会带出一截皮肤。

**修复方向**　沿现有腿口包边外缘清掉粉色条，接好布料浅弧与其原有暗棱。腿层保留目前完整髋部底色，按原深度叠回。

[框选局部](review-02-evidence/R29-comparison.png) · [原图、独显／叠放](review-02-evidence/R29-layer-check.png)

## 肘、腕、掌和手指

### R30 · 画面左肘内缘错台，外缘带后发残点，肘窝暗色被接缝切开

图层 `arms/arm_right/upper_arm`、`arms/arm_right/forearm`、`hair/ponytail/ponytail_right/main_lock`  
画布框 `[900, 1550, 166, 168]`

相邻臂层叠放时，内缘到前臂突然内缩，接头横过一片椭圆红暗。上臂独显的外缘末端还带蓝黑小碎片。参考该处是连续的肤色肘弧，发在后；肘窝暗面跨接点形成。

**修复方向**　接顺肘两侧外轮廓，清理上臂的蓝黑碎片。去掉跨接头暗斑与淡横阶，使两层底色相接；只保留离开邻件仍成立的臂柱侧转色。

[框选局部](review-02-evidence/R30-comparison.png) · [原图、独显／叠放](review-02-evidence/R30-layer-check.png)

### R31 · 画面右肘外轮廓掉台，内色被斜接缝劈开

图层 `arms/arm_left/upper_arm`、`arms/arm_left/forearm`  
画布框 `[1630, 1560, 151, 161]`

外侧轮廓在上臂末端突然一缩再转出。内侧肤面有一条斜接线穿过红暗团，关掉上臂可见暗团主要留在前臂顶端。参考肘外弧连续，红肘窝在真实接点共同形成。

**修复方向**　按参考轮廓调整前臂上端的覆盖量和外边切线，消除台阶。两层分别接为连续肤色，把跨接缝肘窝暗面交给后续；保留各臂本身的弧面。

[框选局部](review-02-evidence/R31-comparison.png) · [原图、独显／叠放](review-02-evidence/R31-layer-check.png)

### R32 · 画面右腕内边有双线和错台

图层 `arms/arm_left/forearm`、`arms/arm_left/hand/palm`  
画布框 `[1846, 2057, 113, 99]`

腕内侧前臂端的深边先在外侧悬出一短截，掌边缩进去接成另一条线；前臂外边还有一个细尾。参考腕弧是一条连续线，明暗顺同一腕面变窄。

**修复方向**　将前臂末端和掌根在腕内弧上对齐，清短凸头与外缘细尾。共同核对两侧肤色，保证腕弯仍窄、掌背曲线顺接。

[框选局部](review-02-evidence/R32-comparison.png) · [原图、独显／叠放](review-02-evidence/R32-layer-check.png)

### R33 · 画面左手叠指间出现空缺，卷指末端分叉变宽

图层 `arms/arm_right/hand/palm`、`arms/arm_right/hand/thumb`、`arms/arm_right/hand/little_finger`、`arms/arm_right/hand/ring_finger`、`arms/arm_right/hand/index_finger`、`arms/arm_right/hand/middle_finger`  
画布框 `[625, 2203, 151, 197]`

掌到卷指的内弧底下露出楔形灰缝，靠拇指内侧另有一根生硬短竖边；中间两指尖的原位遮挡被拉开，末端成外翻方角。参考虎口曲线下能读出贴合的卷指和小指外侧留口。

**修复方向**　调整指根在掌与拇指后的覆盖量，消掉内部漏底，接回参考卷指轮廓、各甲尖和转折。保留外侧小指真实分口及拇指粉甲。

[框选局部](review-02-evidence/R33-comparison.png) · [原图、独显／叠放](review-02-evidence/R33-layer-check.png)

### R34 · 画面右手卷指错位，粉甲变成宽色带

图层 `arms/arm_left/hand/palm`、`arms/arm_left/hand/thumb`、`arms/arm_left/hand/little_finger`、`arms/arm_left/hand/ring_finger`、`arms/arm_left/hand/index_finger`、`arms/arm_left/hand/middle_finger`  
画布框 `[1873, 2213, 153, 187]`

拇指右下有浅底缺口，后方卷指露成细三角，环指尖的粉甲变成一条圆钝宽带。参考该处由相邻卷指连续过渡，环指粉甲有清楚转折和斜收尖，小指外端的独立指尖另成一形。

**修复方向**　按参考重接食、中、环指之间的真实叠放，填足内部接头的覆盖量。单独重画无名指小甲的斜边与尖端，保留拇指完整粉甲及小指外侧凹口。

[框选局部](review-02-evidence/R34-comparison.png) · [原图、独显／叠放](review-02-evidence/R34-layer-check.png)

### R35 · 画面左手独显有指外粉拖影与指间暗阶

图层 `arms/arm_right/hand/middle_finger`、`arms/arm_right/hand/index_finger`、`arms/arm_right/hand/ring_finger`、`arms/arm_right/hand/little_finger`、`arms/arm_right/hand/thumb`、`arms/arm_right/hand/palm`  
画布框 `[642, 2220, 131, 183]`

无名指独显在弯指外侧有半透明粉泥拖影，食指和中指在卷入段被对侧接触线切成两块暗红面，掌层虎口还有一截孤立斜棱。参考这些交界依赖掌与诸指叠放。独显手指应有完整自身转面和可辨指甲。

**修复方向**　把环指外拖影擦至本件轮廓，顺各指轴接净接触暗阶和掌缘斜棱。保留指甲、指身侧转色和原本的手指曲度。

[框选局部](review-02-evidence/R35-comparison.png) · [原图、独显／叠放](review-02-evidence/R35-layer-check.png)

### R36 · 画面右手中指、食指独显有重影及横切线

图层 `arms/arm_left/hand/middle_finger`、`arms/arm_left/hand/index_finger`、`arms/arm_left/hand/palm`、`arms/arm_left/hand/thumb`  
画布框 `[1879, 2227, 108, 176]`

中指独显从根旁到指尖外各伸出一段漂浮粉红影，指身横过两条折线；食指也有粉色外拖和一条切过指身的直线。掌的虎口斜翼独显保留贴边红带。参考这些暗缘由手指与虎口叠放造成，外侧没有额外粉形。

**修复方向**　清除中、食指外拖影，顺手指弧形补通横线两侧的自身肤色，将掌虎口补为干净接触底面。保留外轮廓、甲面与有效指根搭接。

[框选局部](review-02-evidence/R36-comparison.png) · [原图、独显／叠放](review-02-evidence/R36-layer-check.png) · [独显框选局部](review-02-evidence/R36-boxed-solo-comparison.png)
