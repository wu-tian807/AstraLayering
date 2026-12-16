# 头部九轴

制作角色的左右转头、抬头、低头和斜向动作，连同五官、耳朵与下颌一起调整。工作台可预览各步骤的模型，并编辑关键形。

> 可独立运行头部九轴至 Step09。主流程的 `--live` 自动接续仍未启用。旧版头部九轴任务可以通过仓库根目录的 `migrate-head-nine-axis.ts` 迁移后在工作台预览。

## 依赖与视频配置

九轴制作使用 Krita。只有 Step01 生成或接续下载参考视频时需要独立的视频服务。启动前会列出缺失的配置，重试时先校验再清理。续跑时三个方向都有非空 MP4，或只运行后续步骤，可以留空视频配置。

抽帧使用的 LGPL 静态 FFmpeg 在九轴启动时自动准备到 skill 目录下的 `data/ffmpeg/`，无需手动安装或配置。

在“管线配置 → 环境与模型”的“视频模型”和“视频服务”中配置，也可以编辑 skill 目录下的 `.env`：

```dotenv
video_provider=minimax
video_base_url=https://api.minimax.cn
video_api_key=<视频服务密钥>
nine_axis_view_video_model=MiniMax-H3
```

支持 MiniMax 官方（默认）、火山官方、OpenRouter 和 OpenAI 视频兼容服务（含 LiteLLM），模型可选预设或手动输入。切换服务时同步选择其支持的模型；旧兼容接口配置设置 `video_provider=openai`。配置示例与预设见[模型配置](../references/model-presets.md#九轴视频模型与服务)。生成 Step01 单轴视频时使用这些配置。

只制作到阴影时，按原流程配置 Krita 和绘图模型即可。

## 独立运行

本管线的先验位于 `knowledge/head-nine-axis/`，前端归为“头部九轴”。每个方向或轮次按 `agent.json` 声明的顺序加载提示词。Step05 每轮拼接本轮目标与左右或整头发共用要求。专用工具说明位于该目录的 `tools/`，步骤工具说明可再覆盖。自定义 knowledge 也须使用此目录结构，旧 `knowledge/nine-axis/` 不作回退。

```sh
pnpm nine-axis --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --from-step step01_video
```

当前原生流程依次执行 Step01 视频、Step02 选帧、Step03 脸部、Step04 快照交接、Step05 头发、Step06 头饰、Step07 独立歪头、Step08 头颈衔接与转面明暗、Step09 头部物理、Step10 面捕收尾。可用 `--step step03_angles/model`、`--step step04_mouse-mapping`、`--step step05_hair`、`--step step06_head-accessories`、`--step step07_head-roll`、`--step step08_jaw-line`、`--step step09_head-physics` 或 `--step step10_head-vtube` 单独运行。

Step03 的第四轮处理脸部斜角。Step05 继承 Step04，负责所有头发角度。步骤顺序、可写表和只读引用由 [headModels](../shared/nine-axis.ts) 声明。原生制作到 Step10 完成。`--live` 自动接续仍未开启。

独立 section 启动无状态，每次传入 knowledge，按需传入运行目录和 Krita 路径。总调度在 `run.json` 中保存本任务参数并传给 section，网页全局设置提供新任务默认值。

选帧 agent 使用 `extract_video_frame` 工具提取参考帧，工具负责调用管线自动准备的 FFmpeg。

## 制作流程

| 步骤 | 内容 |
| --- | --- |
| `step01_video` | 从上游 KRA 裁切正面特写，生成左转头、抬头和低头的参考视频 |
| `step02_frames` | 选择单轴参考帧 |
| `step03_angles` | 同一 agent 制作左右转头、抬头、低头及整个 `headXY` 二维参数表 |
| `step04_mouse-mapping` | 保留历史目录名，交付累计模型。工作台和工具可直接按参数预览 |
| `step05_hair` | 一份 KRA、一个会话。前四轮分区做左右，后三轮做整头发抬头、低头和四角 |
| `step06_head-accessories` | 根据已完成的脸发和佩戴点制作头饰，检查各角度的遮挡和投影 |
| `step07_head-roll` | 以颈部接点为轴，整头随 `ParamAngleZ` 独立旋转 |
| `step08_jaw-line` | 在 Krita 修正头颈衔接，分离整张脸的轮廓线与填色，保持线稿贴合脸缘，让下颌线头随转面进退。消线段由侧脸半影柔和接入颈部投影。睫毛投影随眼睑开合的调整归基础表情（facial-rig） |
| `step09_head-physics` | 制作头发和头饰的无源物理。观察日常面捕的连续画面，区分微转时的轻弹与自然减速后长发的外摆、折返和渐弱 |
| `step10_head-vtube` | 程序将 FaceAngleX/Y/Z 映射到 ParamAngleX/Y/Z，区间分别为 [-25,25]、[-18,20]、[-25,25]，平滑度为 15、15、30 |

素材沿用上游工程的尺寸、图层与投影关系。制作角度见 [angles.json](../knowledge/head-nine-axis/step01_video/references/angles.json)。

KRA 是画稿依据。`step01_video` 直接读取已完成的阴影 KRA，缺省使用组装 KRA。该步骤保存 `upper-body.png` 和 `crop.json`，记录源 KRA、裁框和脸部中轴，无需 Krita 或 FFmpeg。`step02_frames` 使用 FFmpeg 解帧，并复用同一裁框和中轴生成叠图。`step03_angles/model` 同样直接引用上游 KRA。单一会话依次制作左右转头、抬头、低头，再制作斜角及新增键对应的其他交点，并可微调整表。工作台从 `angle-progress.json` 显示各轮进度。各方向姿势保存在 `forms/head-xy.json`，由 `parameters.json` 中的二维 `headXY` 主绑定与 `deformers.json` 一起驱动。程序逐格检查非正面交点是否绑定形变，缺项会在同一会话中返修，最多两次。已完成的旧版模型可以直接沿用。制作与检查记录见本步 `notes.md`。

## 原生步骤的交接

[headModels](../shared/nine-axis.ts) 统一声明步骤先后、关键形归属、可选表与画稿。新增步骤按[累计模型快照](../shared/README.md#累计模型快照)接入。

| 步骤 | 本步模型与关键形 | 画稿 |
| --- | --- | --- |
| Step03 | 写入完整的 `deformers.json`、`parameters.json` 和本步的 `forms/head-xy.json` | 只读使用已完成的阴影工程，缺省用组装工程 |
| Step04 | 继承两张表。直接引用 Step03 的关键形 | 沿用 Step03 画稿，解析目录即可，无需启动 Krita 或 agent |
| Step05 | 继承 Step04 的模型表，新增 `hairXY` 绑定与本步的 `forms/hair-xy.json`。脸部仍指向 Step03 | 首次建立本步 `character-nine-axis.kra`，续跑保留已编辑画稿 |
| Step06 | 引用脸发关键形，新增 `accessoriesXY` 和 `forms/accessories-xy.json` | 制作前复制 Step05 画稿和对应的投影关系 |
| Step07 | 在头饰完成后的颈部接点增加外层旋转变形器、`headZ` 绑定和 `forms/head-z.json` | 共用 Step06 的 KRA 和 `shadows.json` |
| Step08 | 继承 XYZ，新增 `jawXY` 和 `forms/jaw-xy.json` | 复制 Step07 沿用的画稿和投影关系，在独立副本上处理头颈衔接 |
| Step09 | 引用 Step08 及之前的关键形，生成 `physics.json`、输出参数和 `forms/physics.json` | 沿用 Step08 画稿与投影关系 |
| Step10 | 继承姿势和物理，统一生成 `vtube.json`，按参数表读取输出端点 | 解析现有 KRA 目录，无需启动 Krita 或 agent |

Step09 使用独立的 `nine_axis_head_physics_agent_model`，在工作台「管线配置 → 环境与模型 → 头部物理制作」设置，也可在 skill 目录的 `.env` 中设置。例如单独试用 `gpt-6.3-astra-medium`，无需改动脸部或头发制作的模型。

```dotenv
nine_axis_head_physics_agent_model=gpt-6.3-astra-medium
```

[头发物理教程](../../../../tutorial/live2d-guidance/formal/头部九轴/03-头发九轴物理.md)中的重点是发根贴合、发身弧长与厚度、不同发绺的先后和回落时的连续性。独立制作从 Step08 当前画稿和三轴结果出发。旧版参数拟合仅用于显式运行迁移脚本。

Step09 的[原速样片](../knowledge/head-nine-axis/step09_head-physics/references/hair-motion.mp4)依次展示转头慢停、微转、左右换向和俯仰。参考的是相近转幅和速度下，额前与脸侧的行程、长发的展开与余摆。翘梢和软饰在样片中偏静。制作时根据当前角色的自由长度、材质和支撑关系判断各处的表现。样片随知识目录加载，独立于角色的姿势快照和视频生成步骤。

Step09 通过 edit_parameter 定义增量通道与绑定、edit_form 制作发片和头饰的局部网格。[edit_physics](../knowledge/shared/tools/edit_physics/description.md) 只编辑原生摆链。静态对照可隔离物理关键形，连续预览始终运行求解器。中断后保留已画的关键形和驱动，交付时检查本地通道均已连接。工作台和导出使用与模型同一步的原生表，切回 Step08 可对照无新增物理的头部运动。

Step07 由程序生成。`ParamAngleZ` 的 -30、0、30 分别对应 -15°、0°、15°。工作台允许用独立滑杆歪头，鼠标移动只驱动 X/Y。Z 归零时应与 Step06 的同一姿态完全重合。

Step08 检查头颈近景。由制作 agent 观察转头、俯仰和歪头叠加时的连续画面。对照独显颈层，检查上端既不露空也不从下颌两侧鼓出。补画保持颈圈和肩颈接点，新增脸部线稿和明暗随头运动。左右转头的半程和端点分别开关侧脸、颌底与颈影，合成后消线段不留亮带或硬边。最后一次编辑后需要重新观察。

Step06、Step08 各自持有 `character-nine-axis.kra`、`shadows.json` 和制作记录 `notes.md`。工具与 Studio 读取当前步骤的副本。续跑保留编辑，缺失已编辑的画稿或关系表时先恢复，避免用上游覆盖。头饰可以直接制作，也可用生图辅助提取，`nine_axis_head_accessories_image_model` 留空时继承全局选择。

上游已有 `physics.json` 时也逐步传递。每步的预览和导出读取自己的表，跨步引用始终相对任务根目录。旧 Step04 只有映射时，续跑补齐模型。早期原生 Step07 的本地脸部副本须与 Step03 一致，写回引用并重新读取通过后才删除重复文件。遇到冲突时保留成果并报告差异。单独重试映射会保留头发轮次和画稿。重试 Step03 模型会重置依赖它的原生 Step04 至 Step10。

## 旧版工程说明

以下两段仅供迁移旧任务时核对。

新增部件或 Warp 默认只有静止形；工具自动建立网格、计算默认范围、处理父级坐标反解，编辑某个方向时自动准备目标节点的插值关键形。agent 选择部件、承载关系和具体形变。静态子部件通过父级随动，不必重复九轴数据。阶段和编辑工具共用初始化：从当前形态取样、只补缺失键，保留继承的主关键形和局部修正；辅助修正只补当前交点。预览按实际部件和承载 Warp 判断可用方向，仅登记头发或头饰 UUID 不会解锁对应组合。

下颌线阶段建立本步可编辑 KRA，保存后将 `source.document` 切到这份工程，`source.geometryDocument` 保留原始单轴几何来源。`edit_nine_axis` 通过 UUID 绑定原生图层，素材由预览工具按需读取；面部阶段暂不开放修改 KRA。工作台与 `view_nine_axis` 共用 KRA 图层解析与内容缓存，KRA 保存后会刷新九轴贴图，即使 JSON 与旧导出 PNG 未变化。脸部单轴、斜角和下颌的制作预览只显示已注册的脸部层级；头发阶段 agent 的预览只显示已完成脸部、此前完成的发片及当前轮次，尚未制作的其他发片不参与判断。

预览可用 `frames:[{x:0,y:0},{x:-15,y:0},{x:-30,y:0}]` 直接输出同一 KRA／JSON 版本的多帧拼图；`only`／`hidden` 用于局部观察，不改变完整的累计模型。检查图与合成预览可输出 PNG，作者模型不引用素材 PNG。

## 头发九轴

Step05 复用 Step03 的脸部二维表和 Step04 的鼠标映射。头发使用同一组 X、Y 参数的最小值、默认值、最大值，正面沿用 rest。所有轮次共用一个工作画稿、一组形变器和一个会话。用 `edit_deformer` 建立层级，`fit_form` 拟合，`edit_form` 微调。所有写入都校验本轮权限和上游只读数据。

左右与上下轮次和 Step03 共用源轮廓提取、SVG 编辑、叠图、拟合与生图通道。头发生图设置为 `nine_axis_head_hair_image_model`，留空继承全局选择。透明目标图只作形变参考。按原视频和原画的遮挡顺序让下层发片伸入上层，检查额角到眼尾的覆盖、发冠接点和新露出发面的原色。斜角轮复用单轴，不提供生图和重建层级工具。

| 轮次 | 可写范围 | 参考与复核 |
| --- | --- | --- |
| front、side、back、remaining | Y=0 的 left、right 和本轮允许的绑定 | 按前发、侧发、后发、其余头发逐步加入。后发轮起可协调整体。用正面、左转帧与可用的原视频复核两侧端点和半程 |
| up、down | 整头发各自的单个姿势 | 依次复用 Step02 的 up.png、down.png。沿用左右轮的层级与绑定 |
| xy | 一轮完成 left-up、right-up、left-down、right-down | 对照已完成的脸耳和四个单轴，复核九宫格与斜角过渡，不另生成视频 |

每轮通过后记录 `hair-progress.json`。独立投影按投射者和接收面就绪情况加入。交付需要七轮、完整累计模型、KRA 和 `notes.md`。只缺外层完成标记时复核交付，保留已通过的轮次。

| 操作 | 头发步骤中的行为 |
| --- | --- |
| continue | 保留 KRA、模型、轮次和会话，从未通过轮次继续 |
| resume | 保留 KRA、模型和轮次，另开会话从未通过轮次继续 |
| retry | 清除头发步骤并沿用 Step03、Step04，从前发重新开始 |

### 已有工程

旧 `step07_hair` 的原生左右快照可直接查看和导出。续作时持有任务锁后迁入 `step05_hair`，保留画稿、会话、制作用表和已通过轮次。将 `hairX` 的左右内容原样放入 `hairXY`，旧四轮已完成就从 up 开始。新旧目录或会话冲突时停止并保留文件。只读预演不迁移。旧版 `hair.json` 与独立的 `step05_angle-xy` 不参与迁移。

历史工程中的 `step09_head-pitch` 和 `step10_head-angle-xy` 仍按原目录读取。新任务里，脸和头发在各自步骤完成二维姿势。头饰之后生成 Z 轴，随后完成头颈、物理和面捕收尾。

在“流程预览”中播放视频、查看选帧和模型。从九轴卡片的“打开九轴工作台”进入角色工作台，可使用控制点、鼠标跟随和 Z 轴快捷键预览，也可编辑和保存关键形。完成后通过制作页的“导出成果”保存模型、贴图、工程和说明。[工作台操作](../../../../web/README.md#九轴预览与编辑)

`--continue` 保留产物与会话，`--resume` 保留产物并换会话，`--retry` 重做所选步骤。重试 `step03_angles/model` 从左右转头轮重新开始。旧斜角视频和参考帧保留在原目录。

已产出的非空 MP4 直接沿用，继续时补齐缺失的视频；并发分支失败时，保留已成功的文件。模型和选帧按实际交付文件检查，缺失时在对应步骤处理。[更多恢复操作](../workflow/README.md#故障恢复)。

三个单轴参考视频共用提交、查询与下载逻辑。收到任务 ID 后写入各自的 `.job.json`。继续和恢复时，当前请求有匹配的任务 ID 就查询原任务，其余情况直接提交当前请求。短暂查询和下载故障最多追加两次读取重试。MP4 和汇总记录保存齐全后清除任务记录。
