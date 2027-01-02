# Live2D 蒙版与法线／深度

读取[组装稿](../character-assembly/README.md)，在 Krita 内制作投影与受影蒙版。可并行生成法线和深度贴图，供 Studio「光照」页调整灯位、对照原画。

## 单独运行本 section

先准备同名任务的组装成果及下表所需参考，停止同任务总调度，再从 skill 根目录运行。

```sh
pnpm shadow --name my-character --krita /path/to/krita --knowledge /path/to/knowledge
pnpm section normal-depth --name my-character --knowledge /path/to/knowledge
# 总入口可以让蒙版与贴图同时制作
pnpm start --name my-character --from shadow --to shadow --normal-depth
```

`--dir` 指定运行根目录；输入从 `<dir>/<name>` 的固定产物读取。总入口范围包含 `shadow` 时固定制作蒙版。贴图由 `--normal-depth` 开启，续跑时可用 `--no-normal-depth` 关闭。两个独立入口都需要 `--knowledge`。蒙版阶段还需要 `--krita`，可用 `krita`、`inspect_rig` 和 `edit_shadows`。私有 Krita 见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。`--dry-run` 检查输入与提示词，不写任务或调用模型。

| 阶段 | 输入 | 交付 |
| --- | --- | --- |
| `shadow` | 组装提交的 KRA / PNG、简化图、人物及已拆衣服的分组与遮挡表 | `character.kra`、`character.png`、`shadows.json`、`face-review.png` |
| `normal-depth` | 与蒙版相同的组装稿、简化图和结构文件 | `lighting/normal.png`、`lighting/depth.png` |

只制作随部件运动的投影，褶皱等固有明暗保留。用 simplified 判断实际投影范围，以组装图的位置和尺寸制作。优先复用分件绘制已经去掉投影的底色；残留旧影时仅局部补画新工程。蒙版直接在 Krita 绘制，完整面积一般远大于静帧可见投影，并包含充分运动延伸，按投影物运动设计形变、由受影面裁切；后续可独立修正阴影形状与相位，不强制同一 deformer；本工作流不制作动作关键形。

Krita 阴影采用隔离组和透明度继承，投影关系以保存后的图层 UUID 为准。重叠发束优先正常阴影色层，避免叠底重复压暗。KRA 是可编辑素材，`shadows.json` 是供后续绑定消费的关系，供后续头部九轴等步骤读取。

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)

画法与偏移后的覆盖余量由制作者看图判断。贴图交付前沿用组装原画的 alpha，检查原尺寸 PNG、透明度一致性和非透明区域的深度灰度。

法线和深度始终对齐组装稿。阴影完成后可以继续修改 `character.kra`，后启动的贴图流程仍从组装提交取图。

已生成但未完成验收的贴图也在同一个角色工作台查看。前端自动核对原尺寸、灰度深度和单位法线；选择法线／混合预览时显示“待视觉复核”。此操作只读，不写完成标记、正式交付或改变路线选择，不需要额外预览命令。正式交付优先。

角色工作台的“光照”页签可选择预设或手动调整。只加载投影蒙版的项目初始关闭“实时光照”，法线／深度与混合项目默认开启实时光照，打光需要有效法线。切换工作区会保留当前参数。[角色工作台操作](../../../../web/README.md#角色工作台)

角色原素材精度保持不变，PNG 无损输出。模型配置使用 `shadow_agent_model`；蒙版不启用生图工具。法线／深度生图设置 `shadow_maps_image_model`，省略复用既有默认生图服务。

正式蒙版方法：`tutorial/live2d-guidance/formal/09-clipped-cast-shadows.md`，依据真实 Milly 裙影／发影、PSD 与 moc3、官方裁切实现；一个来源允许联合裁切到多个受影 part。

教程依据：仓库 `tutorial/live2d-tutorial-text/8.下半身的拆分与制作.txt`、`14.透明，阴影，高光的拆分方式.txt`，正式方法 `tutorial/live2d-guidance/formal/01-lighting-and-depth.md` 和 `08-part-surface-completion.md`。制作要求由短提示词和随任务复制的参考文件共同提供，独立安装不依赖外部教程目录。

## 制作参考与原生检查

制作会话提供[裙影示意](../knowledge/shadow/step01_mask/references/skirt.png)和[发影示意](../knowledge/shadow/step01_mask/references/hair.png)。图层、蒙版和透明度继承直接从当前画稿读取。

[edit_shadows](../knowledge/shared/tools/edit_shadows/description.md) 在任务根目录维护 `shadows.json`。v3 以影层 UUID 为键，只记录投射来源和实际受影层的 UUID。多个接收面可共用一个裁切组，受影层可以是其中一部分。裁切底层、透明度继承及混合方式直接取自 KRA。旧表可继续读取，编辑时转为精简格式。动作由模型关键形表达。

[投影校验](../shared/projection-validation.ts) 以已保存的 `character.kra` 为准。`edit_shadows` 保存候选表前、蒙版轮末、建模验收与 Cubism 导出读取关系表时共用 `validateProjectionLayers`。每个影层只能登记一次，投射层和受影层须真实存在。影层是隔离组中开启透明度继承的绘画层。所有受影层须归属影层下方的同一裁切底层。同组内影层下方不能混入其他可见的 alpha 来源。无投影时允许提交空的 `shadows` 数组。

[蒙版交付](delivery.ts) 还对照组装稿检查原有图层的 UUID 和类型、原蒙版归属与状态、画布尺寸以及 KRA 合成与导出 PNG 的像素一致性。轮末 `validators` 读取正式画稿与关系表，`check` 核对必交文件和本轮画稿保存情况。两类问题共用最多两次返修，工具错误不占次数。

若在 `saving` 时中断且尚未写入任务提交，恢复会重验正式文件。画稿或关系表不合格时停止发布，修正后只补交，不重新派发画师。见[裁切与蒙版测试](tests/structure.test.ts)及[恢复与导出测试](tests/workflow.test.ts)。

工作台展示合成图、头脸对照、KRA、跟随与裁切关系和绘制报告。运动中的裁切效果可在模型预览中观察。
