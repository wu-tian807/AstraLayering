# 制作 Live2D 投影蒙版

## 输入

均只读：
- 制作参考：工作区 references/ 中的 inputs.json、production.md、skirt.png、hair.png。
- 已组装、分层的角色 KRA：{uri:character-assembly/step01/character.kra}。
- 对应原尺寸合成 PNG（几何配准基准）：{uri:character-assembly/step01/character-assembled.png}。
- simplified 参考（投影的样子以它为准）：{uri:part-layering/references/simplified-subject.png}。
- part 分组与遮挡顺序：{uri:part-layering/groups.json}、{uri:part-layering/occlusion.json}；穿衣时另有 {uri:clothing-part-layering/groups.json}、{uri:clothing-part-layering/occlusion.json}。人物 ID 记为 character:<原 part ID>，衣服 ID 记为 clothing:<原 part ID>。

## 目标

上游分层与组装只保留了各部件自身的固有明暗；凡依赖部件相对位置的投影与跨关节交界暗面都留到本步，做成独立、可随动的影层，让合成结果与 simplified 参考一致。

- 对照组装结果与 simplified 参考，补回参考里可见但底图尚未承载的跨部件投影与关节交界暗面，常见有：
  - 头脸与头发：刘海/侧发投到额头与脸颊、上眼睑投到眼白与虹膜上部、头饰或前发投到头发、前长发投到身体与衣身、下巴投到脖子；
  - 衣装投到身体与下层衣片：肩带/领口/肩部荷叶边投到颈肩与上臂、短袖/袖口投到手臂、衣身/腰带投到躯干或下层衣片、裙子/裙摆投到大腿；
  - 关节与接触交界：腋下/肩部与躯干交界、肘窝、手掌虎口与指间、髋胯与大腿交界；
  以参考里实际观察到的为准，不限于这些。
- 每处影层的形状、范围、颜色、深浅与边缘软硬都和参考一致；跨关节暗面画成一整片柔和过渡的影层，不在接缝处劈开。
- 影层压在接收面上，让接收面自身的线稿、固有明暗、高光和材质透出来，多处影层叠合后的深浅也与参考一致。底图上已有的部件自身固有明暗保持原样，不必叠加或去底抵消。
- 影层完整并留足运动余量（含被遮挡区与裁切外延展）。影层跟随导致该影产生的运动来源（如眼部投影跟上眼睑、衣/发投影跟对应衣片或发束、关节交界影跟覆盖侧或带动关节运动的一侧），每个运动来源单独一层。

## 要保护的

- 影子是画出来的：用 Krita 画笔一笔一笔画，边缘的软硬和过渡靠笔触画出。
- 部件自身的明暗、材质、线稿与高光保持原样。图层深度序号只表示叠放顺序，不代表投影距离。
- 保持原分辨率、透明背景和原部件可编辑性，输入只读。移动接收层后检查原蒙版子节点，保留 UUID、归属和启用状态。

## 流程

1. 看参考：整图和 simplified 参考并排，再放大逐区看，列出每处投影的投影部件、接收面、形状、深浅和边缘。
2. 建影层：打开本步已准备的工程 {uri:shadow/step01_mask/character.kra}，为每处投影在接收面的隔离组中新建影层，用原生透明度继承裁到接收面，混合方式让底层透出（例如正片叠底）；base 下方不混入其他实色层。
3. 画：在影层上用 Krita 画笔画出投影，柔和的地方用软笔刷画出过渡。
4. 对照：合成后和参考并排看，再放大看每处投影的形状、深浅、边缘，以及线稿是否透出；不对就回到第 3 步改。
5. 检查：保存 KRA、导出一致 PNG，按真实 part／UUID、裁切 base、颜色与相对偏移写 shadows.json v2（follow 只表示运动来源，本步骤不制作 deformer／光向关键形），调用 inspect_shadow_mask。它返回的 problems 全部修好后再调用，直到没有 problems；结果在 {uri:shadow/step01_mask/inspection.json} 与 {uri:shadow/step01_mask/inspection}/。

## 交付

全部保存在 {uri:shadow/step01_mask}/，不修改上游，也不操作另一阴影分支：
- {uri:shadow/step01_mask/character.kra}、character-shadowed.png、shadows.json。
- face-review.png：并排展示原组装、去影和最终结果的头脸原尺寸裁切及细发偏移，不缩小裁切。
- report.md：每处投影的投影部件、接收面、颜色与深浅依据和余量；参考里有而没有做的投影写明原因。

交付齐全并完成以上检查后返回 completed；只有必要输入缺失、损坏或工具故障导致无法继续时返回 blocked，写明具体路径或错误、恢复尝试和已保存进度。
