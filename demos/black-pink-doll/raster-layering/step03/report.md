# 第三步｜Live2D 换装分层底稿

交付 2736 × 4096 的 Krita 原生工程和透明 RGBA 导出。以第二步工程为只读输入，在工作区另存后修画。正式工程已关闭重开，对照图取自第二步工程与重开的正式工程。图中标有同一画布坐标、取景尺寸和倍率。 [KRA](character-dressup-base.kra) · [透明 PNG](character-dressup-base.png) · [整图](evidence/00-full.png) · [原尺寸躯干合成](evidence/20-full-body-at-size.png)

## 部件与修画范围

| 原生图层 | 去衣与过渡 | 保留的绘画与复核所见 |
| --- | --- | --- |
| `body/torso` | 清除两条肩带、领口和腋侧滚边、躯干衣料与纵缝。取原肩面和胸口暖肤色接过肩带与领口位置，补胸下转面、腰腹与两侧腰线。把躯干下沿与胯层的接面收在重叠范围。 | 保留锁骨描线、锁骨下明暗和原胸口肤面，肩峰亮处和原上臂转折仍可辨认。重开的独显中未见原领口黑线，叠层中的腋线与腰线连续。 [躯干独显](evidence/08-torso.png) · [领口 200%](evidence/02-neckline.png) · [双肩](evidence/01-shoulders.png) · [左腋 300%](evidence/03-armpit-left.png) · [右腋 300%](evidence/04-armpit-right.png) · [躯干侧面 200%](evidence/18-torso-sides.png) · [腰腹 200%](evidence/07-waist.png) · [左腰 300%](evidence/14-waist-left-detail.png) · [右腰 300%](evidence/15-waist-right-detail.png) |
| `body/breast` | 清掉独立胸片的布面、缝线与边缘残色。按前序胸片的起伏画回两侧外弧和胸下弧，罩染暖色转面。上接处收薄，胸下细线向中央逐渐淡出。 | 保留胸口上方原绘画和相邻上臂的腋窝笔触。独显能读出两侧外弧和胸下转面，显示躯干后，上缘及中央淡入肤面。形成结构的仅有一般轮廓和明暗。 [胸片独显 200%](evidence/05-chest.png) · [胸与躯干合成 200%](evidence/06-chest-composite.png) |
| `pelvis` | 移除胯部衣面、纵缝、两条腿口滚边和下缘布料。上端接腰，侧缘接到大腿的原轮廓。调整下轮廓和搭接宽度，在原层用软橡皮将皮肤叠入左右腿根。 | 两腿绘画层保留原大腿肤色、外缘、袜口和袜面。合成中原腿口的黑边和冷色带已消失，两侧仍有轻微暖色转面，腿间开口与原有内腿描线衔接。 [胯片独显](evidence/09-hips.png) · [上端独显 200%](evidence/19-hips-upper.png) · [下端独显 200%](evidence/13-hips-detail.png) · [左髋与腿根 200%](evidence/10-hip-left.png) · [右髋与腿根 200%](evidence/11-hip-right.png) · [腿内侧 300%](evidence/12-inner-thigh.png) |

## 画法与复查

从原肩部、锁骨下和大腿肤面取暖肤色，用 Krita 的基础笔、软喷笔、压感细线和原生橡皮分次落笔。选区用于限制肩带和领口周边的笔触、收整边缘，以及保护原有皮肤与透明范围。先盖掉衣料颜色，再分别画胸下、肋侧、腰腹和髋面的明暗。参考第一步使用的 `base-subject.png` 核对姿态及可见皮肤。整个过程只使用现有画稿和 Krita 画笔。

初轮检查发现肩带旧位置有短色阶、胸片中央出现尖形叠边、两腿根和腰侧有轮廓硬接。随后局部补色，收薄胸片暗部与胯片搭接，并在 300% 对照下再次修过画面左腰约 `x=1128, y=1728` 的外缘。肩部另按 400% 检查。 [左肩 400%](evidence/16-shoulder-left-detail.png) · [右肩 400%](evidence/17-shoulder-right-detail.png)

## 保存与保留范围

正式 KRA 重开后核对了 72 个节点的名称、UUID、父组、层序、默认显隐、混合模式、透明度和透明度继承状态。三组开合结构和三张原生透明度蒙版保留，蒙版像素一致。除上述三个修画层外，其余 63 个绘画层的像素与边界均一致。颈部、双上臂、双腿和上一步修好的肘腕接合均沿用原图层。正式透明 PNG 从重开的 KRA 导出。

## 仍可见的差异

补画区域以柔和转面为主，纹理比周围原皮肤简洁。画面左肩外缘在 400% 下仍可见输入工程已有的一小段双细边，修前和修后对照均可辨认。现有连接按默认姿态复核。 [左肩 400%](evidence/16-shoulder-left-detail.png)

## 实际输入

- `raster-layering/step01/report.md`
- `raster-layering/step02/report.md`
- `raster-layering/step02/character-soft-edges.kra`
- `part-layering/references/base-subject.png`
