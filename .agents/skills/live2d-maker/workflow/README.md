# 总流程、工作台与恢复

人物分块准备完成后，人物绘制与衣服分块／绘制并行，随后组装角色、制作 Live2D 阴影蒙版。加 `--normal-depth` 可在组装后并行制作法线和深度，默认关闭。加 `--live` 可在阴影后自动制作模型（支持 `--standard` 与 `--no-standard`，已有任务也可直接用 `--live` / `--no-live` 切换）。所有管线共用 `--jobs` 个 agent 名额，默认 3。

`--live` 默认关闭，静态路线在阴影结束。开启后，以下阶段按顺序执行，上一段完成交付后才启动下一段。模拟光照独立并行。

| 阶段 | 接续的交付 | 最后一步 |
| --- | --- | --- |
| [头部九轴](../nine-axis/README.md) | 阴影蒙版和角色画稿 | `nine-axis/step07_jaw-line` |
| [身体九轴](../body-nine-axis/README.md) | 头部模型、物理和明暗 | `body-nine-axis/step08_body-vtube` |
| [五官绑定](../facial-rig/README.md) | 头身模型和面捕映射 | `facial-rig/step09_expressions` |
| [默认动画与有源物理](../default-motion/README.md) | 五官绑定和基础表情 | `default-motion/step02_active-idle` |

## 总入口

在 skill 目录执行。首次启动按[启动前确认](../SKILL.md#启动前确认)确定任务、范围及制作选项。以下示例采用静态路线、`2K`、原图姿态和 Live2D 蒙版阴影。

```sh
pnpm start --name my-character --image /绝对路径/角色.png --krita /绝对路径/krita --size 2K --no-standard --background
pnpm start --name my-character --status --json
pnpm start --name my-character --continue --background
pnpm start --name my-character --stop
```

全流程示例可直接加上 `--live`（配合 `--standard` 或 `--no-standard` 均可）。显式指定的 `--from`、`--to` 优先，例如 `--to body-nine-axis` 在头身面捕映射完成后停止。`--dir` 指定运行根目录。总调度把执行范围和选项保存到 `run.json`，继续、恢复和重试默认沿用保存值，也可直接传 `--live` / `--no-live` 或在工作台「执行参数」中调整终点；网页全局设置只影响新任务。

启动时校验所选先验知识目录根部的 `version.json`。目录未标版本或版本不兼容时，请从当前发行包复制 `knowledge`，再迁移自定义内容。更改先验知识的目录或配置契约时，同步更新管线和内置目录的兼容版本。

### 分辨率与画布

`--size` 接受 `1K`、`2K`、`3K`、`4K`。新任务和独立 section 默认 `1K`，总调度续跑时省略则沿用已保存的档位。总调度将实际使用的档位写入 `run.json` 并传给各个 section。

Agent 启动新任务前确认用户选择的分辨率。下表用于推荐档位，以及在用户选择跟随原图时换算 `--size`。网页“跟随输入图（最大 4K）”沿用同一规则。

| 原图长边（像素） | 跟随档位 |
| --- | --- |
| 1024–2047（低于 1024 也归此档） | `1K` |
| 2048–3071 | `2K` |
| 3072–4095 | `3K` |
| 4096 及以上 | `4K` |

总调度和独立 section 在首次派发前统一[准备运行环境](../references/setup.md#按执行范围检查)。每次启动和续跑都根据待执行范围准备依赖，多个步骤共用的依赖只准备一次。`--dry-run` 不安装依赖。工具调用时只查找已有文件。

选择 `2K` 至 `4K` 时，只有待执行步骤涉及参考图处理或超分工具才会准备 [Upscayl 及其模型](../references/setup.md#超分环境与自动安装)。检测未通过时，网页仅开放 `1K`，总入口及独立 section 的 CLI 使用 `1K` 执行，在 `workflow.log` 记录原因。

`standard.png` 定下任务画布，宽、高都补齐至 16 像素倍数。各档标准画布的长边上限依次为 2032、3056、4080、5104 像素。4K 档输入的长边可以达到 5119 像素，交付标准画布时等比缩到上限以内。选择 `2K` 至 `4K` 时，主体图在 `subject.png` 交付前统一按任务档位处理，透传和融合使用同一规则。低于档位起点时最多进行一次 Upscayl 处理，再等比适配到档位起点。标准参考复用主体图时沿用已处理的尺寸，重新生图时检查新图的分辨率。简化、素体和纯衣服参考交付时等比缩放并对齐到标准画布，直接复用的参考沿用已处理的像素。人物和衣服的 raster Step01 可按部件摆放尺寸调用 [upscale_image](../knowledge/shared/tools/upscale_image/description.md)，工具使用 `2x`、`3x`、`4x` 倍率。

### 衣服拆分

`--clothing auto` 是默认设置。素体参考阶段的 agent 如果判定当前画幅没有可拆分的衣服，会用 `reuse_reference` 沿用简化参考。程序在素体参考交付时将复用理由写入 `part-layering/step06_base/decision.json`。工作台在素体步骤确认需要拆衣后显示衣服管线。确认无需拆衣时，隐藏衣服分块、衣服绘制及其组装连线。组装直接复制人物线的最终 KRA 和合成图。

用 `--clothing off` 或在工作台关闭衣服拆分时，照常制作人物素体，流程图隐藏衣服管线。组装直接复制人物线的 KRA 和 PNG，供阴影和后续阶段读取。任务启动前可以调整，启动后切换设置须新建任务。

### 姿态与参考

首次准备人物参考时，须明确选择 `--standard` 或 `--no-standard`。前者会判断姿态，必要时重绘正面站姿、眼口开合和手部位置，立绘细节也可能变化。后者保留原姿态并按需去背景。两种模式都准备透明的[标准参考](../part-layering/README.md#参考准备)。已有任务沿用保存的选项，切换姿态标准化请使用新任务名。保留适合制作的插画画风。首次输入含同一主体的多角度参考时，主体判断可先融合成单张正面。

## 单独运行一个 section

开发调试前先停止同一任务的总调度。每次传入所需的 `--knowledge` 和软件路径，并沿用同一运行根目录 `--dir`。运行 `pnpm section --help` 查看已登记的独立入口。`pnpm section <section-id>` 可单独执行尚未接入[总调度路线](../shared/workflow-graph.ts)的模型阶段。身体九轴、五官绑定和默认动画也可分别使用 `pnpm body-nine-axis`、`pnpm facial-rig` 和 `pnpm default-motion`。

```sh
pnpm section raster-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --krita /绝对路径/krita --from-step step02 --to-step step03
```

- `--from-step` 和 `--to-step` 包含两端。只给起点时只执行该步，只给停点时从开头执行，两项都省略时执行整个 section。
- 从中间开始前，确认前置步骤已完成且交付齐全。中断步骤沿用当前会话，已完成步骤复用其产物。
- `--max-recursive-counts` 限制返回较早步骤的次数。`0` 只执行当前轮。线性 section 的回环次数为零。
- 每次独立运行都读取 `--size`，省略时用 `1K`。续接已有高分辨率任务时，传入任务的档位。

人物和衣服分件在 `step08_initial` 后逐层执行 `step09_outline`（轮廓与补形）和 `step12_children`（直属拆分）。整树完成后，`step13_merge` 合并彩色预览，`step14_occlusion` 交付深度表与深度预览。独立运行时，允许跨层回环的范围须同时包含轮廓和直属拆分。只想调试一个部件时，见[单件轮廓调试](../part-layering/README.md#单件轮廓调试)。

| 管线 | 用途 |
| --- | --- |
| [part-layering](../part-layering/README.md) | 人物参考准备与拆分 |
| [raster-layering](../raster-layering/README.md) | 人物绘制、精修、换装素体 |
| [clothing-part-layering](../clothing-part-layering/README.md) | 衣服提取与拆分 |
| [clothing-raster-layering](../clothing-raster-layering/README.md) | 衣服绘制与精修 |
| [character-assembly](../character-assembly/README.md) | 人物与衣服组装 |
| [shadow](../shadow/README.md) | Live2D 阴影蒙版 |
| [normal-depth](../shadow/README.md) | 可选的法线和深度贴图，与阴影蒙版并行 |
| [nine-axis](../nine-axis/README.md) | 转头、俯仰、歪头、头发和头饰随动 |
| [body-nine-axis](../body-nine-axis/README.md) | 头身联动、远近、横移、衣物物理和面捕映射 |
| [facial-rig](../facial-rig/README.md) | 嘴、眉、眼部几何与物理、面捕和基础表情 |
| [default-motion](../default-motion/README.md) | 有源物理、全身呼吸与待机循环 |

## 生效配置核对

```sh
pnpm env:check
```

查看实际模型、CLI 路径和生图配置，CLI 登录另外确认。头部九轴需要生成或接续下载视频时，核对 `videoApi` 的服务、模型和缺项 `missing`。检查不会调用视频服务或输出视频密钥。网页“管线配置 → 环境与模型”修改 `.env`，保存后用于下一次启动或续跑。[模型配置](../references/model-presets.md)。

## 输入、产物与续跑

默认使用运行根目录下的同名任务。总入口和独立入口共享版本 2 的任务格式。旧格式不会自动迁移。需要继续旧制作时请保留原目录和原版程序。

```text
.run/<任务名>/
├── run.json                         当前调度参数和步骤执行 ID
├── workflow.log                     可读日志
├── input/original.<扩展名>             原始输入
├── agents/
│   ├── agent.jsonl                  追加的会话分配记录
│   ├── progress/<executionId>.json   大步骤状态和内部工作单元
│   └── <sessionId>/                 CLI 上下文和 requests/<requestId>/
├── workspace/<section>/<step>/001/  独立会话过程文件
├── .git/                            本地交付历史
├── .cache/                          可重建的版本和预览缓存
├── groups.json、occlusion.json、parts/、clothing-groups.json 等
├── base-character.kra、clothing.kra、character.kra、shadows.json 等
└── deformers.json、parameters.json、physics.json、forms/、animations/、expressions/ 等
```

各条制作线只在所选范围内生成文件。步骤名是逻辑标识。产物按相对于任务根目录的路径交付，同名文件在后续步骤原地修改。中间图与诊断放入各会话工作区。工作台合并展示同一步骤的工作区，保留 1,000 个过程文件的展示上限。

总控按 [Section 依赖](../shared/workflow-graph.ts) 启动已就绪的分支，同一 Section 内的大步骤严格串行，同编号候选只执行选中的一个。步骤内部可以自由分批、并行、审阅与返修。消费方在派发前核对输入，缺件或格式错误时列出依赖并停止。Agent 主动报告阻断也会直接停止。

### 制作与只读工程

新任务在首次建模时创建 v2 的 `parameters.json`。已有任务按这个文件的 `version` 识别格式。整条流程、单独运行的 Section 和步骤操作都只接受 v2，继续、恢复和重试也遵循这一规则。还没有参数文件的前置步骤照常运行。

v1 工程仅供加载、工作台展示和导出。工作台按所选快照读取模型，允许浏览旧提交。制作入口在修改任务状态和还原文件之前拒绝 v1，不会改写旧工程或为 Agent 切换工具。

### Agent 轮次验收

制作、审阅和返修都走 [checkedTurn](../shared/harness/checked-turn.ts)。业务按需声明数据校验器 `validators`，再用 `check` 确认本轮需要的文件、参数、映射或审阅结论。一个工作单元初次交付后，两类问题合计最多自动返修两次。工具调用出错时，Agent 可在当前请求内改正，不占返修次数。步骤汇总并检查最终交付，不能为同一问题再分配两次返修。

工具保存前校验候选数据。轮次结束时，业务从磁盘重读正式文件，复用[同一套数据规则](../shared/README.md#轮次与数据校验)。Shell 脚本和原生文件编辑可以分多次写入，中间结果需在交付前修好。建模按当前完整模型验收。人物与服装分件按本批节点验收，轮廓出错时可在原会话补交该节点，保留同批已通过的结果。

### Git 与完成状态

启动会校验并按需下载 [Git 运行包](../shared/git.ts) 至 `data/git/<平台>-<架构>/<版本>/`。任务 Git 与程序源代码仓库独立。调度器串行提交每步自己的正式路径。任务 Git 历史和 `agents/agent.jsonl` 均只追加，保留历次提交和会话分配。空变更的成功步骤也有提交。标题以 `<section>_<step>: ` 开头，正文含 `Execution-Id: <executionId>`。

若停止在「待完成提交」`saving`，继续运行会先按执行 ID 查找提交。找到时只补记完成状态。尚未提交时，[调度器](../shared/step-section.ts) 按已记录的交付范围复查必交文件，并执行该业务声明的 `validateSaved`。复查失败则保留待提交状态，修正文件后可继续。整个过程无需再次派发 Agent。

检查指定版本时，先从 `run.json` 找执行 ID，再用 `git log --fixed-strings --grep="Execution-Id: <executionId>"` 找对应提交。`git show <commit>:<相对路径>` 可只读导出当时的文件。工作台的步骤文件链接和 Studio 历史预览也按提交读取。`baseCommit` 记录步骤开始时的版本，供输入追溯和定向重试使用。

**版本历史与编辑权限分开。** 任务保留完整 Git 历史，供提交、追溯、读取指定版本、预览、导出和重试使用。已提交的交付、当前草稿和活跃执行各自有独立的生命周期。编辑工具只依据当前模型、结构校验和步骤声明的能力判断操作。不得用 Git 历史、开工快照、创建步骤或 Agent 编号限制对象的编辑和删除。重试覆盖文件前的手工修改检查由调度器负责。

默认任务目录为仓库下的 `.run/<任务名>/`。独立安装时，`.run/` 位于技能目录的上一级。相对路径以任务目录为基准，传给绘制 Agent 的文件路径使用绝对路径。

自定义运行根目录时，所有操作传同一个 `--dir`。更新程序时保留任务目录、`.web/settings.json` 和 `.env`。

## 工作台启动与连接

完整仓库双击系统对应的 `start-workbench` 文件，或在仓库根目录执行：

```sh
npm exec --yes --package=pnpm@10.33.0 -- pnpm install --frozen-lockfile
pnpm web --port 4387
```

已有工作台时直接复用。新启动时打开终端显示的地址，远程使用部署方提供的入口。确认「全局设置」中的默认运行目录与任务的 `--dir` 一致，在「任务与执行」中选择任务名。单独安装技能时需要另备对应版本的工作台，详见[安装说明](../references/setup.md)。

网页关闭后，后台制作继续运行。常驻服务与代理配置见[工作台部署](../../../../web/DEVELOPMENT.md#部署)。

## 故障恢复

Krita 在桥接就绪前意外退出时，管线在 2、5、10 秒后依次重启，最多 3 次。启动超时后最多再试 1 次。恢复沿用当前步骤和并发名额，过程记入 `workflow.log`。

Krita 执行期间退出时，管线优先读取已写好的回执。未收到回执的内部图层查询和纹理导出最多重试 1 次。Agent 提交的绘图脚本不会自动重放，共享实例也不会因只读任务排队超时而被强制重启。

### 恢复方式

代跑时先确认原执行已退出，核对失败步骤、已交付文件和可用的服务记录。优先接续已有任务。没有可复用结果时，结合故障原因和已尝试的次数，在原授权范围内自行决定是否补交。服务记录不可查时保留这项不确定性，不能据此认定提交失败或要求用户重新授权。遵守明确的预算和重试限制，同一故障反复出现时先排查原因。视频任务的复用条件见[九轴视频续跑](../nine-axis/README.md#依赖与视频配置)。

| 操作 | 效果 |
| --- | --- |
| 继续／`--continue` | 保留产物与会话，从中断处接着做 |
| 恢复／`--resume` | 已完成的成员和成果保留，未完成的成员由新会话接手 |
| 重试／`--retry` | 用任务 Git 还原相关产物，重做选中步骤和依赖旧结果的下游，保留历史和无关分支 |
| 停止／`--stop` | 停止制作，保留进度 |

继续和恢复都保留当前文件、已完成的工作和历史请求。恢复会让新会话接手未完成的部分。重试按依赖关系确定要重做的步骤，逐个文件取最早受影响写入者的 `baseCommit`。开工时已有的文件用 `git restore --source=<baseCommit> --worktree -- <路径>` 还原，开工时不存在的受管产物会移除。**重试已完成步骤时，调度器会在重新派发前追加一条 `restore:` 提交。** 该提交只保存选中步骤和受影响下游的还原结果。`Restore-Id` 使用本次重试的新执行 ID，`Retry-Of` 指向原执行。后续成功交付才写 `Execution-Id`，仅包含本步的正式产物。继续、恢复和未完成步骤的重试都不创建还原提交。整个过程不使用 `git revert`、`reset` 或改写旧提交。

例如人物分件已经完成 `step13_merge` 和 `step14_occlusion`。重试合并时，调度器会先还原合并预览和依赖它的遮挡产物，追加一条 `restore:` 提交。前面的分组和轮廓仍可复用。合并与遮挡重新完成后各自提交，旧的交付提交仍可读取。

Codex、Claude 与 AGY 的子进程共用已准备的 Python 和 Git，保留各自的 CLI 配置。Shell 可以从工作区用 `git log` 查任务历史，按需用 `git show <提交>:<路径>` 取回历史文件。恢复到工作区时只选择所需的文件。提交由调度器负责。

步骤停止时记录已声明产物的内容指纹。重试会先核对该步和受影响下游的文件，遇到和已提交版本、已记录草稿都不符的改动就停止，并指出路径。请将手工编辑另存到任务目录之外，核对后再重试。`run.json` 只在还原期间保留 `restoring`，与新执行索引一起原子写入。还原中断时先按 `Restore-Id` 确认提交是否已完成。已提交则只清理标记，否则重新核对文件后补齐。如果进程在写入停止记录前退出，运行中的步骤只能按已声明的输出路径认领草稿。避免在制作中直接手改这些路径。

[工作单元](../shared/agents/work.ts) 单独记录会话分配、请求和已用返修次数。普通中断后继续或恢复会沿用已用次数。复用已保存的请求结果时仍会重新验收。显式继续或恢复失败、阻断的成员时，[恢复逻辑](recovery.ts) 会清除该成员的请求引用，并重置其返修次数。

人物和衣服分件按深度记录步骤。同层部件可以分批派发，共用该步骤的一次交付。例如重试已完成的 `step09_outline/depth01` 会重做第一层轮廓步骤及受影响的下游。未完成批次继续或恢复时，程序复查正式轮廓，只重开缺失或损坏的节点。重试未完成的轮廓成员可以只还原选中部件的 SVG 和 PNG。

旧脚本仍可按部件名传参。派发名单只记录当批成员，连续重试不同部件时可能找不到之前的派发记录。要保留分组、单独重绘某件，请用[分件 Section 的 `--redraw`](../part-layering/README.md#单件轮廓调试)。结果保存在独立目录中。

```sh
pnpm start --name my-character --resume --background
pnpm start --name my-character --retry --section raster-layering --step step02 --background
```

`--section` 和 `--step` 选择单个步骤；省略时处理任务中需要恢复的步骤。操作前检查本任务的 knowledge、软件和视频配置，配置错误先修正再继续。

## 交付与自动化测试

核实步骤状态、实际 KRA、PNG 和工具提交，再给出文件与工作台入口。修改流程时验证正常入口、复用、断点、重试以及下游读取。

## 导出成果

任务完成并停止运行后，在工作台点击「导出成果」下载含单个任务文件夹的 ZIP，或在本技能目录使用 CLI。静态路线须完成到阴影。启用法线和深度的任务还须完成贴图交付。启用模型制作时，还须完成所选阶段。`--live` 默认完成到 `step02_active-idle`，手动限定终点时只核对所选范围。已单独制作的模型成果也会随最终模型导出。

Agent 代跑任务时，启动前确认是否导出以及放在哪里。默认建议把目录包保存到当前安装的 `.run` 同级的 `demos/<任务名>`。用户给的是存放目录时，在其中创建 `<任务名>` 子目录。用户给出明确的输出目录或 `.zip` 文件路径时，使用该路径。启动前核对最终目标是否已存在，已存在时请用户指定新的目标。

制作完成后，用 `--status --json` 确认任务已完成、执行器已退出且任务锁已释放。沿用原任务的 `--name` 与实际运行根目录 `--dir`，用已确认的绝对路径作为 `--output` 执行导出。确认命令成功并核对实际包、清单和警告后再交付。导出失败时保留原任务，根据具体错误处理后重试。

```sh
pnpm export --name my-character --dir "/绝对路径/.run" --output "/绝对路径/demos/my-character" --json
pnpm export --name my-character
pnpm export --name my-character --dir "/绝对路径/运行根目录" --output "/绝对路径/my-character.zip" --json
```

`--dir` 指运行根目录，沿用启动任务时的值。省略 `--output` 时，普通导出在运行根目录的同级创建 `demos/<任务名>/`。显式指定以 `.zip` 结尾的路径时生成 ZIP，其余路径创建目录。输出路径必须尚不存在。

普通导出只保留一个版本。原任务以任务 Git 的 `HEAD` 为准，只读包以交付清单为准。两者使用同一份白名单。

- 保留已有的人物、服装、最终角色 KRA 及其合成预览，人物与服装分组、分件 SVG、遮挡关系和预览，阴影与光照贴图。
- 保留最终模型表、物理、面捕映射及参数、动画、表情表实际引用的文件。组装起步的任务可以单独携带脸、头发、头饰的取景轮廓。
- `run.json` 保留执行范围、阶段完成状态和只读的 `completedSteps` 清单。清单只包含有完成记录的步骤 ID，例如 `shadow/step01_mask`。工作台也能读取旧包中的 `delivered` 记录。没有记录的步骤显示「未记录」。重新导出不会补猜进度。
- 原始输入、草稿、Git、`agents/`、`workspace/`、执行索引、会话、缓存、过程视频、选帧及过程报告留在原任务。

ZIP 对 JSON 使用 Deflate 压缩。`manifest.json` 记录包内成果路径、解压后的字节数和 SHA-256。`--json` 返回 `output`、`files`、`bytes` 和 `warnings`。`files` 计入清单，`bytes` 是清单所列成果解压后的字节总数。

解压后，把工作台追踪目录切到任务文件夹的上一级即可浏览。继续制作 v2 工程时使用原任务目录。

### 导出模型

**制作工作台**　先在「全局设置」选好 Krita。在「任务与执行」或「交付成果」中选中任务，点击 **导出模型**，选择格式后依次点击 **预检 → 下载**。详见[工作台导出步骤](../../../../web/README.md#导出模型)。

- <img src="../../../../docs/icons/zipzi.svg" width="20" align="middle" alt=""> **Zipzi 2D**　下载单个 `.zipzi` 工程，继续编辑模型、动作和表情。
- <img src="../../../../docs/icons/live2d-cubism.png" width="20" align="middle" alt=""> **Live2D Cubism Editor 5.3+**　下载 `.cmo3` 工程，调整网格、变形器和参数。
- <img src="../../../../docs/icons/vtube-studio.png" width="20" align="middle" alt=""> **VTube Studio**　选择 MOC3 v5 运行时包，下载包含贴图和配置的 ZIP。

**命令行**　在本技能目录运行以下命令。默认使用任务记录的 Krita，也可通过 `--krita` 指定。

```sh
pnpm export --format moc3 --name my-character --dir "/绝对路径/.run" --inspect-only --json
pnpm export --format moc3 --name my-character --dir "/绝对路径/demos" --output "/绝对路径/my-character-VTS"
pnpm export --format cmo3 --name my-character --dir "/绝对路径/.run" --output "/绝对路径/my-character.cmo3"
pnpm export --format zipzi --name my-character --dir "/绝对路径/.run" --output "/绝对路径/my-character.zipzi"
```

预检读取已完成的模型、物理和 KRA 元数据。实际导出 v2 模型时，Krita 提供图层边界，导出器再执行[运动几何检查](../shared/README.md#几何校验)。预检通过后仍可能在这一步发现翻折或退化。发现明显形变偏差时应修复导出链路并复验。遇到无法保留的内容时，导出会停止并列出具体原因。CLI 默认写入当前目录。`--format moc3` 的输出可指定 ZIP 或新目录。

用 [Zipzi 2D v0.9.0-alpha.2](../../../../docs/cubism-export.md#zipzi-2d-工程) 直接打开单个 `.zipzi` 文件。工程内含模型与图集，保留物理的 Y 通道、各条动作和表情。面捕映射、热键和自动待机播放属于 VTube Studio 运行时包。

默认 `--deformer-mode hybrid` 保留符合条件的 Warp 和旋转变形器，`bake` 使用 ArtMesh 烘焙。版本 3 的变形器树不支持 `fit`，参数沿用源区间。Cubism 工程保留可编辑部件、网格、变形器和参数。需要修改源画时使用任务内保存的 KRA。

运行时包尝试生成 512 × 512 透明半身图标 `icon.png`。成功时写入 `.vtube.json` 的 `FileReferences.Icon`，失败时留空并提示已跳过图标。有物理时附带 `.physics3.json`。CMO3 无法保留 Y 物理通道时预检会阻止生成不完整的 `.cmo3`。原 `pnpm export:cmo3` 入口仍可用。参见 [Cubism 导出说明](../../../../docs/cubism-export.md#模型快照)。

物理摆锤、垂直运动、组蒙版和程序化阴影可能产生近似，见预检。动态光照和自动轴联动由原工作台预览提供。Cubism FREE 版的模型与图集数量上限也适用于导出的工程，超过上限的工程需要相应版本才能保存或再次导出。
