结论：需要修复

# 第一步独立 Review 02

本轮确认 14 处需要修复。优先补实 R01 的腰部透明断缝，再处理裸关节叠放时会露出的切边与轮廓台阶。本文的左右指画面方向，图层路径使用工程原名。每条框选对照左为实际参考，右为当前工程的指定视图。

## 检查依据与覆盖

- 以 `raster-layering/step01/character-depth.kra` 为准，在 Krita 重新打开并导出 2752 × 4096 默认合成。`report.md` 确认采用 `part-layering/references/base-subject.png`。已阅读正式 `review-01.md`、`repair-01.md`，逐项用本轮工程复看。恢复原显隐后的合成与初次导出一致，也与同目录交付 PNG 的可见像素一致。[默认合成与参考](review-evidence/review-02/coverage/compare-whole.png)
- 对照 `part-layering/parts/`、`part-layering/groups.json` 和 `part-layering/occlusion.json`。78 个逻辑部件的 88 个绘画层全部在中性灰上独显查看，9 个多深度部件逐片及合并查看。绘画层部件 ID 与后到前深度顺序均与上游深度表对应。颈、骨盆和尾巴三项是上游无子项的顶层组，各有本件 SVG 和对应深度。[独显 01](review-evidence/review-02/coverage/solos-01.png) · [02](review-evidence/review-02/coverage/solos-02.png) · [03](review-evidence/review-02/coverage/solos-03.png) · [04](review-evidence/review-02/coverage/solos-04.png) · [05](review-evidence/review-02/coverage/solos-05.png) · [06](review-evidence/review-02/coverage/solos-06.png) · [07](review-evidence/review-02/coverage/solos-07.png) · [08](review-evidence/review-02/coverage/solos-08.png) · [09](review-evidence/review-02/coverage/solos-09.png) · [10](review-evidence/review-02/coverage/solos-10.png) · [多深度合并一](review-evidence/review-02/coverage/unions-back.png) · [多深度合并二](review-evidence/review-02/coverage/unions-front.png)
- 保持工程实际深度，移开辫子、耳罩、腕饰等前景，叠看双肩、双肘、双腕、双掌与各指、颈胸、腰腹与骨盆、骨盆与双腿根。双腿各有完整圆端伸入裤口后方。双耳的内面已盖住耳壳开口，画面左耳毛自身的断边见 R12。后腿环、双小指与辫尾后绳已改为由实体层遮挡。[肩与肘](review-evidence/review-02/coverage/joins-shoulders-elbows.png) · [腕与掌指](review-evidence/review-02/coverage/joins-wrists-hands.png) · [颈胸、腰盆、腿根](review-evidence/review-02/coverage/joins-neck-pelvis.png) · [双耳、腿环与发绳](review-evidence/review-02/coverage/joins-other.png)
- 核对全部 7 张透明度蒙版的启用及停用态。左右眼各三张蒙版控制眼白、虹膜、高光的实际开口，眼睑与发束由绘画层顺序遮挡。口内组一张蒙版控制闭口，启用时口内无投影，停用后可见完整口腔、舌和上下牙，上下唇各自独立，默认闭口读作一条口线。绘画层未启用继承 Alpha。开口复验无新增必修项。[双眼开关](review-evidence/review-02/coverage/eye-toggles.png) · [口内开关与闭唇对照](review-evidence/review-02/coverage/focus-mouth.png)

## 修复反馈

关节条目的原图依据是参考中露出的肢体走向与上游伸入端、覆盖侧的划分。被饰件完整盖住的接头用当前工程的裸关节叠放验收。接边用各层自身的肤面和体积明暗接顺，把跨部件投影和跨关节暗面留给阴影阶段。

### 实心度、躯干与颈胸

- **R01 腰部横向断缝及裤腰上方两侧台阶。** `body/torso · 34`、`body/torso · 32.5`、`pelvis · 33`。躯干合片在 y1759 横向透底，34 的 x1214–1592 这一行完全透明。33 在默认姿态托住中段，腰两侧仍开缝，向裤口扩展时还有几处截面台阶。参考是由收腰连到裤腰的完整肤面。这处断缝会在腰腹变形或移开骨盆时整条暴露。将 34 断行及邻行接成连续实心肤面，再修圆两侧入裤口前的折阶，保留 32.5 在 33 后的搭接余量。先验 34 独显，再验躯干合片和默认合成。[框选对照](review-evidence/review-02/torso/R01-comparison.png) · [默认与躯干合片](review-evidence/review-02/details/R01.png)
- **R02 胸片下弧与抹胸下带。** `body/breast · 35`、`body/torso · 34`。当前 35 的下沿在中段露出细碎硬切边，和 34 的下带弧面形成两道可辨的交接。参考从胸部布面进入下带时只有一道连贯的结构交界。胸片摆动时，这段补全边会沿衣面进一步露出。沿原下带弧校正 35 的覆盖边，接顺 34 的衣面，去掉重复交界和补边硬线。保留 34 的完整底衣、35 的自身起伏与随动布褶。[框选对照](review-evidence/review-02/default/R02-comparison.png) · [两层独显](review-evidence/review-02/details/R02.png)
- **R03 两耳罩之间的颈根横边。** `neck · 22`、`body/torso · 34`。默认与裸颈胸叠放都能看到锁骨上方横贯颈根的平直底色断层。参考颈根到锁骨是斜向展开的连续形体，原图的发影应由后续阴影承担。当前硬线会暴露连接面，随颈部转动移动。让 22 的实心颈底与 34 的上缘沿颈根曲面前后搭入，接顺肤底，保留锁骨线及耳罩连接头的位置。[框选对照](review-evidence/review-02/default/R03-comparison.png) · [裸颈胸验证](review-evidence/review-02/details/R03.png)

### 肩、肘与腕

- **R04 画面左肩，辫子和耳罩后。** `arms/arm_right/upper_arm · 26`、`body/torso · 34`。裸肩叠放时，34 的楔形补肤压在上臂上，从肩顶到衣口留下一条宽 S 形切边，肩顶另有一小段变平。参考露出的肩弧平顺转入上臂，上游要求 26 插入躯干覆盖区。移开辫子后会读成两片相贴的皮面。把 34 的肩侧补肤并入胸廓曲面，收短伸到臂面的窄楔，接顺两层在肩顶和腋侧的切线，保持圆端实心重叠。[框选对照](review-evidence/review-02/joints/R04-comparison.png) · [躯干前片与叠放](review-evidence/review-02/details/R04.png)
- **R05 画面右肩，耳罩后的肩顶与肩胸内侧。** `body/torso · 24.75`、`body/torso · 34`、`arms/arm_left/upper_arm · 25`。裸肩顶从躯干肩帽切到上臂时有凸阶，肩胸内侧还能看见狭长补片边，同件躯干合片也留有这条接边。参考外肩从耳罩旁以连续弧线进入上臂。当前外阶和补片边会在肩部变形时暴露分片。先将 24.75 与 34 的上、内侧接边合成一片实心肩帽，再调 25 伸入侧，使外肩弧和腋侧连续并把接缝藏入交叠。[框选对照](review-evidence/review-02/joints/R05-comparison.png) · [肩叠放与躯干合片](review-evidence/review-02/details/R05.png)
- **R06 画面左肘，前臂近端及两侧接点。** `arms/arm_right/upper_arm · 26`、`arms/arm_right/forearm · 32`。32 独显呈斜切平帽，叠放时帽边横过肘面，两侧臂线在交点各有折点。26 独显还可见边缘陡切的浅色补块。参考臂线顺势转入前臂，上游要求 32 覆住 26 的肘端并留圆弧搭接。当前截面会在弯肘时外露。按臂轴把 32 改成饱满圆端并收回两侧臂线内，延续 26 固有底色穿过补全区，保留两端的实心覆接。[框选对照](review-evidence/review-02/joints/R06-comparison.png) · [双端独显](review-evidence/review-02/details/R06.png)
- **R07 画面右肘，两侧臂线及内侧接边。** `arms/arm_left/upper_arm · 25`、`arms/arm_left/forearm · 31`。25 在接点外侧鼓出后突然折入 31，靠身一侧也有折点，臂面留有斜向盖边。25 独显时浅色椭圆补片切过肘端底色。参考在对应位置是连续的肘部转折，31 应覆盖 25 的实心伸入端。重画 25 端部的连续肤面，校正 31 近端切线与上述两个接点，让两层沿肘轴重叠时只有一个外轮廓。[框选对照](review-evidence/review-02/joints/R07-comparison.png) · [双端独显](review-evidence/review-02/details/R07.png)
- **R08 画面左腕，双环背后的掌根。** `arms/arm_right/forearm · 32`、`arms/arm_right/hand/palm · 47`。摘环后一个外缘在接点凸出，另一侧转成台阶，47 的根端形成跨腕浅弧，弧下有一块随盖片边缘出现的暗面。参考腕饰两侧的可见肤缘指向同一斜腕轴。当前掌根在手腕转动时会露出盖边。按腕轴收接 47 的两侧，用 32 的完整腕端作重叠，清掉随盖边出现的暗面，再分别验摘环与复装。[框选对照](review-evidence/review-02/joints/R08-comparison.png) · [腕端与掌根独显](review-evidence/review-02/details/R08.png)
- **R09 画面右腕，去掉环带与铃后的内侧腕线。** `arms/arm_left/forearm · 31`、`arms/arm_left/hand/palm · 46`。掌根在内侧接点留下尖凸折角，随后突然转回掌侧。参考可见的前臂与掌侧顺着一条斜腕线接续。当前折角靠腕饰遮住，脱离参考位置会露出。调整 46 根端内侧的切线并收圆凸角，维持 31 圆腕端插入 46 的实心余量，用裸腕叠放确认。[框选对照](review-evidence/review-02/joints/R09-comparison.png) · [腕端与掌根独显](review-evidence/review-02/details/R09.png)

### 掌指、耳部与尾缘

- **R10 画面左手，食指根和虎口下转角。** `arms/arm_right/hand/palm · 47`、`arms/arm_right/hand/index_finger · 45`、`arms/arm_right/hand/thumb · 43`。47 独显有一段近乎直切的食指侧边及边外浅色溢笔，叠放时接边横过食指根。虎口向拇指转折还有尖脚和横向色带。参考虎口圆转并连进拇指，食指根连续接进掌面。当前的掌片边界在静态下也能读出。把 47 的远端修成连续掌弓和虎口，清理溢笔，使 45、43 的圆根端叠入实心掌面。沿各指轴接底色，保留真实指缝。[框选对照](review-evidence/review-02/joints/R10-comparison.png) · [掌独显与默认](review-evidence/review-02/details/R10.png)
- **R11 画面右手，虎口接拇指与食指的边。** `arms/arm_left/hand/palm · 46`、`arms/arm_left/hand/index_finger · 44`、`arms/arm_left/hand/thumb · 42`。叠放时 46 的虎口覆盖端沿孔缘露出数段阶梯，拇指根留下一小段横向接边，默认合成仍可见。参考虎口是一条从掌向两指连转的弧线。按该弧调 46 的虎口两端与指根的交叠位置，让掌弓覆盖进入指根而保持指根自身实心，清理横向接边并保留指间负形。[框选对照](review-evidence/review-02/joints/R11-comparison.png) · [掌独显与默认](review-evidence/review-02/details/R11.png)
- **R12 画面左兽耳，耳毛露出的上缘与毛尖。** `face/ears/ear_right/ear_fur · 19`，叠放参照 `face/ears/ear_right/ear_interior · 17` 和 `face/ears/ear_right/ear_shell · 21`。毛簇上部在耳开口中露出一段斜直切边，几处毛尖只剩点状残边，默认合成与独显都能复现。原图同处是一整簇连贯的浅色耳毛，尖簇之间有明确的折返。按参考接回毛尖与毛根的实心形状和连续外缘，补全顺着耳缘后方延伸。保留当前耳内面的承托及耳壳真开口。[框选对照](review-evidence/review-02/default/R12-comparison.png) · [耳毛独显与耳部叠放](review-evidence/review-02/details/R12.png)
- **R13 画面左耳罩，深色壳的后上边及下缘。** `headphones/earcup_right · 59`。独显时深色壳后缘粘有一段玫粉色弧条，底边粘有肉粉色短边和斑点。原图这两处的辫发及肤色在壳外，耳罩自身是深色壳连到前面的浅色金属面。残色会随耳罩移动，露出原邻件的颜色。沿壳体轮廓清掉粉条和肉色残边，用自身壳色续闭外圈，复装后核对发、颈和耳罩的边界。[框选对照](review-evidence/review-02/earcup/R13-comparison.png) · [耳罩独显与复装](review-evidence/review-02/details/R13.png)
- **R14 画面右腿环下方，尾巴首束露毛的转折。** `tail · 0`，叠放参照 `legs/leg_left/leg · 23`、`legs/leg_left/thigh_band_front · 32.75`。尾巴在环附近开始露出后，长直斜缘在约 y2500 突然折出一段横台阶，独显与默认均可见。参考这一斜缘收进尖毛束再接回长尾。当前切口使首束和下段像两段直接裁接。沿参考把斜边与下段的交界画回有尖收的同一毛束，保留已有的腿后遮挡起点和尾巴实心连续性。[框选对照](review-evidence/review-02/default/R14-comparison.png) · [尾巴独显与复装](review-evidence/review-02/details/R14.png)

## 框选索引

| 当前图状态 | 问题编号 | 整图与坐标 |
| --- | --- | --- |
| 默认合成 | R02、R03、R12、R14 | [整图框选](review-evidence/review-02/default/marked.png) · [坐标及层名](review-evidence/review-02/default/regions.json) |
| 躯干同件三深度合并 | R01 | [整图框选](review-evidence/review-02/torso/marked.png) · [坐标及层名](review-evidence/review-02/torso/regions.json) |
| 移去耳罩、辫子与腕饰后的躯干及双臂掌指 | R04–R11 | [整图框选](review-evidence/review-02/joints/marked.png) · [坐标及层名](review-evidence/review-02/joints/regions.json) |
| 画面左耳罩独显 | R13 | [整图框选](review-evidence/review-02/earcup/marked.png) · [坐标及层名](review-evidence/review-02/earcup/regions.json) |
