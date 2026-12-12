# 头部九轴

制作角色的左右转头、抬头、低头和斜向动作，连同五官、耳朵与下颌一起调整。工作台可预览各步骤的模型，并编辑关键形。

> **暂不可用提示**：Studio 与底层变形内核已切换至 Cubism Core 原生 5 文件原语格式，头部九轴生产流程正在迁移中，`--live` 自动接续当前已暂时禁用。已有旧版头部九轴任务请使用仓库根目录的 `migrate-head-nine-axis.ts` 批量迁移至新版原生原语格式后在工作台预览。

## 依赖与视频配置

九轴需要 **Krita 和首帧图生视频服务**。抽帧使用的 LGPL 静态 FFmpeg 在九轴启动时自动准备到 skill 目录下的 `data/ffmpeg/`，无需手动安装或配置。

在“管线配置 → 环境与模型”的“视频模型”和“视频服务”中配置，也可以编辑 skill 目录下的 `.env`：

```dotenv
video_provider=volcengine
video_base_url=https://video.example.com/v1
video_api_key=<视频服务密钥>
nine_axis_view_video_model=doubao-seedance-2-5-260628
```

支持火山官方（默认）、OpenRouter、MiniMax 官方和 OpenAI 视频兼容服务（含 LiteLLM），模型可选预设或手动输入。切换服务时同步选择其支持的模型；旧兼容接口配置设置 `video_provider=openai`。配置示例与预设见[模型配置](../references/model-presets.md#九轴视频模型与服务)。生成 Step01 单轴视频时使用这些配置。

只制作到阴影时，按原流程配置 Krita 和绘图模型即可。

## 独立运行

本管线的先验位于 `knowledge/head-nine-axis/`，前端归为“头部九轴”。每个方向或轮次按 `agent.json` 声明的顺序加载提示词。Step07 每轮拼接本轮目标与共用的左右转头要求。专用工具说明位于该目录的 `tools/`，步骤工具说明可再覆盖。自定义 knowledge 也须使用此目录结构，旧 `knowledge/nine-axis/` 不作回退。

```sh
pnpm nine-axis --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --from-step step01_video
```

当前原生流程执行 `step01_video` 至 `step04_mouse-mapping`，随后执行 `step07_hair`。可用 `--step step03_angles/model`、`--step step04_mouse-mapping` 或 `--step step07_hair` 单独运行。下颌与颈部仍属于旧流程。头发从 Step04 的累计快照接续。头饰、头发上下和斜角等后续阶段正在迁移，`--live` 暂不可用。

独立 section 启动无状态，每次传入 knowledge，按需传入运行目录和 Krita 路径。总调度在 `run.json` 中保存本任务参数并传给 section，网页全局设置提供新任务默认值。

选帧 agent 使用 `extract_video_frame` 工具提取参考帧，工具负责调用管线自动准备的 FFmpeg。

## 制作流程

| 步骤 | 内容 |
| --- | --- |
| `step01_video` | 从上游 KRA 裁切正面特写，生成左转头、抬头和低头的参考视频 |
| `step02_frames` | 选择单轴参考帧 |
| `step03_angles` | 同一 agent 制作左右转头、抬头、低头及整个 `headXY` 二维参数表 |
| `step04_mouse-mapping` | 程序按头部模型参数范围将 `MousePositionX/Y` 全幅绑定到 `ParamAngleX/Y`，生成 `vtube.json` 并交付累计模型 |
| `step06_jaw-line` | 处理下颌与脖子的连接，交付 UUID 模型、KRA 和合成预览 |
| `step07_hair` | left＋right，Y=0；同一 KRA、同一持续会话，按操作依次制作前发、侧发、后发、其余头发与整体协调 |
| `step08_head-accessories` | 基于已完成脸发制作 head_accessories 的 left＋right，Y=0；检查完整组合遮挡和关联投影 |
| `step09_head-pitch` | 继承完整左右成果；up／down 两个独立分支并发制作整个头部，程序合并上下 |
| `step10_head-angle-xy` | 继承完整左右、上下；一个新会话统一协调脸、头发、头饰与投影的四角 |
| `step11_head-roll` | 程序生成 ±15° 的头部 Z 轴倾斜，并写入 `secondaryCoupling.headXYToZ` |
| `step12_head-physics` | 制作头发和悬垂挂饰的被动随动 |
| `step13_head-coupling` | 配置头部 X/Y → Z 次级联动 |

素材沿用上游工程的尺寸、图层与投影关系。制作角度见 [angles.json](../knowledge/head-nine-axis/step01_video/references/angles.json)。

KRA 是画稿依据。`step01_video` 直接读取已完成的阴影 KRA，缺省使用组装 KRA。该步骤保存 `upper-body.png` 和 `crop.json`，记录源 KRA、裁框和脸部中轴，无需 Krita 或 FFmpeg。`step02_frames` 使用 FFmpeg 解帧，并复用同一裁框和中轴生成叠图。`step03_angles/model` 同样直接引用上游 KRA。单一会话依次制作左右转头、抬头、低头，再制作斜角及新增键对应的其他交点，并可微调整表。工作台从 `angle-progress.json` 显示各轮进度。各方向姿势保存在 `forms/head-xy.json`，由 `parameters.json` 中的二维 `headXY` 主绑定与 `deformers.json` 一起驱动。程序逐格检查非正面交点是否绑定形变，缺项会在同一会话中返修，最多两次。已完成的旧版模型可以直接沿用。制作与检查记录见本步 `notes.md`。

## 原生步骤的交接

[headModels](../shared/nine-axis.ts) 统一声明步骤先后、关键形归属、可选表与画稿。新增步骤按[累计模型快照](../shared/README.md#累计模型快照)接入。

| 步骤 | 本步模型与关键形 | 画稿 |
| --- | --- | --- |
| Step03 | 写入完整的 `deformers.json`、`parameters.json` 和本步的 `forms/head-xy.json` | 只读使用已完成的阴影工程，缺省用组装工程 |
| Step04 | 继承两张表，程序按参数范围生成 `vtube.json`。直接引用 Step03 的关键形 | 沿用 Step03 画稿，解析目录即可，无需启动 Krita 或 agent |
| Step07 | 继承 Step04 的三张表，新增 `hairX` 绑定与本步的 `forms/hair-x.json`。脸部仍指向 Step03 | 首次建立本步 `character-nine-axis.kra`，续跑保留已编辑画稿 |

上游已有 `physics.json` 时也逐步传递。每步的预览和导出读取自己的表，跨步引用始终相对任务根目录。旧 Step04 只有映射时，续跑补齐模型。早期原生 Step07 的本地脸部副本须与 Step03 一致，写回引用并重新读取通过后才删除重复文件。遇到冲突时保留成果并报告差异。单独重试映射会保留头发轮次和画稿。重试 Step03 模型会重置依赖它的原生 Step04 和 Step07。

## 旧版工程说明

以下两段仅供迁移旧任务时核对。

新增部件或 Warp 默认只有静止形；工具自动建立网格、计算默认范围、处理父级坐标反解，编辑某个方向时自动准备目标节点的插值关键形。agent 选择部件、承载关系和具体形变。静态子部件通过父级随动，不必重复九轴数据。阶段和编辑工具共用初始化：从当前形态取样、只补缺失键，保留继承的主关键形和局部修正；辅助修正只补当前交点。预览按实际部件和承载 Warp 判断可用方向，仅登记头发或头饰 UUID 不会解锁对应组合。

下颌线阶段建立本步可编辑 KRA，保存后将 `source.document` 切到这份工程，`source.geometryDocument` 保留原始单轴几何来源。`edit_nine_axis` 通过 UUID 绑定原生图层，素材由预览工具按需读取；面部阶段暂不开放修改 KRA。工作台与 `view_nine_axis` 共用 KRA 图层解析与内容缓存，KRA 保存后会刷新九轴贴图，即使 JSON 与旧导出 PNG 未变化。脸部单轴、斜角和下颌的制作预览只显示已注册的脸部层级；头发阶段 agent 的预览只显示已完成脸部、此前完成的发片及当前轮次，尚未制作的其他发片不参与判断。

预览可用 `frames:[{x:0,y:0},{x:-15,y:0},{x:-30,y:0}]` 直接输出同一 KRA／JSON 版本的多帧拼图；`only`／`hidden` 用于局部观察，不改变完整的累计模型。检查图与合成预览可输出 PNG，作者模型不引用素材 PNG。

## 头发左右转头

`step07_hair` 读取已完成的 Step04 原生快照和左转参考帧，从源 KRA 建立一份本步工作画稿。累计模型继承脸部二维形变，并在现有 `ParamAngleX` 上增添独立的 `hair-x` 关键形。发片按实际 UUID 挂载本步 Warp，上游头部关键形完整保留。预览读取本步继承的鼠标映射。工作台和流程预览从已绑定的形变辨认就绪发片，脸发组合固定 Y=0，独显脸仍支持完整九轴。

四轮按前发、侧发、后发、其余头发依次执行，共用同一份 KRA 和会话。侧发轮开始时保留前发，后发轮起可协调整体头发。独立投影按实际投射者和接收部件的就绪情况接入。程序检查当前及已通过轮次的可见发片左右形变，保护范围外的原生形变和脸部绑定。每轮沿用 `checkedTurn` 的两次交付返修，通过后才写入 `hair-progress.json`。

| 操作 | 头发步骤中的行为 |
| --- | --- |
| continue | 保留 KRA、模型、轮次和会话，从未通过轮次继续 |
| resume | 保留 KRA、模型和轮次，另开会话从未通过轮次继续 |
| retry | 清除头发步骤并沿用 Step03、Step04，从前发重新开始 |

旧版完成产物仍可读取。原生步骤完成需要四轮进度、累计快照、工作 KRA 和制作说明。全部轮次通过后若只缺外层完成标记，继续时补标记。

## 后续旧版步骤

头发全部轮次通过后，`step08_head-accessories` 使用独立的通用 step 会话和一份工作 KRA，从头发实际来源继承累计模型；不复用头发的制作 thread，也不新增模型配置项。agent 在 Krita 确认真实饰品、UUID、拆分与投影，再描边和显式注册，通过 edit 制作左右，不提供 fit。作者为 `accessories.json`；原生部件的 `partId` 属于 `head_accessories/`，level=accessory，节点 ID 可独立命名。已完成脸和头发的画稿、绑定、形变及相对顺序保护。预览包括已完成脸发和已注册饰品，未注册静态饰品不混入。

最终可见组合决定遮挡区域的质量要求：持续被挡住的区域保证覆盖余量，转头新露出的边缘和接触点仍需检查，不为裸头预览强制重画不可见顶弧。关联独立投影使用已注册的真实 caster/receiver 与动态 clip；未制作的身体或衣物依赖记录待接入，不越界新增。没有饰品时核对并记录后可完成。

饰品根据真实固定关系随头部或最新发片运动，可使用已有承载 Warp；同一饰物的前后画层和投影保持统一姿态，避免独立补偿拉扯本体或重复随动。自检同时查看独显的本体形态与最终组合的接触、遮挡，区分透视变化与额外弯曲、扭转或惯性摆动。

该步骤沿用通用 continue／resume／retry 和两次交付修正，不另设分轮进度。头发全部轮次完成后自动派发头饰，单独请求头饰也会检查上游完整性。Web 流程展示完整步骤，左右头发卡片显示四轮进度，头饰和头部上下为后续步骤。工程预览与九轴工作台按最新累计模型的 source.document 选 KRA。

### 完整头部上下

`step09_head-pitch` 从已完成的 `step08_head-accessories` 累计模型和实际 KRA 开始。沿用现有 up／down 视频、关键帧及 `nine_axis_head_agent_model` 共用模型配置，不新增配置字段。up 与 down 使用独立 session、作者文件和完成标记，复用单轴的 `runAxisGroups` 并发流程；每个 agent 一次协调完整头部，不再分前发、侧发、后发轮次。

本阶段只制作形变，直接引用最新 KRA，不复制或修改画稿。程序按原生父级关系准备相同的静止承载；脸底、下颌、双耳与五官只读继承 step03／step05／step06；agent 仅编辑头发、头饰和关联投影的本方向 Y 关键形，保留正面、左右、另一方向和既有四角数据，脖子、身体固定。两边保留同一套层级和绑定，合并时直接汇入各自半轴的精确关键形，并为新承载未使用的半轴补齐静止形，不重采样，也不重复应用上游形变。

continue 保留分支产物和 thread，resume 为未完成分支换 thread。对 `step09_head-pitch/up` 或 `down` retry 只重做所选方向，并清理父级合并产物；父级 retry 保留已通过的方向，续做未完成方向并重新合并。每个 agent 沿用首次加最多两次交付修正，另一方向失败不清除已通过的成果。单独制作一个方向时，父级保持未完成。

分支预览显示完整脸发饰品组合，允许本方向上下和已完成左右；端点与中间过程均需对照 edge 和原色。两个分支都通过且合并完成后，工作台与最新画面使用父级累计模型。脸、头发、头饰三个组合各自按有效单轴判断：左右、上下齐备即可预览 X＋Y 叠加的斜角，后续斜角制作在此基础上修正；预览继续遵守曲线禁区。步骤卡片沿用现有并发子项展示与恢复入口。

### 完整头部斜角

`step10_head-angle-xy` 从 step09 的合并模型和其声明的最新 KRA 开始。使用一个新的通用 step session，一次完成左上、左下、右上、右下；模型沿用 `nine_axis_head_agent_model`。工具读取保存的 KRA，不另存画稿副本。

程序仅按头发、头饰及关联投影叶节点的原有父级准备静止修正承载，脸底、下颌、双耳与五官只读继承上游。`head-xy.json` 只编辑这些承载的 XY 关键形及中间组合；原有网格、正面、左右、上下、绑定、顺序和脖子身体保持不变。左上、左下对照已有关键帧和视频；右侧沿用本侧的形变与不对称结构制作，不对整个头部自动镜像。检查 edge、原色、投影及连续运动后交付 `head-xy.json`、累计 `deformers.json`、`source.json` 和 `notes.md`。

continue 保留本步产物和 thread，resume 保留产物并换新 thread，retry 仅清理本步后重做，保留所有上游。交付检查沿用首次加最多两次修正。工作台和最新画面可读取本步保存的累计草稿；这一步细化已有斜角，不改变单轴齐备即解锁组合预览及曲线禁区的规则。

### 头部 Z 轴

`step11_head-roll` 从完整头部四角的 `deformers.json` 生成累计模型，并引用同一份 KRA。整头可绕固定颈部接点倾斜 ±15°，沿用已有 X/Y 形变与投影裁切。抬头的头颈落位由选帧叠图和显式配准决定。程序同时保存 `secondaryCoupling.headXYToZ`（默认 `0.9`），工作台可在 Z 滑杆下切换 X/Y 对 Z 的次级联动。联动在斜向中段加强，默认增益在四角产生 ±13.5° 倾斜，单独转头或抬头时倾斜贡献为零。重试四角时一并清理其派生的 Z 轴和物理交付。

### 头部物理

`step12_head-physics` 读取已经完成的 Z 轴模型。交付 `physics.json`、`notes.md` 和程序写入的 `source.json`。九轴 X/Y、物理变形、整头 Z 旋转依次求值。运行物理步骤只需读取斜角交付时生成的原生 Studio 材质缓存。旧任务或清理过缓存的任务可先在角色工作台打开已完成的九轴模型，让工作台生成当前 KRA 版本的材质。

单步可以用 `--from-step step12_head-physics` 运行。continue 复用草稿和会话，resume 保留草稿并开启新会话，retry 清理本步后重新制作。

在“流程预览”中播放视频、查看选帧和模型。从九轴卡片的“打开九轴工作台”进入角色工作台，可使用控制点、鼠标跟随和 Z 轴快捷键预览，也可编辑和保存关键形。完成后通过制作页的“导出成果”保存模型、贴图、工程和说明。[工作台操作](../../../../web/README.md#九轴预览与编辑)

`--continue` 保留产物与会话，`--resume` 保留产物并换会话，`--retry` 重做所选步骤。重试 `step03_angles/model` 从左右转头轮重新开始。旧斜角视频和参考帧保留在原目录。

已产出的非空 MP4 直接沿用，继续时补齐缺失的视频；并发分支失败时，保留已成功的文件。模型和选帧按实际交付文件检查，缺失时在对应步骤处理。[更多恢复操作](../workflow/README.md#故障恢复)。

五段视频共用提交、查询与下载逻辑。收到任务 ID 后写入各自的 `.job.json`。继续和恢复时，当前请求有匹配的任务 ID 就查询原任务，其余情况直接提交当前请求。短暂查询和下载故障最多追加两次读取重试。MP4 和汇总记录保存齐全后清除任务记录。
