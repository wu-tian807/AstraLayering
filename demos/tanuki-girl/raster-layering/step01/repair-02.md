结论：已修复

# 第一步修复 02

本轮逐项处理第二轮评审的 14 处问题。局部图包含参考、相关图层独显、隐藏上层的深度叠放和默认组装。左右按画面方向。

| 编号 | 问题 | 修复结果 | 三视图 |
| --- | --- | --- | --- |
| R01 | 腰部断行和裤口 | 沿 34 的腰线补足 y1759 及邻行，并把两侧与裤腰阿尔法边接顺。32.5 的下腹帽伸入 33 后。独显 34 与隐藏骨盆时均无贯通透底。 | [查看](repair-evidence/repair-02/R01.png) |
| R02 | 胸片下弧与下带 | 重接 35 下沿细碎边，沿连续下弧收口。34 修顺底衣和下带，35 保留布面起伏及随动褶线。 | [查看](repair-evidence/repair-02/R02.png) |
| R03 | 颈根和锁骨 | 将 34 的直边修成浅弧，与 22 实心搭入，并沿曲面调整本层肤色。保留锁骨线和耳罩短接头。 | [查看](repair-evidence/repair-02/R03.png) |
| R04 | 画面左肩 | 收进压上 26 的窄楔，将接边并入 34 胸廓。26 肩端保留圆弧和实心搭接，移去辫子和耳罩检查。 | [查看](repair-evidence/repair-02/R04.png) |
| R05 | 画面右肩 | 沿肩顶收 24.75 的外缘并与 34 接顺，25 的肩根沿同一肩弧伸入。复核躯干合片、裸肩叠放和戴上耳罩三态。 | [查看](repair-evidence/repair-02/R05.png) |
| R06 | 画面左肘 | 恢复 26 同件早期生成的连续肤面并修去旧椭圆补痕。32 的近端修为饱满圆端，两侧沿臂轴收接，重新画匀搭接处的自身肤色。 | [查看](repair-evidence/repair-02/R06.png) |
| R07 | 画面右肘 | 去掉 25 的椭圆补痕，31 两侧顺着肘轴连接上臂。另查较远的前臂轮廓并修接外线，保留两层各自完整的圆端。 | [查看](repair-evidence/repair-02/R07.png) |
| R08 | 画面左腕 | 47 按 32 腕轴收接两沿，减去浅弧和随盖边的暗面。摘环后复核 32 腕端叠入掌根，复装双环再看边界。 | [查看](repair-evidence/repair-02/R08.png) |
| R09 | 画面右腕 | 收圆 46 内侧腕线的凸角，让 31 的腕端进入实心掌根。复核去掉环带及铃时的连续腕侧。 | [查看](repair-evidence/repair-02/R09.png) |
| R10 | 画面左掌和指根 | 修圆 47 食指侧覆接端和虎口转角，恢复两根指头的连续底色，清理掌缘溢笔。45 与 43 保留独立实心指根和原有指缝关系。 | [查看](repair-evidence/repair-02/R10.png) |
| R11 | 画面右手虎口 | 重接 46 的掌弓与拇指、食指根，把浅色横边融入掌肤，修顺外侧切线和虎口留空。44 与 42 保有各自完整纹理。 | [查看](repair-evidence/repair-02/R11.png) |
| R12 | 画面左兽耳毛 | 按单件颜色参考及三色控制图重生 19，等比配准后用 Krita 整理上缘和尖簇。17 的内面承托与 21 的真实耳孔继续独立。 | [查看](repair-evidence/repair-02/R12.png) |
| R13 | 画面左耳罩 | 清理 59 深色后壳上缘的玫粉条与底部的肉色点，用耳罩自身的深色壳面和浅金属边顺接。独显和默认装配分别核对。 | [查看](repair-evidence/repair-02/R13.png) |
| R14 | 尾巴首束 | 在 0 层重画第一个露毛转折的尖收与回折，顺接较长的下缘并沿发流弱化原裁切色阶。由 23 和 32.75 保持腿后遮挡。 | [查看](repair-evidence/repair-02/R14.png) |

## 额外修补及复核

- R13 复装时发现左耳罩后方有一小段后发缺口，在 `hair/back_hair · 14` 内顺发流补画，与耳罩分别独显检查。[耳罩后方三视图](repair-evidence/repair-02/earcup-backhair.png)
- 另检查耳罩移开后的同件肩帽、肘后较远一段的前臂侧线，以及首束尾毛以下的接纹。几处裸关节仍有轻微同材质的色调差，放大图可核对实体交叠的实际位置。[肩帽](repair-evidence/repair-02/shoulder-same-part.png) · [前臂延续](repair-evidence/repair-02/forearm-continuation.png) · [尾毛延续](repair-evidence/repair-02/tail-continuation.png)
- 腰部在原断行相邻的 10 行逐行检查，实体轮廓两侧之间均无零透明像素。原断带内 366 × 8 像素采样区的 alpha 均为 255。[腰部像素核对](repair-evidence/repair-02/geometry_acceptance.json)
- 逐张切换 7 张开口蒙版再恢复默认。六张眼睛开口各自控制眼白、虹膜和高光。口内默认投影为零，关闭蒙版后可见完整内口，统计有 1827 个 alpha 大于 127 的像素。[画面左眼](repair-evidence/repair-02/eye-screen-left.png) · [画面右眼](repair-evidence/repair-02/eye-screen-right.png) · [闭口与口内](repair-evidence/repair-02/mouth-openings.png)

## 层序与重开检查

- 78 个 part 对应 88 个绘画层，名称、UUID 与后到前顺序逐项吻合 `part-layering/occlusion.json`。本轮形状与补全在原归属和既定深度内完成。开口蒙版像素与返修前一致。[实际调整的画层](repair-evidence/repair-02/paint-changes.json)
- 保存后关闭并重新打开，图层 UUID、顺序、显隐、原始像素及蒙版全画布像素一致。重开后闭口蒙版开关通过。透明 PNG 和 KRA 默认合成的可见像素、透明度一致。[重开记录](repair-evidence/repair-02/reopen-check.json) · [默认整图与原图](repair-evidence/repair-02/assembled.png)

已更新 `raster-layering/step01/character-depth.kra`、`raster-layering/step01/character-depth.png` 和 `raster-layering/step01/report.md`。
