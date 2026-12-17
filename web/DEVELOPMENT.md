# 工作台开发说明

用户操作见 [README.md](README.md)。本页维护接口、文件约定与部署方式。

## 设置与任务参数

| 保存位置 | 内容 |
| --- | --- |
| `.web/settings.json` | 新任务默认运行目录、Krita、knowledge |
| `<任务>/run.json` | 本任务的总调度参数和 section 状态 |
| skill 根目录 `.env` | 模型、服务连接与运行环境 |
| 浏览器 localStorage | 所选任务、角色工作台基准目录与展开状态 |
| `<任务>/.web-project.json` | 任务显示名称 |

全局设置提供新任务默认值。已有任务通过“执行参数”修改自己的配置；总调度持久化这些参数，每次启动 section 时传入。独立 section 每次显式接收运行目录、knowledge 与所需软件路径。

Krita 使用独立选择与扫描组件。扫描先检查 PATH 和常见安装位置，再遍历目录，实时显示进度和结果，可停止并重新扫描。自动扫描跳过隐藏目录与系统虚拟目录，手动浏览可选择实际安装文件。九轴所需 FFmpeg 由管线自动准备，无需在全局设置中配置。

## API

| 接口 | 用途与参数 |
| --- | --- |
| `POST /api/task-options` | `{name, ...修改字段}`，保存本任务执行参数 |
| `POST /api/task-action` | `{name, dir, action, section?}`，继续、恢复或重试；省略 section 时处理任务范围 |
| `GET /api/export` | `dir` 为当前工作台追踪目录，`name` 为任务名。成功返回 `application/zip` 下载。追踪目录已切换时返回 `409`，任务未完成、运行中或缺少正式交付时返回 `400`，错误形状为 `{error}`。 |
| `GET /api/config/environment` | 读取配置和 revision，敏感值隐藏 |
| `POST /api/config/environment/preview` | `{revision, changes}`，预览生效配置 |
| `POST /api/config/environment` | `{revision, changes}`，保存配置；版本冲突返回 409 |
| `GET /api/studio/project` | `folder`，读取角色项目描述 |
| `GET /studio-artifact` | `folder`、`path`，读取项目约定中的工程与贴图 |
| `GET /api/version`、`GET /healthz` | 版本与服务状态 |

任务操作在任务锁内执行。单个步骤由 CLI 的 `--section` 和 `--step` 选择，task-action 接口支持 section 级选择。

环境保存仅更新提交的字段，保留已有密钥、未知配置和注释；写入使用私有临时文件并原子替换。配置在下一次启动或续跑时读取，运行中的请求使用已绑定的启动值。

## 产物与状态

网页把执行状态和已保存产物分开展示，标记规则在 `execution-state.js`：

| 观察结果 | 显示 |
| --- | --- |
| `.completed` | 已完成；标记是该步骤完成状态的来源 |
| 当前步骤有活动 agent 调用 | 进行中；正在重试等待时为限流等待 |
| `.running` 且有部分产物、但没有当前调用 | 已有产物 |
| `.running`，执行器已退出 | 已中断或执行失败 |
| 无标记 | 待执行；已有文件仍可预览，但不代替完成标记 |

容器先显示进行中、限流等待、失败、中断或待续跑；全部完成或显式跳过才显示已完成，部分完成显示已有产物。实际步骤自己的 `.completed` 不受子步骤或前置步骤的汇总影响。
人物与衣服分块共享任务的 `--jobs` 名额。不同根组可并发绘制，工作台用共享的 `layerTaskName` 分别匹配每个批次在本次执行中的最新请求。整层请求覆盖同层同阶段，按父组分批的轮廓请求只覆盖该父组的直属节点。两者都只更新带 `.running` 的节点。排队等待名额时还没有请求，其他根组的进度不会覆盖本组的执行、限流或失败状态。所有节点交付后，合成预览由程序直接执行，在管线活跃且有合成步骤的 `.running` 标记时显示进行中。

部件树的父节点汇总整条分支。子部件进行中或限流等待时，折叠的父节点也显示对应状态。仍有后代待执行时，已交付自身两步的父组显示已有产物。展开详情单独显示所选节点自身的轮廓和直属拆分状态。

图片、报告和审核结果独立展示；缺失过程图不会覆盖成功状态。网页不因文件缺失或上游内容变化另造完成判定。导出须保留 `.completed`；恢复研究任务时也须带回原阶段产物和标记。

以下路径相对 `<运行目录>/<任务名>/`，角色项目契约集中在 [studio-artifacts.ts](../.agents/skills/live2d-maker/shared/studio-artifacts.ts)：

| 用途 | 路径 |
| --- | --- |
| 组装工程与原画 | `character-assembly/step01/character-assembled.kra`、`.png` |
| 法线与深度 | `lighting/normal.png`、`lighting/depth.png` |
| 阴影蒙版 | `shadow/step01_mask` |
| 法线和深度贴图 | `normal-depth/step01_normal-depth` |
| 头部单轴视频及裁切 | `nine-axis/step01_video/{left,up,down}.mp4`、`upper-body.png`、`crop.json` |
| 九轴单轴参考帧 | `nine-axis/step02_frames/{left,up,down}.png`、`views.json` |
| 九轴二维模型 | `nine-axis/step03_angles/model/{deformers.json,parameters.json,forms/head-xy.json,angle-progress.json,notes.md}` |
| 旧版九轴斜角视频与选帧 | `nine-axis/step03_angles/video/{left-up,left-down}.mp4`、`nine-axis/step04_frames/{left-up,left-down}.png` |
| 旧版九轴斜角 | `nine-axis/step05_angle-xy/deformers.json` |
| 九轴头发交付及分轮进度 | `nine-axis/step04_hair/{deformers.json,parameters.json,forms/hair-xy.json,character-nine-axis.kra,notes.md,hair-progress.json}`，脸部关键形只读引用 Step03 |
| 九轴头饰与投影 | `nine-axis/step05_head-accessories/{deformers.json,parameters.json,forms/accessories-xy.json,character-nine-axis.kra,shadows.json,notes.md}` |
| 九轴头颈衔接与转面明暗 | `nine-axis/step07_jaw-line/{deformers.json,parameters.json,forms/jaw-xy.json,character-nine-axis.kra,shadows.json,notes.md}` |
| 旧版完整头部上下 | `nine-axis/step09_head-pitch/{up,down}/head-{up,down}.json`、`deformers.json`、`notes.md`，父级 `deformers.json` 为合并结果 |
| 旧版完整头部斜角 | `nine-axis/step10_head-angle-xy/head-xy.json`、`deformers.json`、`source.json`、`notes.md`；单会话完成四角 |
| 头部 Z 轴 | `nine-axis/step06_head-roll/{deformers.json,parameters.json,forms/head-z.json}`。共用 Step05 画稿与投影关系。可在「模型参数」中直接调节 `ParamAngleZ`。
| 头部物理 | `nine-axis/step08_head-physics/{deformers.json,parameters.json,forms/head-physics.json,physics.json}`。三轴与画稿沿用 Step07。Studio 使用同一份原生物理表。模型配置「头部物理制作」对应 `nine_axis_head_physics_agent_model`。 |
| 头身面捕映射 | 身体物理完成后由 `body-nine-axis/step08_body-vtube/vtube.json` 统一交付。此前可在「模型参数」中拖动滑杆或绑定鼠标 X/Y |
| 身体九轴 | [累计模型](../.agents/skills/live2d-maker/body-nine-axis/README.md)，Step03 侧倾后接 Step04 日常远近、Step05 角色横移，Step06 继承画稿并补画，Step07 物理，Step08 生成头身映射 |

工作台、流程预览与模型工具统一通过 `shadowBindingsPath` 选择阴影表。头部 Step04 及之前读取 `shadow/step01_mask/shadows.json`。Step05 和 Step07 各自读取本步副本，Step06 沿用 Step05，Step08 沿用 Step07。项目接口按模型步骤提供 `rigStepBindings`，切换模型时同时切换画稿和投影。显隐联动按当前图层 UUID 判断投射者和受影者。预览过滤只改变当次绘制，阴影图层保存的显隐及 Rig 形变数据由各自的编辑入口维护。

流程预览每 4 秒同步变化。过程文件按文件夹分配展示名额，上限为 1000 个；agent 请求与会话由服务器保留。九轴缩略图与 Studio 共用参数目录、九轴预设、直绑范围和平滑计算。缩略图自动随动，打开工作台时用 rigStep 选中同一步，不带入缩略图的鼠标绑定。面捕信号只在 Studio 显式选用后才参与鼠标映射。

九轴沿用其他阶段现有的容器、卡片尺寸和预览区样式。`flow-step-ui.js` 提供共用的阶段标题、状态、选中/折叠控件，以及读取同一份 `sectionSteps` 的九轴总览清单。步骤及已有子步骤在有产物之前即可见，不通过产物存在与否决定标题和折叠控件是否显示。

`nine-axis-flow.js` 只负责九轴内容中的紧凑任务行，执行树保留真实步骤 ID。阶段报告按需打开，交互预览集中在唯一的九轴工作台入口。调整九轴时以其他阶段现有样式为准，保留任务行展开状态与画布滚动位置。

头发七轮（前发、侧发、后发、其余头发、抬头、低头、二维斜角）是 `step04_hair` 卡片内的展示行。`nine-axis-progress.ts` 读取当前 `hair-progress.json`，把已通过轮次与实际调用对应。停在两轮之间时，下一轮保持待执行并提示继续。完成状态来自 `.completed`。下颌、头发和饰品的画面使用累计模型所引用的 KRA。

缩略头与角色工作台共用 `shared/nine-axis-preview.js`：按显示组合及真实父 Warp／裁切依赖分别计算角度，不把静态 KRA 上下文当作已制作部件。水平续作只限制本轮制作，预览脸部时从保留的已制作 Y／XY 形中恢复其独立范围，不改写作者参数。新组合首次可用时自动切换；普通文件更新保留手动选择，当前组合消失时回落到已有组合。工作台链接的 `nineLevel=face|hair|accessory` 可指定首次显示的组合。

原生头发模型的左右、上下和四个组合姿势都已写入时，脸发组合可预览二维转动。制作未齐或读取旧 `hairX` 时，显示头发会把 Y 固定在默认值，单看脸仍可预览二维。旧 `step07_hair` 按完整目录名匹配，保留历史轮次顺序。

知识目录树按实际归属展示：`head-nine-axis/` 是“头部九轴”，其中 `prompts/` 和 `tools/` 是头部九轴内部共用先验；`shared/` 才归“公共先验”。运行管线标识 `nine-axis` 在知识读取层直接映射至 `head-nine-axis`，不回退旧知识目录。

项目自动加载对应工程和贴图；阴影混合预览要求两种模式的来源与组装结果匹配。图层状态变化时暂停旧法线与深度，还原时恢复对应贴图。

## 角色工作台

`?project=<name>` 打开运行目录中的任务，`?folder=<绝对路径>` 直接打开项目文件夹。`workspace=mask|lighting|physics|facial|rig|vtube` 指定工作区。`rigStep` 选择累计快照，省略时读取最新可用模型。

Krita 原生合成支持图层属性与已有蒙版。PSD 导入处理连续剪贴链、组不透明度和蒙版停用状态；高级效果、复合矢量蒙版及智能对象按 Krita 导入能力读取。无法完整映射结构时展示保存合成图，使用者可在 Krita 中另存 KRA 后打开。

图层会话最多同时打开 4 个文档、合计 6400 万像素，30 分钟未访问后清理。切换文件、关闭页面和服务退出也清理临时文档。

九轴模型保存使用 revision 处理并发修改。鼠标直绑分别按每个可用轴的默认值和上下界取值，编辑数据保留完整关键形。

`workspace=physics` 使用同一份模型和实时摆锤求解器。左键拖动控制 X、Y，右键横拖控制 Z，松手回到滑杆姿势，空格拖动平移画布。可分别测试头部、身体及二者联动，按输入设置鼠标方向、影响度和反转。重力偏转和水平风力只影响预览。离开物理页后恢复原姿势和外力，预览映射不会写入 `vtube.json`。启用物理时输出滑杆只读并显示实时值，关闭后可手动检查关键形。

`workspace=rig` 使用共享参数目录。模型参数按可控输入、物理输出、全部筛选。面捕信号按 `Input` 分组，每个信号采样一次。单独绑定的目标优先使用自己的鼠标轴，取消后重新跟随信号。筛选和切换页签保留绑定。参数的星标从快照默认值起步。手调滑杆、数值框、关键形或二维矩阵会更新同一份调试默认值，星标随之移动。鼠标随动、动作播放和物理只改变实时读数。重置参数或切换快照会恢复快照初始值，手调结果不写入模型。点击单轴关键形或二维交点时，鼠标随动保持原开关状态。已绑定的参数在下次移动鼠标时继续跟随。九轴预设使用与手动直绑相同的参数列表，为头部、身体、视线和身体位置选取可控的 X/Y，优先使用驱动参数。开启随动时沿用已有绑定，绑定为空时自动应用九轴预设。没有绑定且没有可用预设时禁用开关。“重置参数”暂停随动并保留绑定，“清除鼠标绑定”停止随动、移除绑定并保留手调值。有无 `vtube.json` 不影响预设选择。

`workspace=vtube` 只编辑页面内的映射副本。同一信号下每条映射独立设置区间、方向、限幅和平滑。手动选择面捕信号时走原生映射器。直接绑定模型参数时，始终使用模型自身的范围、默认值和工作台的直绑平滑，独立于面捕配置。

## 版本与发布

Git 检出从 `vX.Y.Z` 标签读取版本，标签后的提交显示为 `+N`；无 Git 的 ZIP 从根 `package.json` 读取。任务的 `createdWith`、`lastRunWith` 保存对应运行版本。

更新检查每天最多查询一次 GitHub，缓存在 `.web/update-check.json`；失败一小时后再试。skill `.env` 中的 `update_check=false` 可关闭查询。

正式发布遵循 [版本打包流程](../docs/releasing.md)。

## 部署

服务默认监听本机。远程部署通过已有反向代理提供同源入口；静态资源、API 和产物使用相对 URL，支持同源子路径。任务写入沿用同源与目录边界检查，SVG 使用 sandbox 响应头。

常驻服务继承可用的 Node、模型 CLI 和 Krita 显示环境。systemd 使用 `KillMode=process`，保留脱离的后台工作流；停止制作使用网页“停止”或 skill 总入口的 `--stop`。

`.run/` 保存制作数据，`.web/` 保存本机服务设置，升级时保留。独立 skill 的工作台连接见 [总流程](../.agents/skills/live2d-maker/workflow/README.md#工作台启动与连接)。

## 检查

按改动运行相关测试，涉及类型时执行 `pnpm check:web`。完整网页测试入口为 `pnpm test:web`，原生合成与浏览器检查记录见 [studio/VALIDATION.md](studio/VALIDATION.md)。
