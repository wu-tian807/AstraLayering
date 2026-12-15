# 总流程、工作台与恢复

人物分块准备完成后，人物绘制与衣服分块／绘制并行，随后组装角色、制作 Live2D 阴影蒙版。加 `--normal-depth` 可在组装后并行制作法线和深度，默认关闭。`--live`（自动接续[头部九轴](../nine-axis/README.md)）当前因内核迁移至 Cubism 原生原语暂不可用。所有管线共用 `--jobs` 个 agent 名额，默认 3。

新建全流程任务时，先确认是否开启姿态标准化。用户明确要求身体九轴时，另用[身体九轴独立入口](../body-nine-axis/README.md)。

## 总入口

在 skill 目录执行。首次启动按[启动前确认](../SKILL.md#启动前确认)确定任务、范围及制作选项。以下示例采用静态路线、`2K`、原图姿态和 Live2D 蒙版阴影。

```sh
pnpm start --name my-character --image /绝对路径/角色.png --krita /绝对路径/krita --size 2K --no-standard --background
pnpm start --name my-character --status --json
pnpm start --name my-character --continue --background
pnpm start --name my-character --stop
```

`--from`、`--to` 指定制作范围，`--dir` 指定运行根目录。总调度在任务 `run.json` 中保存参数，续跑沿用；网页全局设置用于新任务默认值，已有任务在“执行参数”中修改。自动九轴开关也在此处保存，继续、恢复和重试沿用已保存的设置。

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

运行环境支持超分时，选择 `2K` 至 `4K` 会自动准备 [Upscayl](../references/setup.md#超分环境与自动安装)。检测未通过时，网页仅开放 `1K`；总入口及独立 section 的 CLI 使用 `1K` 执行，在 `workflow.log` 记录原因。

`standard.png` 定下任务画布，宽、高都补齐至 16 像素倍数。各档标准画布的长边上限依次为 2032、3056、4080、5104 像素。4K 档输入的长边可以达到 5119 像素，交付标准画布时等比缩到上限以内。选择 `2K` 至 `4K` 时，主体图在 `subject.png` 交付前统一按任务档位处理，透传和融合使用同一规则。低于档位起点时最多进行一次 Upscayl 处理，再等比适配到档位起点。标准参考复用主体图时沿用已处理的尺寸，重新生图时检查新图的分辨率。简化、素体和纯衣服参考交付时等比缩放并对齐到标准画布，直接复用的参考沿用已处理的像素。人物和衣服的 raster Step01 可按部件摆放尺寸调用 [upscale_image](../knowledge/shared/tools/upscale_image/description.md)，工具使用 `2x`、`3x`、`4x` 倍率。

### 衣服拆分

`--clothing auto` 是默认设置。素体参考阶段的 agent 如果判定当前画幅没有可拆分的衣服，会用 `reuse_reference` 沿用简化参考。程序在素体参考交付时将复用理由写入 `part-layering/step06_base/decision.json`。工作台在素体步骤确认需要拆衣后显示衣服管线。确认无需拆衣时，隐藏衣服分块、衣服绘制及其组装连线。组装直接复制人物线的最终 KRA 和合成图。

用 `--clothing off` 或在工作台关闭衣服拆分时，照常制作人物素体，流程图隐藏衣服管线。组装直接复制人物线的 KRA 和 PNG，供阴影和后续阶段读取。任务启动前可以调整，启动后切换设置须新建任务。

### 姿态与参考

首次准备人物参考时，须明确选择 `--standard` 或 `--no-standard`。前者会判断姿态，必要时重绘正面站姿、眼口开合和手部位置，立绘细节也可能变化。后者保留原姿态并按需去背景。两种模式都准备透明的[标准参考](../part-layering/README.md#参考准备)。已有任务沿用保存的选项，切换姿态标准化请使用新任务名。保留适合制作的插画画风。首次输入含同一主体的多角度参考时，主体判断可先融合成单张正面。

## 单独运行一个 section

开发调试前先停止同一任务的总调度。每次传入所需的 `--knowledge` 和软件路径，并沿用同一运行根目录 `--dir`。原有的 `pnpm <section-id>` 命令与 `pnpm section <section-id>` 使用同一个入口。

```sh
pnpm section raster-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --krita /绝对路径/krita --from-step step02 --to-step step03
```

- `--from-step` 和 `--to-step` 包含两端。只给起点时只执行该步，只给停点时从开头执行，两项都省略时执行整个 section。
- 从中间开始前，确认前置步骤已完成且交付齐全。中断步骤沿用当前会话，已完成步骤复用其产物。
- `--max-recursive-counts` 限制返回较早步骤的次数。`0` 只执行当前轮。线性 section 的回环次数为零。
- 每次独立运行都读取 `--size`，省略时用 `1K`。续接已有高分辨率任务时，传入任务的档位。

人物和衣服分件在 `step08_initial` 后逐层执行 `step09_outline`（轮廓与补形）和 `step12_children`（直属拆分）。整树完成后，`step13_merge` 合并彩色预览，`step14_occlusion` 交付深度表与深度预览。独立运行时，允许跨层回环的范围须同时包含轮廓和直属拆分。

| 管线 | 用途 |
| --- | --- |
| [part-layering](../part-layering/README.md) | 人物参考准备与拆分 |
| [raster-layering](../raster-layering/README.md) | 人物绘制、精修、换装素体 |
| [clothing-part-layering](../clothing-part-layering/README.md) | 衣服提取与拆分 |
| [clothing-raster-layering](../clothing-raster-layering/README.md) | 衣服绘制与精修 |
| [character-assembly](../character-assembly/README.md) | 人物与衣服组装 |
| [shadow](../shadow/README.md) | Live2D 阴影蒙版 |
| [normal-depth](../shadow/README.md) | 可选的法线和深度贴图，与阴影蒙版并行 |
| [nine-axis](../nine-axis/README.md) | 头部九轴 |
| [facial-rig](../facial-rig/README.md) | 五官绑定（独立入口） |
| [expressions](../expressions/README.md) | 表情差分（可选终点，独立入口或 `pnpm section`） |

## 生效配置核对

```sh
pnpm env:check
```

查看实际模型、CLI 路径和生图配置，CLI 登录另外确认。网页“管线配置 → 环境与模型”修改 `.env`，保存后用于下一次启动或续跑。[模型配置](../references/model-presets.md)。

## 输入、产物与续跑

续跑从执行范围内仍需交付的末端步骤出发，按实际输入向上追溯。遇到已完成且有效的交付时，直接使用它，上游新增或未完成的步骤可留待另行执行。多个末端步骤可以并行补齐。

```text
.run/<任务名>/
├── input/                    原图
├── run.json                  总调度参数与状态
├── workflow.log              运行日志
├── part-layering/            人物分块
├── raster-layering/          人物绘制
├── clothing-part-layering/   衣服分块
├── clothing-raster-layering/ 衣服绘制
├── character-assembly/       穿戴组装
├── shadow/                   Live2D 阴影蒙版
├── normal-depth/             可选的法线和深度贴图
├── nine-axis/                头部九轴
├── facial-rig/               五官绑定（独立入口）
└── expressions/      表情差分（独立入口）
```

默认任务目录为仓库下的 `.run/<任务名>/`。独立安装时，`.run/` 位于技能目录的上一级。相对路径以任务目录为基准，传给绘制 agent 的文件路径使用绝对路径。各步骤的 `workspace/` 用于草稿。人物和衣服在各自的管线目录下保存 `parts/<id>.svg`、批准复用时的 `parts/<id>.png`、`preview.svg`、`occlusion.json` 和分件角色会话 `agents/sessions/{initial,draw,groups,occlusion}.json`。参考准备、绘画及后续步骤会话在对应管线的 `agents/steps/<步骤>/session.json`。

自定义运行根目录时，所有操作传同一个 `--dir`。更新程序时保留任务目录、`.web/settings.json` 和 `.env`。

## 工作台启动与连接

完整仓库双击系统对应的 `start-workbench` 文件，或在仓库根目录执行：

```sh
npm exec --yes --package=pnpm@10.33.0 -- pnpm install --frozen-lockfile
pnpm web --port 4387
```

复用已有工作台，确认全局设置的运行目录与任务 `--dir` 一致。打开 `http://127.0.0.1:4387/?name=<任务名>` 查看任务；远程使用已有访问入口。独立 skill 安装需要另备对应版本的工作台，安装见[setup](../references/setup.md)。

网页关闭后，后台制作继续运行。常驻服务与代理配置见[工作台部署](../../../../web/DEVELOPMENT.md#部署)。

## 故障恢复

### 恢复方式

| 操作 | 效果 |
| --- | --- |
| 继续／`--continue` | 保留产物与会话，从中断处接着做 |
| 恢复／`--resume` | 保留产物，换新会话继续 |
| 重试／`--retry` | 删除所选步骤的产物与会话，重新制作 |
| 停止／`--stop` | 停止制作，保留进度 |

分件恢复会清除相应角色的会话，保留各节点已交付的文件。分支重试清理受影响的后代、合并和深度产物，详见 [分件输出与恢复](../part-layering/README.md#输出与恢复)。步骤目录已有文件但缺少标记时，执行器补写 `.running`，按本步实际产物继续。续跑复用已完成且有效的交付。下游步骤读取所需文件时检查输入，缺失时报告消费步骤及文件路径。

```sh
pnpm start --name my-character --resume --background
pnpm start --name my-character --retry --section raster-layering --step step02 --background
```

`--section` 和 `--step` 选择单个步骤；省略时处理任务中需要恢复的步骤。操作前检查本任务的 knowledge、软件和视频配置，配置错误先修正再继续。

## 交付与自动化测试

查看合成图，核对实际 KRA、PNG 和报告，再给出文件与网页入口。维护代码时运行受影响的定向测试，测试方式见[共享模块](../shared/VALIDATION.md#自动化测试维护用)。

## 导出成果

任务完成并停止运行后，在工作台点击「导出成果」下载 ZIP，或在本技能目录使用 CLI。静态路线须完成到阴影。启用法线和深度的任务还须完成贴图交付。原生头部九轴路线须完成 Step10 面捕收尾。头部九轴已有单轴视频和下颌线或更后一步的完成标记时，纳入该阶段的已完成步骤。身体九轴已有准备和 Body Y 或更后一步的完成标记时，同样按已完成步骤打包。身体九轴无需为导出额外启动。

Agent 代跑任务时，启动前确认是否导出以及放在哪里。默认建议把目录包保存到当前安装的 `.run` 同级的 `demos/<任务名>`。用户给的是存放目录时，在其中创建 `<任务名>` 子目录。用户给出明确的输出目录或 `.zip` 文件路径时，使用该路径。启动前核对最终目标是否已存在，已存在时请用户指定新的目标。

制作完成后，用 `--status --json` 确认任务已完成、执行器已退出且任务锁已释放。沿用原任务的 `--name` 与实际运行根目录 `--dir`，用已确认的绝对路径作为 `--output` 执行导出。确认命令成功并核对实际包、清单和警告后再交付。导出失败时保留原任务，根据具体错误处理后重试。

```sh
pnpm export --name my-character --dir "/绝对路径/.run" --output "/绝对路径/demos/my-character" --json
pnpm export --name my-character
pnpm export --name my-character --dir "/绝对路径/运行根目录" --output "/绝对路径/my-character.zip" --json
```

`--dir` 指运行根目录，沿用启动任务时的值。`--output` 省略时在当前目录创建 `<任务名>.zip`（文件名以 `.zip` 结尾时生成 ZIP，其余路径创建目录）。输出路径必须尚不存在。合并过的旧任务可重复传 `--alias <旧任务目录>`，将报告和 JSON 中指向这些目录的路径转成包内相对路径。

包内保留正式 KRA、PNG、流程预览、报告及完成标记。报告保留正文，内嵌的检查图从报告中移除，步骤指定的正式预览单独保留。

目录和 ZIP 导出均将 JSON 写成单行，保留原任务文件。ZIP 对 JSON 额外使用 Deflate 压缩。`manifest.json` 记录包内成果路径、解压后的字节数和 SHA-256。`--json` 返回 `output`、`files`、`bytes` 和 `warnings`。`files` 计入清单，`bytes` 是清单所列成果解压后的字节总数。

解压后，把工作台追踪目录切到任务文件夹的上一级即可浏览。继续制作使用原任务目录。

### 导出 Cubism

在任务页选择「导出 Cubism」，或在本技能目录运行以下命令。编辑器工程面向 Cubism 5.3 及以上版本，运行时包使用 MOC3 v5。工作台使用全局设置中的 Krita，CLI 使用任务记录的 Krita，也可通过 `--krita` 指定。

```sh
pnpm export:cmo3 --name my-character --dir "/绝对路径/.run" --inspect-only --json
pnpm export:cmo3 --name my-character --dir "/绝对路径/.run" --output "/绝对路径/my-character.cmo3"
pnpm export:cmo3 --name my-character --dir "/绝对路径/.run" --format moc3 --output "/绝对路径/my-character.zip"
```

预检读取已完成的模型、物理和 KRA 元数据。正常采样和插值直接导出。发现明显形变偏差时应修复导出链路并复验。遇到无法保留的内容时，导出会停止并列出具体原因。CLI 默认写入当前目录。`--format moc3` 的输出可指定 ZIP 或新目录。

默认 `--deformer-mode hybrid` 保留旋转变形器，简单变形可拟合为 Warp，其余采样为 ArtMesh 关键形。`bake` 使用 ArtMesh 烘焙，`fit` 扩大 Warp 拟合范围。`--keep-native-ranges` 保留源参数区间。Cubism 工程保留可编辑部件、网格、变形器和参数。需要修改源画时使用任务内保存的 KRA。

已完成的 v3 Rig 快照采用 ArtMesh 烘焙，保留源参数区间，并将摆锤配置写入 Cubism 的物理设置。可编辑格式无法保留 Y 物理通道时预检会阻止生成不完整的 `.cmo3`。运行时 ZIP 附带完整的 `.physics3.json`，并随源快照交付可用的 `.vtube.json`。参见 [Cubism 导出说明](../../../../docs/cubism-export.md#v3-快照)。

物理摆锤、垂直运动、组蒙版和程序化阴影可能产生近似，见预检。动态光照和自动轴联动由原工作台预览提供。Cubism FREE 版的模型与图集数量上限也适用于导出的工程，超过上限的工程需要相应版本才能保存或再次导出。
