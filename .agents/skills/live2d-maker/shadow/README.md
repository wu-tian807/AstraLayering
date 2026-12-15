# Live2D 蒙版与法线／深度

## 单独运行本 section

先准备同名任务的组装成果及下表所需参考，停止同任务总调度，再从 skill 根目录运行。

```sh
pnpm shadow --name jianma --krita /path/to/krita --knowledge /path/to/knowledge
pnpm section normal-depth --name jianma --knowledge /path/to/knowledge
# 总入口可以让蒙版与贴图同时制作
pnpm start --name jianma --from shadow --to shadow --normal-depth
```

`--dir` 指定运行根目录；输入从 `<dir>/<name>` 的固定产物读取。总入口范围包含 `shadow` 时固定制作蒙版。贴图由 `--normal-depth` 开启，续跑时可用 `--no-normal-depth` 关闭。两个独立入口都需要 `--knowledge`。蒙版阶段还需要 `--krita`，并使用 `krita` 和 `inspect_rig` 工具。私有 Krita 见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。`--dry-run` 检查输入与提示词，不写任务或调用模型。

| 阶段 | 输入 | 交付 |
| --- | --- | --- |
| `shadow` | 组装 KRA / PNG、simplified、人物与衣服分组和遮挡顺序 | `shadow/step01_mask/character-shadowed.kra`、同名 PNG、`shadows.json`、`face-review.png`、`report.md` |
| `normal-depth` | 组装 KRA / PNG、simplified | 生成 `normal-depth/step01_normal-depth/normal.png`、`depth.png`、`report.md`；验收后发布贴图至 `lighting/` |

只制作随部件运动的投影，褶皱等固有明暗保留。用 simplified 判断实际投影范围，以组装图的位置和尺寸制作。优先复用分件绘制已经去掉投影的底色；残留旧影时仅局部补画新工程。蒙版直接在 Krita 绘制，完整面积一般远大于静帧可见投影，并包含充分运动延伸，按投影物运动设计形变、由受影面裁切；后续可独立修正阴影形状与相位，不强制同一 deformer；本工作流不制作动作关键形。

Krita 阴影采用隔离组和透明度继承，JSON 保存真实 part ID 与最终图层 UUID、跟随／裁切关系。重叠发束优先正常阴影色层，避免叠底重复压暗。KRA 是可编辑素材，`shadows.json` 是供后续绑定消费的关系，供后续头部九轴等步骤读取。

复用现有 raster runner 的模型调用、日志、thread 与完成标记。两个阶段共享已完成的 character-assembly，各自保存完成标记和会话。需要重做时，按各自的 section 和步骤重试。

检查原尺寸、KRA 合成与 PNG 一致、真实图层与 part 引用、原生裁切和模式；地图检查原尺寸、深度灰度、原画 alpha。通过 `inspect_rig` 核对已保存工程的图层、蒙版和透明度继承。画法与偏移后的覆盖余量由 agent 看图判断。

交付检查通过后，各阶段发布自己的来源记录。法线和深度阶段同时发布光照贴图。发布成功后写入步骤完成标记。发布中断时，继续使用已验收的产物补发。两套产物都与当前组装匹配时，角色工作台可预览蒙版 KRA 和贴图的混合效果。工作台分别核对两个阶段的 `source.json`，预览设置独立于制作参数。源输入变化时暂停旧结果，等待对应模式续跑生成。

已生成但未完成验收的贴图也在同一个角色工作台查看。前端自动核对原尺寸、灰度深度和单位法线；选择法线／混合预览时显示“待视觉复核”。此操作只读，不写完成标记、正式交付或改变路线选择，不需要额外预览命令。正式交付优先。

角色工作台的“光照”页签可选择预设或手动调整。只加载投影蒙版的项目初始关闭“实时光照”，法线／深度与混合项目默认开启实时光照，打光需要有效法线。切换工作区会保留当前参数。[角色工作台操作](../../../../web/README.md#角色工作台)

角色原素材精度保持不变，PNG 无损输出。模型配置使用 `shadow_agent_model`；蒙版不启用生图工具。法线／深度生图设置 `shadow_maps_image_model`，省略复用既有默认生图服务。

正式蒙版方法：`tutorial/live2d-guidance/formal/09-clipped-cast-shadows.md`，依据真实 Milly 裙影／发影、PSD 与 moc3、官方裁切实现；一个来源允许联合裁切到多个受影 part。

教程依据：仓库 `tutorial/live2d-tutorial-text/8.下半身的拆分与制作.txt`、`14.透明，阴影，高光的拆分方式.txt`，正式方法 `tutorial/live2d-guidance/formal/01-lighting-and-depth.md` 和 `08-part-surface-completion.md`。制作要求由短提示词和随任务复制的参考文件共同提供，独立安装不依赖外部教程目录。

## 制作参考与原生检查

开工前在 `step01_mask/workspace/references/` 生成 `inputs.json`：真实 part、单深度／多深度区域、KRA UUID 和明确的名称归属。未匹配的层仍需查看像素确认。随后把 [制作格式](../knowledge/shadow/step01_mask/references/production.md)、[裙影示意](../knowledge/shadow/step01_mask/references/skirt.png) 与 [发影示意](../knowledge/shadow/step01_mask/references/hair.png) 复制到同一目录。两图是依据原模型结构绘制的原创示意，不再分发模型原画。

保存工程后，用 `inspect_rig` 查询 KRA 图层、蒙版和透明度继承关系。结合原尺寸头脸对照与合成图检查边缘、覆盖余量和透明背景。结构校验读取真实 KRA 与交付表，视觉判断由制作者完成。

工作台展示合成图、头脸对照、KRA、跟随与裁切关系和绘制报告。运动中的裁切效果可在模型预览中观察。
