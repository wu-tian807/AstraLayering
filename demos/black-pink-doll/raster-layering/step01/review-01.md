结论：需要修复

## 检查范围

根据 `raster-layering/step01/report.md` 确认参考为 `part-layering/references/base-subject.png`。从当前 `raster-layering/step01/character-depth.kra` 重新导出 2736 × 4096 合成，在 Krita 内逐件独显 66 个绘画层，并通过 `parts/`、`groups.json` 和 `occlusion.json` 核对部件所属及绘画层顺序。当前每个逻辑部件对应一个绘画层，无多深度分片。另将同侧马尾主束与外束、耳与脸底、颈与肩、上臂与前臂、腕与掌指、腰胯与双腿按实际层序叠放，移去前方遮挡后复查；还检查了颈圈前后环叠放。最后恢复全合成，输出与初始合成逐像素一致。工程与分层文件保持只读。该目录本轮检查时无已发布的正式 review 或 repair 报告。

四张透明度蒙版已启闭对照。其中双眼组和口内组的共用蒙版按各自的眼裂、嘴口裁切，额外的下齿蒙版见 R04。原生节点未见另外的剪贴或继承 Alpha 设置。画面左眼外下的半月粉红色块及双颊红底均可在 `face/face_base` 独显中看到。已清净的额前发影、髋部衣缘影与肘窝暗面无需恢复到本阶段。

共确认 **30** 处。下文的左、右均指画面方向。对照图左为原图，右为当前；括号标明右侧采用的显示状态。建议按原尺寸复查两眼、手指叠放和关节两侧的接线，放大确认补全边缘及独显残色。[完整合成框选](review-01-evidence/full-marked.png) · [原画布坐标与图层索引](review-01-evidence/regions.json)

## 五官与开口

### R01 · 左眼眼白转折、睫勾和高光

图层 `face/eyes/eye_right/{sclera,upper_eyelid,iris,highlight,eyelid_crease}`。外侧眼白从睫下到眼白下沿，原图灰紫区呈清楚的斜面，白区接到外下方尖缺口；当前灰紫泛成渐变，缺口与下沿的边缘发阶。外眼角红勾的亮面变窄，主高光轮廓带方角，虹膜底光与瞳孔内反光之间的明暗层级也较平。外眼角和眼神因此偏离原图。对齐原眼裂和尖缺口，逐段修正睫缘贴住眼白的位置、红勾的收尖与眼白自身灰白转折；按原尺寸取样复核虹膜底光、瞳孔反光及两枚高光的边形和位置。[同尺寸对照](review-01-evidence/R01-comparison.png) · [放大及各层独显](review-01-evidence/R01-eye-detail.png)

### R02 · 右眼眼白、眼尾红棱和高光

图层 `face/eyes/eye_left/{sclera,upper_eyelid,iris,highlight,lower_eyelashes,eyelid_crease}`。原图外侧眼白有明确的灰紫斜缘，红眼尾勾下探时尖细，外侧黑睫尖伸到银发上；当前眼白由灰到白泛开，红勾较暗且提前收尖，下缘和小红弧接得偏硬，单枚高光有多边角，虹膜底部暖色亮区边形变圆。原图眼尾的锐度及虹膜内部层次被削弱。按参考落点修眼白下弧和小红弧接触位置，补回眼尾勾自身的红棱及递细收笔，保留外睫尖跨发缘的深度，并逐个对齐虹膜明暗及单高光外形。[同尺寸对照](review-01-evidence/R02-comparison.png) · [放大及各层独显](review-01-evidence/R02-eye-detail.png)

### R03 · 笑口角与舌面轮廓被切成折段

图层 `face/mouth/{upper_lip,lower_lip,upper_teeth,tongue,mouth_interior}`。原图两嘴角向内收，下唇弧由两端连续绕到底，舌顶与口腔交界是宽缓曲线。当前两端黑边向外多出短台阶，下缘中段接近平直，舌顶中部有折角，笑口发硬。重接两条唇线至同一嘴角收笔，以连续下唇弧复核主嘴口范围，顺原图弧度重接舌面上缘和齿带；保留舌面自身明暗和口内深度。[同尺寸对照](review-01-evidence/R03-comparison.png)

### R04 · 下齿子蒙版替代了参考态的实际遮挡

图层 `face/mouth/lower_teeth`、`face/mouth/lower_teeth | 参考态下唇遮挡`、`face/mouth | 参考开口`、`face/mouth/lower_lip`、`face/mouth/tongue`。原图微笑时舌面连到真实下唇上沿，下齿全隐。只关闭下齿蒙版、保持主嘴口蒙版时，下齿亮带仍落在实际开口内，覆盖舌面。当前默认态依赖子蒙版把位于开口内的牙面抹掉，口内层移动时两套裁切会互相牵制。保留完整下齿，按参考态下颌把它放到下唇实体后、真实开口下缘之外，由主嘴口和唇面深度决定显露；移除这张额外的参考态遮挡蒙版，并复看默认笑口和张大后的牙面。[框选，子蒙版关闭](review-01-evidence/R04-marked.png) · [同尺寸对照](review-01-evidence/R04-comparison.png) · [口内与眼内蒙版三种状态](review-01-evidence/R04-mask-states.png)

### R05 · 脸底下颌线变浅

图层 `face/face_base`。由两侧脸颊下半段到下巴尖，原图深色轮廓连成一笔，正好把脸和颈、后发分开。当前大段只剩很细的红边，下巴尖附近内侧还有浅边，合成后边界变虚。沿现有外形取样复画一条连续轮廓，接回两颊线宽和下巴尖收笔，保持脸底红晕和去发影后的肤面。[同尺寸对照](review-01-evidence/R05-comparison.png)

### R06 · 左耳耳根与脸底脱开

图层 `face/ears/ear_right`、`face/face_base`。左贴脸发末梢下，原图耳下缘是一道短弧，向内被脸颊截住。当前下缘成尖三角截口；移走前发、只留脸部层，可见耳根到脸颊有细长透明缝，转开贴脸发会暴露断接。把耳的内根补到脸底后方并给足搭接，按参考短弧重画耳下外缘和接入耳身的耳廓线。以耳脸双显和耳独显复验。[同尺寸对照](review-01-evidence/R06-comparison.png) · [无前发的耳脸接头](review-01-evidence/R06-ear-joins.png)

## 头发

### R07 · 左耳后短发缕的结构丢失

图层 `hair/back_hair`、`hair/front_side_hair/front_side_hair_right`、`hair/side_hair/side_hair_right`。原图左耳下后发从耳缘向颌后有两段可辨的短分缕，底边向内层层收尖。当前耳下透出宽紫面，短分缕被斜向长带取代，下缘呈一枚长钩和大片接到颈后的弧边。后发露出形状及与贴脸梢相接的顺序随之改变。重画 `back_hair` 这段可见短缕与向内收尖的下缘，让轮廓在转进隐藏区时接回同一后脑发面；叠回耳和前发核对露量。[同尺寸对照](review-01-evidence/R07-comparison.png) · [后发独显](review-01-evidence/R06-ear-joins.png)

### R08 · 右耳下后发换成大片纵向发带

图层 `hair/back_hair`、`hair/front_side_hair/front_side_hair_left`、`hair/side_hair/side_hair_left`。原图右耳下端可见的短后发边向内折转，再被银白侧梢和下颌截住。当前纵向的紫色弧带延至颌后并露出长尖，原图耳下短折线和两段小梢难以辨认。拆回参考中耳下短发的可见轮廓和内部分缕，再补足被颌、前发盖住的接续，保持同一后脑体积。[同尺寸对照](review-01-evidence/R08-comparison.png) · [后发独显](review-01-evidence/R06-ear-joins.png)

### R09 · 头顶分缝的结构线和收尖走样

图层 `hair/ahoge`、`hair/bangs/lock_center/{arc_lock,main_lock}`、`hair/bangs/lock_left`、`hair/side_hair/side_hair_left`。在呆毛入顶至银白发根处，原图窄弧内侧有一条短横接线，右侧发片交叠由一条较深的弧线界定。当前短线断掉，内槽浅，窄弧内尖变成向下的小针，右上顶缘还露出并排的多条边。逐层修正弧根、内尖和发片重叠量，把可见结构线接回真实发片边界，收净外顶缘重线；保留呆毛卷尖及其真实空隙。[同尺寸对照](review-01-evidence/R09-comparison.png) · [发根各层独显](review-01-evidence/R09-hair-detail.png)

### R10 · 两眉之间的刘海钩与尖端被简化

图层 `hair/bangs/lock_center/main_lock`、`hair/bangs/lock_right`。原图银白主束下缘有深细描边，主尖和右细尖之间还看得出浅色回钩的边；当前那段结构消失，白梢只剩两条细直边，深发与主尖交点多一枚小方台阶。头发的收笔和重叠方向因而不清楚。循原图把白束边线和浅色回钩接回发面，顺深发同片的曲线修掉台阶；把发丝轮廓和投到额上的粉红影分开处理。[同尺寸对照](review-01-evidence/R10-comparison.png) · [尖端及各层独显](review-01-evidence/R10-tip-detail.png)

### R11 · 左马尾主束根部残留横向接色带

图层 `hair/ponytail/ponytail_right/main_lock`，上方相关层 `head_accessories/ruffled_hair_ornament/ruffled_hair_ornament_right/ruffle`。褶饰下沿附近，原图可见发丝沿垂向走；主束独显后，补全根部有横切发流的灰紫色宽带，带上还有块状竖痕。饰件移开会露出像原遮挡边一样的条带。从上下两段沿同一发丝重铺根部明暗，去横带及方色块，同时接续现存纵向深线、银白长高光起笔和根端弧形。[框选，主束独显](review-01-evidence/R11-marked.png) · [同坐标对照](review-01-evidence/R11-comparison.png)

### R12 · 左马尾长圈描边和贴臂内部分缕缺失

图层 `hair/ponytail/ponytail_right/{main_lock,outer_lock}`。原图外层回弯和前层长梢在交点附近有轻重变化的细线，主束贴肘尖根另有可辨内分缕。当前两个轮廓大段发灰，内分缕在到达贴臂边以前变没，回弯尖收笔也变弱。按原图实际边缘分别在外束、主束恢复线宽变化和内分缕，让外束的回弯进主束后方，保持参考中的中段真空隙及两束自身高光。[同尺寸对照](review-01-evidence/R12-comparison.png)

### R13 · 右马尾回梢过伸，长圈与内部分缕线发虚

图层 `hair/ponytail/ponytail_left/{main_lock,outer_lock}`。原图回弯细梢贴着前长梢收尖，贴臂主束下段还有一条清楚的内部尖线；当前细梢从交点下方另伸硬尖，前长梢左缘与主束内部分缕线大段减淡。两束交叠近似平铺。重画外束回梢的收束和盖挡位置，把消失的内分缕、长圈轮廓接回持有它的画层；从独显和两束同显检查轮廓粗细与空隙。[同尺寸对照](review-01-evidence/R13-comparison.png)

## 颈肩、衣身与腰胯

### R14 · 颈根与锁骨间仍有横向肤色色台

图层 `neck`、`body/torso`，相关遮挡 `choker/{choker_front,choker_back}`。原图颈圈投影下方的颈根到锁骨皮面是连贯的。当前移去颈圈，颈层宽深粉区仍横向终止在约 y=1068 一带，两侧红边与肩皮接出短色台；合成后也看得出颈端收口。将两个层的颈根底色在搭接区校到同一肤色和侧向明暗，清掉颈圈下的残暗带与根端横边，保留颈部体积、两侧外轮廓和锁骨线。[同尺寸对照](review-01-evidence/R14-comparison.png) · [无颈圈叠放及颈独显](review-01-evidence/R14-neck-joins.png)

### R15 · 左肩接合处重线与腋下交界暗尖

图层 `body/torso`、`arms/arm_right/upper_arm`、`body/breast`。肩峰到袖窿之间，原图只有连续的肩面、高光与单条外轮廓。当前躯干肩瓣覆盖上臂后，从肩外缘向腋窝斜落一条暗弧，外轮廓并排多一小段线，袖窿旁还有跨腋缝的暗尖。补全边和腋下阴影会随两层错动显露。让两层肩肤接成一致的体积和一条外轮廓，去掉重描与跨部件暗尖，保留肩头小高光和真实衣缘。[同尺寸对照](review-01-evidence/R15-comparison.png) · [仅肩关节叠放及各层](review-01-evidence/R15-shoulder-joins.png)

### R16 · 右肩拼色弧线与袖窿旁交界暗尖

图层 `body/torso`、`arms/arm_left/upper_arm`、`body/breast`。原图肩顶往臂外侧是一弧到底的轮廓，裸露肩面在高光下过渡连贯。当前从肩外到袖窿出现绕过高光的暗色拼接弧，外缘有重复的短细笔，腋褶的暗尖落在两层相接处。重接上臂和躯干肩头的肤色及轮廓，擦净由接缝和腋下接触造成的暗面，保持肩宽、原高光和袖窿实线。[同尺寸对照](review-01-evidence/R16-comparison.png) · [仅肩关节叠放及各层](review-01-evidence/R16-shoulder-joins.png)

### R17 · 底躯干画进了独立胸片的轮廓与明暗

图层 `body/torso`、`body/breast`。按分层定义，底躯干的胸廓和服装应在胸片背后连续，原图两侧明显外隆、下胸暗弧由前胸片携带。当前独显底躯干仍有完整的两道隆起外边和成对下胸阴影，与 `body/breast` 的形状重叠；合成在画面左胸外缘可见双线。胸片一移动就会露出第二个胸弧。把底躯干该区补成连续胸廓与服面，取掉前胸片外缘与重复下胸暗弧，保留肩带和向腰部延伸的衣料纵缝；前胸片继续承担其轮廓与自身立体明暗。[框选，躯干独显](review-01-evidence/R17-marked.png) · [同坐标对照](review-01-evidence/R17-comparison.png) · [两层并排](review-01-evidence/R19-bust-detail.png)

### R18 · 胸片把领口包边线盖淡

图层 `body/torso`、`body/breast`。领口中央下方，原图内外两圈均连续。当前躯干独显有完整外圈，胸片叠上后两侧向中央的一段外圈变成极浅灰，衣领结构在最宽处近乎断线。收整胸片上端的混合范围，令领口包边由躯干连续显出，并在两侧保留原线粗细和两个边界之间的间距。[同尺寸对照](review-01-evidence/R18-comparison.png) · [躯干独显定位](review-01-evidence/R18-neckline-detail.png)

### R19 · 前胸片下缘形成 W 形硬拼边

图层 `body/breast`、`body/torso`。原图下胸左右各有一弧自体暗面，越近中央衔接越松缓，服装纵缝穿过时线宽顺接。当前两片暗面经中央处成一整条硬 W 边，左侧纵缝有一个接头顿点。衣料看起来像两块贴靠的片。保留两侧胸部固有体积，修顺前胸片中央透明过渡和两端落色，逐侧接直衣料纵缝的走向及粗细，去掉透明边造成的亮细描边。[同尺寸对照](review-01-evidence/R19-comparison.png) · [胸片与躯干各自独显](review-01-evidence/R19-bust-detail.png)

### R20 · 腰与骨盆之间横向换色、侧边断线

图层 `body/torso`、`pelvis`。原图腰腹整片布料连续，中间无横缝，两条纵缝和两侧外轮廓一路贯穿。当前约 y=1740 有一圈横向色阶，两边线在接点处变浅并留短错口，纵缝有小折。原尺寸见得出上下拼合。让两层在交叠处对上底色和侧向紫灰体积，分别沿原曲率补齐内外缝线；独显时检查伸入段，叠放时检查四道线跨接点。[同尺寸对照](review-01-evidence/R20-comparison.png) · [两腰层独显](review-01-evidence/R20-waist-joins.png)

## 肘、腕与手指

### R21 · 左肘接头有斜色阶和内缘台阶

图层 `arms/arm_right/{upper_arm,forearm}`。原图肘两条外形线在转弯处继续收放。两层叠放时，肘内侧的描边短缩后接成浅描边，边缘有台阶，皮面上有与上臂端同走向的斜色阶。重合接头两侧的轮廓、线宽和基础肤色，扩大平顺搭接；肘窝交界暗面留给后续阴影阶段。[同尺寸对照](review-01-evidence/R21-comparison.png) · [相邻叠放及单层](review-01-evidence/R21-elbow-joins.png)

### R22 · 右肘外缘有台阶和悬空残点

图层 `arms/arm_left/{upper_arm,forearm}`。原图肘外缘沿马尾前侧平顺转入前臂。当前移走马尾只看上臂与前臂，外缘在接头处有一小段错台，外侧约 x=1789、y=1642 有脱离轮廓的残像素；单看上臂可定位该残点。清理上臂末端孤立像素，校正接点轮廓方向并把外描边连续接到前臂，保留现已净化的肘窝底色。[框选，仅两肘层](review-01-evidence/R22-marked.png) · [同尺寸对照](review-01-evidence/R22-comparison.png) · [残点放大](review-01-evidence/R22-elbow-detail.png)

### R23 · 右腕前臂端残点和细尾

图层 `arms/arm_left/forearm`、`arms/arm_left/hand/palm`。原图腕内侧转入掌面时肤色顺接。前臂独显可见末端一侧浮点、另一侧有细尾，叠掌后腕内侧相应位置的渐变短暂变平。移动腕掌会露出这些残笔。清掉前臂端脱落点和细尾，以腕掌相邻叠放修齐轮廓与底色延伸，并保有腕内侧实际转折。[框选，前臂独显](review-01-evidence/R23-marked.png) · [同坐标对照](review-01-evidence/R23-comparison.png) · [前臂独显和腕掌叠放放大](review-01-evidence/R23-wrist-detail.png)

### R24 · 左掌斜片露边，叠指外形缺口扩大

图层 `arms/arm_right/hand/{palm,thumb,index_finger,middle_finger,ring_finger,little_finger}`。原图掌面自然进入虎口，拇指甲下沿接住叠指弧，外指与相邻指尖仍互相承接。当前掌下和指根露出斜片，拇指旁出现浅夹线，无名指与相邻指尖之间的三角缺口大于参考，粉甲下沿的接线变细且断续。重作掌与各指根重叠的底色和实际虎口曲线，依参考移动或补绘卷指外缘、甲尖和相邻搭接，保留独立小指应有的真凹口；虎口、指缝的位置阴影由后续制作。[同尺寸对照](review-01-evidence/R24-comparison.png) · [掌、腕与五指独显](review-01-evidence/R24-R26-hand-detail.png)

### R25 · 右掌虎口斜折，卷指露成分离尖块

图层 `arms/arm_left/hand/{palm,thumb,index_finger,middle_finger,ring_finger,little_finger}`。原图右手虎口内凹沿拇指与掌面连贯，下方卷指以几条清楚的弧边递进。当前掌补片斜切过指根，拇指下方两指变成分开的尖块，中央指尖和甲边接近方折，小指真实分口也被旁边的新缺口干扰。让虎口只保留实际弧形开口，补到各指根在正常叠放时相接，恢复卷指及指甲各自的弧线和收尖；以干净底色接通两侧，清除当前指缝暗楔。[同尺寸对照](review-01-evidence/R25-comparison.png) · [掌、腕与五指独显](review-01-evidence/R25-R27-hand-detail.png)

### R26 · 左食指和拇指独显仍有指间暗块和亮阶

图层 `arms/arm_right/hand/{index_finger,thumb}`。原图手握合时暗面贴近虎口和叠指边，指面自身有弱的面转折。当前食指独显近根至中段有尖三角暗斑及紧邻亮阶；拇指独显从中段延到粉甲旁还有灰条和突然变亮的条边。两条痕迹在其他指移开后仍停在同一位置，合成时也把虎口割成几个色片。沿每根指的圆柱面和弯节重接肤色，消除贴指暗楔和两侧亮阶，保留指面自行成立的体积及粉甲色。[框选，食指独显](review-01-evidence/R26-marked.png) · [同坐标对照](review-01-evidence/R26-comparison.png) · [食指与拇指各自独显](review-01-evidence/R24-R26-hand-detail.png)

### R27 · 右无名指独显的暗棱和甲尖缺口

图层 `arms/arm_left/hand/{ring_finger,little_finger,thumb}`。原图拇指右下的无名指沿弯指边转入细斜的甲尖，邻指间才构成更深暗面。当前移开拇指和小指，无名指仍有从近根侧面贯穿到甲根的深棱，末端方截并带小折口。暗棱与接缝合成时过重，变形后会露出贴边影。保留无名指自身弯折和甲面粉色，重画平顺侧面与甲尖收笔，把随邻指位置改变的暗棱清回连续底色。[框选，无名指独显](review-01-evidence/R27-marked.png) · [同坐标对照](review-01-evidence/R27-comparison.png) · [各指独显与叠放](review-01-evidence/R25-R27-hand-detail.png)

## 腿部与腿口

### R28 · 左腿袜面新增团状杂纹

图层 `legs/leg_right`。袜口下至小腿内侧，原图以大块灰褐明暗和沿腿长走向的柔缓渐变构成立体。当前深色面里有密集的不规则云斑，尤其大腿中段和小腿腹明显，削弱连贯体积。按原图的明暗分面在现层接色、重铺平顺渐变，保留膝窝尖形、侧面的深色面和足趾线。[同尺寸对照](review-01-evidence/R28-comparison.png) · [袜口下放大](review-01-evidence/R28-sock-detail.png)

### R29 · 右腿袜面与粉条的固有色出现杂斑

图层 `legs/leg_left`。原图大腿到脚背由连续的深褐明暗带构成，粉色弧条在转面处仍是连续色带。当前深褐带夹有云斑，粉条内也有颗粒状明暗，沿腿的体积和色条连续性降低。分别顺着袜面曲率和粉条走向重接本色，保留原来的膝部尖形分面、粉条两端收尖和足趾结构线。[同尺寸对照](review-01-evidence/R29-comparison.png) · [袜口下放大](review-01-evidence/R29-sock-detail.png)

### R30 · 两腿之间的布料下边被裁成直线

图层 `pelvis`、`legs/leg_left`、`legs/leg_right`。原图裆底在两腿之间有很浅的弧和起伏，左右包边顺到末端逐渐收细。当前 `pelvis` 独显和叠双腿均是一条近乎直角截断的横边，两端包边停得钝。服料外形与原图不同，叠腿后仍像裁边。按实际参考边形回画浅弧及两端的短收笔，对齐包边入点，加强布料自身下缘形体；将两腿的衣缘投影留给后续阶段。[同尺寸对照](review-01-evidence/R30-comparison.png) · [骨盆独显和与双腿叠放](review-01-evidence/R30-hip-joins.png)
