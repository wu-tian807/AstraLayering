# 总流程、工作台与恢复

人物分块准备完成后，人物绘制与衣服分块／绘制并行，随后组装角色、制作阴影。加 `--live` 继续[头部九轴](../nine-axis/README.md)。所有管线共用 `--jobs` 个 agent 名额，默认 3。

## 总入口

在 skill 目录执行：

```sh
pnpm start --name my-character --image /绝对路径/角色.png --krita /绝对路径/krita --background
pnpm start --name my-character --status --json
pnpm start --name my-character --continue --background
pnpm start --name my-character --stop
```

`--from`、`--to` 指定制作范围，`--dir` 指定运行根目录。总调度在任务 `run.json` 中保存参数，续跑沿用；网页全局设置用于新任务默认值，已有任务在“执行参数”中修改。

启动时校验所选先验知识目录根部的 `version.json`。目录未标版本或版本不兼容时，请从当前发行包复制 `knowledge`，再迁移自定义内容。更改先验知识的目录或配置契约时，同步更新管线和内置目录的兼容版本。

### 分辨率与画布

`--size` 接受 `1K`、`2K`、`3K`、`4K`。新任务和独立 section 默认 `1K`，总调度续跑时省略则沿用已保存的档位。总调度将实际使用的档位写入 `run.json` 并传给各个 section。

Agent 启动新任务时读取原图长边，按下表换算后直接传入 `--size`。网页“跟随输入图（最大 4K）”沿用同一规则。

| 原图长边（像素） | 跟随档位 |
| --- | --- |
| 1024–2047（低于 1024 也归此档） | `1K` |
| 2048–3071 | `2K` |
| 3072–4095 | `3K` |
| 4096 及以上 | `4K` |

运行环境支持超分时，选择 `2K` 至 `4K` 会自动准备 [Upscayl](../references/setup.md#超分环境与自动安装)。检测未通过时，网页仅开放 `1K`；总入口及独立 section 的 CLI 使用 `1K` 执行，在 `workflow.log` 记录原因。

`standard.png` 定下任务画布，宽、高补齐至 16 像素倍数。各档画布的长边上限依次为 2032、3056、4080、5104 像素。选择 `2K` 至 `4K` 时，低于档位起点的参考最多超分一次，再按需要等比缩放。简化、素体和纯衣服参考交付时对齐到标准画布，直接复用的参考沿用已处理的像素。人物和衣服的 raster Step01 可按部件摆放尺寸调用 [upscale_image](../knowledge/shared/tools/upscale_image/description.md)，工具使用 `2x`、`3x`、`4x` 倍率。

### 姿态与参考

`--standard` 开启姿态标准化，`--no-standard` 保留原图姿态，默认关闭。两种模式都准备透明的[标准参考](../part-layering/README.md#参考准备)。已有任务沿用保存的选项，切换姿态标准化请使用新任务名。画法足够简单时直接沿用标准参考。没有独立衣服时，自动跳过两条衣服管线。

## 单独运行一个 section

开发调试前先停止同一任务的总调度。每次传入所需的 `--knowledge` 和软件路径，并沿用同一运行根目录 `--dir`。原有的 `pnpm <section-id>` 命令与 `pnpm section <section-id>` 使用同一个入口。

```sh
pnpm section raster-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --krita /绝对路径/krita --from-step step02 --to-step step03
```

- `--from-step` 和 `--to-step` 包含两端。只给起点时只执行该步，只给停点时从开头执行，两项都省略时执行整个 section。
- 从中间开始前，确认前置步骤已完成且交付齐全。中断步骤沿用当前会话，已完成步骤复用其产物。
- `--max-recursive-counts` 限制返回较早步骤的次数。`0` 只执行当前轮。线性 section 的回环次数为零。
- 每次独立运行都读取 `--size`，省略时用 `1K`。续接已有高分辨率任务时，传入任务的档位。

| 管线 | 用途 |
| --- | --- |
| [part-layering](../part-layering/README.md) | 人物参考准备与拆分 |
| [raster-layering](../raster-layering/README.md) | 人物绘制、精修、换装素体 |
| [clothing-part-layering](../clothing-part-layering/README.md) | 衣服提取与拆分 |
| [clothing-raster-layering](../clothing-raster-layering/README.md) | 衣服绘制与精修 |
| [character-assembly](../character-assembly/README.md) | 人物与衣服组装 |
| [shadow](../shadow/README.md) | 阴影蒙版或法线／深度 |
| [nine-axis](../nine-axis/README.md) | 头部九轴 |

## 生效配置核对

```sh
pnpm env:check
```

查看实际模型、CLI 路径和生图配置，CLI 登录另外确认。网页“管线配置 → 环境与模型”修改 `.env`，保存后用于下一次启动或续跑。[模型配置](../references/model-presets.md)。

## 输入、产物与续跑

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
├── shadow/                   阴影
└── nine-axis/                头部九轴
```

默认任务目录为仓库下的 `.run/<任务名>/`。独立安装时，`.run/` 位于技能目录的上一级。相对路径以任务目录为基准，传给绘制 agent 的文件路径使用绝对路径。每个步骤的 `workspace/` 放草稿，步骤目录放正式产物与报告，`agents/steps/<步骤>/session.json` 保存绘制会话。

自定义运行根目录时，所有操作传同一个 `--dir`。更新程序时保留任务目录、`.web/settings.json` 和 `.env`。

## 工作台启动与连接

完整仓库双击系统对应的 `start-workbench` 文件，或在仓库根目录执行：

```sh
npm exec --yes --package=pnpm@10.33.0 -- pnpm install --frozen-lockfile
pnpm web --port 4387
```

复用已有工作台，确认全局设置的运行目录与任务 `--dir` 一致。打开 `http://127.0.0.1:4387/?name=<任务名>` 查看任务；远程使用已有访问入口。独立 skill 安装需要另备对应版本的工作台，安装见[setup](../references/setup.md)。

网页关闭后，后台制作继续运行。常驻服务与代理配置见[工作台部署](../../../../web/DEVELOPMENT.md#部署)。

## 定时巡检

使用宿主的定时能力每 2 小时查看状态、日志和产物，处理可恢复故障，直到完成或用户取消。在任务 `monitor.md` 记录定时 ID、任务路径、参数与运行环境。宿主没有定时能力时告知用户。

正常推进交给总调度；发现失败时，查看对应步骤的错误和最新消息，按下文继续、恢复或重试。完成后交付成果并关闭定时检查。

## 故障恢复

### 恢复方式

| 操作 | 效果 |
| --- | --- |
| 继续／`--continue` | 保留产物与会话，从中断处接着做 |
| 恢复／`--resume` | 保留产物，换新会话继续 |
| 重试／`--retry` | 删除所选步骤的产物与会话，重新制作 |
| 停止／`--stop` | 停止制作，保留进度 |

步骤目录已有文件但缺少标记时，执行器补写 `.running`，按本步实际产物继续。已有 `.completed` 的步骤直接跳过。下游步骤读取所需文件时检查输入，缺失时报告消费步骤及文件路径。

```sh
pnpm start --name my-character --resume --background
pnpm start --name my-character --retry --section raster-layering --step step02 --background
```

`--section` 和 `--step` 选择单个步骤；省略时处理任务中需要恢复的步骤。操作前检查本任务的 knowledge、软件和视频配置，配置错误先修正再继续。

## 交付与自动化测试

查看合成图，核对实际 KRA、PNG 和报告，再给出文件与网页入口。维护代码时运行受影响的定向测试，测试方式见[共享模块](../shared/VALIDATION.md#自动化测试维护用)。

## 导出成果

全流程完成后，在网页点“导出成果”，或执行：

```sh
pnpm export --name my-character --output /绝对路径/my-character.zip
pnpm export --name my-character --output /绝对路径/demos/my-character
```

导出包含工程、正式产物、报告及报告引用的图片，可在工作台浏览。运行任务留在 `.run/`，案例放到 `demos/`；继续制作使用原任务。
