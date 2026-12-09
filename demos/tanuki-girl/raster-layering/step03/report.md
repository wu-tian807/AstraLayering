# 换装素体打底内衬修整

使用女款内衬参考图（`knowledge/raster-layering/step03/references/女款内衬参考.png`）的心形上缘、连续下托和弧形裤口作为版型参考。覆盖范围以角色自己的[原服装简化图](../../part-layering/references/simplified-subject.png)为准。已读[第一步报告](../step01/report.md)与[第二步报告](../step02/report.md)，以实际输入 KRA 的部件结构为准。

[最终 KRA](character-dressup-base.kra) · [透明 PNG](character-dressup-base.png) · [全身修前修后](evidence/base-overview.png)

## 叠加排查与验收

把原服装简化图以 52% 不透明度叠在同尺寸、同坐标的素体上。以下配对图均为左修前、右修后。修后图从最后一次保存并重开的 KRA 导出。



| 核对区域 | 修前所见与可收紧范围 | 修后所见 |
| --- | --- | --- |
| 交领、前胸 | 平口横边横过交领露肤区，中央三角处可见一道深线和白布。两侧上缘可同时降低。 | 双弧收进交领内，圆收中央凹点。叠加中露肤三角内的白布和旧横线均已消除。 |
| 双肩、双腋、胸下 | 原上衣侧线贴近袖口与腋侧，但处在外衣覆盖内。下托位于交领下缘及腰封的覆盖区。 | 新上缘在两腋顺接原侧线。胸前起伏、胸下弧线与下托保留，叠加未见露边。 |
| 腰腹与胯侧 | 腰封及裙片盖住内衬腰边，腰腹原有肤色、腰线和肚脐可保留。 | 腰头维持原形。两侧在新裤口衔接原腿侧，外衣下未见内衬腰边露出。 |
| 裙摆、裙侧、腿根 | 平角裤两外端接近外裙侧摆，原姿势部分裤口紧贴裙缘，变形时余量较小。两侧裤腿可显著缩短，中央需留搭接。 | 弧形裤口向两外侧抬高，中央收在原腿根搭接位置。裙摆、裙侧和腿根叠加未见内衬露边。腿带接头仍藏在外裙内，原有外露段继续从裙摆下出现。 |

[全身叠加对照](evidence/overlay-overview.png) · [修前原尺寸叠加](outfit-overlay-before.png) · [修后原尺寸叠加](outfit-overlay-after.png)

## 修画和部件检查

- 在原 `body/torso · 34` 和 `body/breast · 35` 层内沿旧衣缘取相邻胸口、腋侧肤色，分笔画回胸口亮面、中央暖暗和腋侧转面。软笔接色后重描两层共用的新衣缘，修掉复看时发现的中央旧线和硬色差。保持原锁骨、肩臂轮廓和胸下起伏。独显逐层看了补肤区和新边，打开双上臂检查腋下交界。 [合成 100%](evidence/chest-100.png) · [左侧 200%](evidence/chest-left-200.png) · [中央 300%](evidence/chest-center-300.png) · [右侧 300%](evidence/chest-right-300.png) · [躯干独显 100%](evidence/solo-torso-100.png) · [躯干独显 300%](evidence/solo-torso-center-300.png) · [胸片独显 100%](evidence/solo-breast-100.png) · [胸片独显 300%](evidence/solo-breast-center-300.png) · [肩臂搭接](evidence/join-torso-arm-100.png) · [腋侧搭接 300%](evidence/join-underarm-300.png)
- 在原 `pelvis · 33` 层内以橡皮笔收短两侧，显出下层已有的大腿绘画。保留腰头和两腿间的中央搭接，沿新裤口逐笔画出暗边、内滚边和细缝线，并收顺两侧端点。试笔发现橡皮模式留下了黑色，已从只读输入逐像素恢复该局部，再以原生橡皮笔刷重新修画。复看裤口独显和腿层合成，暗线到腿侧的连接连续，中央无透明裂缝穿入裤片。 [腰腹和裤口 100%](evidence/waist-briefs-100.png) · [左端 300%](evidence/briefs-left-300.png) · [中央 300%](evidence/briefs-center-300.png) · [右端 300%](evidence/briefs-right-300.png) · [裤片独显 100%](evidence/solo-briefs-100.png) · [独显左端 300%](evidence/solo-briefs-left-300.png) · [独显中央 300%](evidence/solo-briefs-center-300.png) · [独显右端 300%](evidence/solo-briefs-right-300.png) · [骨盆和双腿搭接](evidence/join-pelvis-legs-100.png) · [腿根搭接 300%](evidence/join-leg-root-300.png)
- 在原 `legs/leg_left/thigh_band_front · 32.75` 层内，用邻接的深蓝底和红边续短裤抬高后打开的带根，接到新裤口下。上下接色集中在原隐藏带头附近。长袜、腿带下段、腿带后片、扣件和踝饰均沿用原画。 [带根合成 400%](evidence/strap-400.png) · [带根独显 400%](evidence/solo-strap-400.png)

## 工程核对与剩余事项

- 正式工程保存后关闭并重新打开。以重开工程导出 2752 × 4096 的透明 RGBA PNG，逐像素核对与 KRA 内嵌合成一致。逐层比对实际输入和重开的工程，只有上述四个绘画层发生像素变化。层名、UUID、层序、归属、混合、剪贴与默认显隐一致，七张原生透明度蒙版的像素保持一致。对照图在工程外合成，KRA 中没有临时对照层。上游报告写有 88 个绘画层，实际输入和本步输出均为 86 个绘画层、1 个组和 7 张原生透明度蒙版。 [重开核对记录](evidence/reopen-check.json)
- 原姿势叠加未见穿帮。另将外衣在画布上横纵各偏移 10 px，检查四种方向的静态覆盖余量，领口与裤口仍在覆盖内。该检查只覆盖这四种偏移，实际绑模后大幅转身、抬臂或抬腿的变形尚未验证。400% 下腿带新旧红边仍有轻微明暗变化，位置在原外裙覆盖内。 [静态偏移对照，依次为左上、右上、左下、右下](evidence/overlay-offset-check.png)
