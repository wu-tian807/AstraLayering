根据 clothing-raster-layering/step01/review-0{review_round}.md 修复当前的 {uri:clothing-raster-layering/step01/character.kra}。

## 目标

- 本次调用一次性把 review 列出的每个问题全部修好，修的过程中自己发现的衣片缺损、残影或层级问题也一并修好。
- 修完后达到第一步的目标：
  - 每个衣片独显连续、完整、实心、干净，外轮廓与包边闭合连贯，画面来自生成结果或 Krita 原生画笔手绘。
  - 除纱料等原本半透明的材质外，衣片本体与搭接端保持不透明实心、收口自然。
  - 摆放、层级、多深度分片与穿着时的袖口、领口结构相符。
- 需要重画的区域，按第一步流程用三色控制图重新生成；局部问题用 Krita 原生画笔/橡皮手绘修正，Python 脚本专用于配准、导入、拆层与导出。

## 要保护的

- 衣片归属：每层只含本衣片自己的内容，不画入人体，已拆开的前后衣片不合层。
- 纱料透明度和正常开口。
- 不画由其他部件投下的投影；衣料自身的明暗与褶皱可以保留。

## 结构变更

需要调整分层时，同步修改上游分层数据和当前工程，并在 clothing-raster-layering/step01/report.md 记录依据和结果。

## 交付

1. 每处修改都检查三个视图：单层、隐藏上层、整图。
2. 保存 KRA，重新打开，核对图层和像素没有变化。
3. 更新用于验收的 PNG 和 clothing-raster-layering/step01/report.md。
4. 把逐项处理结果、证据和重开检查写入 clothing-raster-layering/step01/repair-0{review_round}.md.tmp。第一行固定写“结论：已修复”，其后逐项写 review 每个问题的处理结果。只有必要输入缺失、损坏或工具故障导致无法继续时才返回 blocked，写明具体原因。
