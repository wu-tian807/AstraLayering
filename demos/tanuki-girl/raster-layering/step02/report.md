# 人物栅格分层第二步精修报告

在 2752 × 4096 原画布上交付 [Krita 分层工程](character-soft-edges.kra) 和 [透明 PNG](character-soft-edges.png)。工程包含 78 个逻辑部件、88 个原生绘画层、1 个口内组和 7 张原生透明度蒙版。[整图三联对照](evidence/overview.png)



## 对照清单与处理结果

三联图按同一画布坐标裁切，顺序为原图、第一步合成、第二步合成。报告以画面方向标记左右，工程层名沿用角色方向。独显图左栏为修前、右栏为修后，取自各绘画层的原始纹理，眼睛和口内的独显含蒙版下的纹理。

| 区域 | 修前偏差 | 处理及核对 | 同坐标对照 |
| --- | --- | --- | --- |
| 画面左眼 | 外眼角红睫收笔短，上睑向发缘的上挑偏硬。眼白外沿是偏亮的硬弧，虹膜底部略低，小高光边缘偏方。 | 在 72 和 84.32 修睫毛和发缘接点。在 66 重画上睑下的灰紫层次并软化眼白下沿。在 68 微缩虹膜高度并提暖金色下缘，在 70 重画外侧小高光。 | [100%](evidence/eye-screen-left-100.png) · [200%](evidence/eye-screen-left-200.png) |
| 画面右眼 | 下眼白过亮，外侧灰面不足。虹膜下缘略低，顶部高光呈上下两块，外眼角跨发处需连续。 | 在 65 加深上睑下的灰面、柔化眼白底缘，在 67 微缩虹膜高度并保留瞳孔和虹膜暗缘，在 69 重画三处高光。在 71、84.31 调整睫色和尾梢，保留跨侧发的完整睫毛根部。 | [100%](evidence/eye-screen-right-100.png) · [200%](evidence/eye-screen-right-200.png) · [双眼独显](evidence/solo-eyes.png) |
| 脸、眉线与嘴 | 下巴低了几像素，下颌中部线偏浅。唇峰较软，发面眉线有发虚的斑点和不均匀的粗带。 | 在 60 修浅弧下巴、暖色过渡和窄描边，修 76–79 的颊色与唇峰。在 80、81、84.1、84.2 各自重整肤面眉根、发面眉弧和收梢。 | [脸 100%](evidence/face-100.png) · [脸 200%](evidence/face-200.png) · [眉 100%](evidence/brows-100.png) · [眉 200%](evidence/brows-200.png) · [独显](evidence/solo-face.png) |
| 刘海、侧发、后发与编辫 | 刘海亮部偏平，侧发尖端内侧的分缕层次偏弱，耳罩旁后发有偏硬的折线，辫尾粉红转面略淡。 | 在 84、82、83 按原有发束轻刷亮暗和体积，复看后撤除与原有描线重叠的试笔。在 14 收淡后发折线，在 57 补辫尾转面。 | [刘海 100%](evidence/fringe-100.png) · [刘海 200%](evidence/fringe-200.png) · [发梢 100%](evidence/hair-tips-100.png) · [发梢 200%](evidence/hair-tips-200.png) · [编辫 100%](evidence/braid-100.png) · [编辫 200%](evidence/braid-200.png) · [独显](evidence/solo-hair.png) |
| 狸饰、兽耳与耳罩 | 狸饰下颌浅软、爪缘欠分量。兽耳壳轮廓过细，耳内转面偏平，画面左耳毛边偏碎。耳罩内上缘有淡色小块。 | 在 85.5 续齐狸饰下颌前缘，在 12 补实下颌两片的隐藏搭接，在 86、87 补爪缘暗部。在 20、21 沿耳壳自身内外弧描边，在 16、17、19 调耳内暖灰和耳毛体积。在 58、59 修耳罩边缘，在 22 暖化颈部自身转面。 | [狸饰 100%](evidence/ornament-100.png) · [狸饰 200%](evidence/ornament-200.png) · [左耳 100%](evidence/ear-screen-left-100.png) · [左耳 200%](evidence/ear-screen-left-200.png) · [右耳 100%](evidence/ear-screen-right-100.png) · [右耳 200%](evidence/ear-screen-right-200.png) · [耳罩 100%](evidence/headphones-100.png) · [耳罩 200%](evidence/headphones-200.png) · [独显](evidence/solo-head.png) |
| 肩臂与两肘 | 上臂和前臂外缘较原图偏内，肘部出现台阶和块状色差。画面右肩到上衣右侧的形体线偏淡。 | 对 25、26、31、32 做沿形体逐截面的小幅平滑配准，逐条重画外轮廓、内臂转面和肩窝。放大检查后削圆隐藏肘帽的尖角，补平接边。 | [肩胸 100%](evidence/shoulders-100.png) · [肩胸 200%](evidence/shoulders-200.png) · [左肘 100%](evidence/elbow-left-100.png) · [左肘 200%](evidence/elbow-left-200.png) · [右肘 100%](evidence/elbow-right-100.png) · [右肘 200%](evidence/elbow-right-200.png) · [关节独显 200%](evidence/elbow-solo-200-1.png) |
| 上衣、腹部与短裤 | 腰侧不够收拢，两侧有台阶，腰腹色阶有横向过渡痕迹，裤腰两端接线偏位。胸片侧缘的线宽偏弱，肚脐偏淡。 | 在 34 重定位腰身、补描侧线，晕开腹部色阶后重画肚脐。在 33 配准裤腰和裤口两侧，在 35 补胸片侧缘线。具备独立圆帽的下腹和短裤仍有完整搭接。 | [腰部 100%](evidence/waist-100.png) · [腰部 200%](evidence/waist-200.png) · [裤口 100%](evidence/hips-100.png) · [裤口 200%](evidence/hips-200.png) · [独显](evidence/solo-arms.png) |
| 双手与腕饰 | 手背、虎口及指缘的深色轮廓大段缺失，拇指略窄，两个食指外尖短，腕饰回转边偏淡。 | 在 38–47 对相应指腹、手掌、拇指和虎口分别重画走线、圆端和色阶，补角色右掌 47 指根内的小孔。48、49、51、52 修腕饰前段的回转边。 | [左手 100%](evidence/hand-screen-left-100.png) · [左手 200%](evidence/hand-screen-left-200.png) · [右手 100%](evidence/hand-screen-right-100.png) · [右手 200%](evidence/hand-screen-right-200.png) · [掌指独显 200%](evidence/hands-solo-200-1.png) · [拇指独显 200%](evidence/hands-solo-200-2.png) · [腕饰独显](evidence/solo-wrist.png) |
| 下肢、踝饰与尾巴 | 裸腿外侧轮廓偏内，袜腿边线偏软及偏内，尾巴画面右侧露出的轮廓过宽，上段两枚毛梢外线偏淡。 | 在 23、24 配准小腿、足端和股部边界，收整贴近尾巴的轮廓。在 0 收窄外侧尾翼、修毛尖和暖粉亮面。检查腿带入裤口、踝饰夹腿与尾巴压在双腿后方的搭接。 | [裸足 100%](evidence/lower-leg-left-100.png) · [裸足 200%](evidence/lower-leg-left-200.png) · [袜足 100%](evidence/lower-leg-right-100.png) · [袜足 200%](evidence/lower-leg-right-200.png) · [右尾缘 100%](evidence/tail-100.png) · [右尾缘 200%](evidence/tail-200.png) · [左尾缘与双膝 100%](evidence/legs-tail-left-100.png) · [左尾缘与双膝 200%](evidence/legs-tail-left-200.png) · [腿带 200%](evidence/thigh-strap-200.png) · [独显](evidence/solo-legs.png) |

## 层序与重新打开检查

- 以第一步图层名称和 UUID 作为部件映射。最终绘画层的 `part ID · 深度` 与上游 78 条深度记录、分组树末端和对应 SVG 一致。逐区检查过眼尾压侧发、耳罩压颈肩、胸片压底衣、短裤盖腿根和前腿带、腕饰夹腕、尾巴位于腿后。本轮定位差异通过本件描边、配准和实心搭接解决，原有深度继续适用。9 个多深度部件沿用共同归属，并合并独显核对搭接处。[多深度部件搭接检查](evidence/part-union-check.json)
- 对 88 个绘画层的前后独显分组检查。重点把双眼、两肘和双手再次放大，修圆隐藏盖帽，补实指掌搭口。左右眼的反光点、透明底与耳壳开口按各部件实际构造保留。使用抗锯齿选区约束外缘，以锁透明的画笔和柔笔处理内部分层。
- 保存正式 KRA 后关闭并重新打开，逐层比较名称、UUID、顺序、混合模式、剪贴、默认显隐、绘画像素及蒙版像素，结果一致。逐张切换 7 张蒙版并恢复原状态。口内、眼白和虹膜显隐响应正常，当前姿态的两个高光完整落在开口内，切换前后显示相同。默认合成恢复后从重开工程导出 PNG，验证 RGBA、原尺寸和透明背景，并核对可见像素与 KRA 内嵌合成一致。[重开核对记录](evidence/reopen-check.json)

## 剩余差异

原画的前发覆脸、叉形辫尾落在肩臂、耳罩落在锁骨以及腕饰落在肌肤等投影由后续阴影阶段处理。本次精修后在 200% 可见少量手绘纹理差异，主要是画面左兽耳毛的细笔触、虹膜细小金色反射，以及部分末端描线的深浅。单件隐藏补全端以实心搭接为准，形状在独显中可见。

## 实际输入

- 工程 `raster-layering/step01/character-depth.kra`
- 第一步报告 `raster-layering/step01/report.md`
- 修前合成 `raster-layering/step01/character-depth.png`
- 原图参考 `part-layering/references/base-subject.png`
- 上游部件 `part-layering/parts/`
- 上游分组 `part-layering/groups.json`
- 上游深度 `part-layering/occlusion.json`
