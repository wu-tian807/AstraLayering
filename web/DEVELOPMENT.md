# 工作台开发说明

用户操作见 [README.md](README.md)。本页维护接口、文件约定与部署方式。

## 设置与任务参数

| 保存位置 | 内容 |
| --- | --- |
| `.web/settings.json` | 新任务默认运行目录、Krita、knowledge |
| `<任务>/run.json` | 本任务的总调度参数和 section 状态 |
| skill 根目录 `.env` | 模型、服务连接与运行环境 |
| 浏览器 localStorage | 界面语言、所选任务、角色工作台基准目录与展开状态 |
| `<任务>/.web-project.json` | 任务显示名称 |

全局设置提供新任务默认值。已有任务通过“执行参数”修改自己的配置；总调度持久化这些参数，每次启动 section 时传入。独立 section 每次显式接收运行目录、knowledge 与所需软件路径。

Krita 使用独立选择与扫描组件。扫描先检查 PATH 和常见安装位置，再遍历目录，实时显示进度和结果，可停止并重新扫描。自动扫描跳过隐藏目录与系统虚拟目录，手动浏览可选择实际安装文件。九轴所需 FFmpeg 由管线自动准备，无需在全局设置中配置。

## 界面语言

工作台和角色工作台共用 `web/i18n.js`。顶栏选择保存在同源的 `astra-layering:language`，支持 `auto`、`zh-CN` 和 `en`。自动模式按浏览器语言偏好依次匹配，未匹配时使用简体中文。两页通过 import map 加载本地 i18next，切换语言无需刷新。

新增文案时，在 `web/locales/zh-CN.js` 和 `web/locales/en.js` 添加相同的键和插值参数。写入 `textContent`、`setAttribute` 或原生对话框时使用 `t(key, options)`。拼接 HTML 文本和带引号的属性时使用 `tHtml(key, options)`，传入原始参数，由它一次性转义整条译文。界面行为按稳定的 ID、状态或文件路径判断，避免解析显示文案。角色工作台的静态纯文本节点可用 `data-i18n`，属性可用 `data-i18n-title`、`data-i18n-aria` 和 `data-i18n-placeholder`。任务名、图层名、文件路径和日志保留原文。修改导航和工具栏时，用 `node --test web/tests/workbench-layout.test.ts` 检查中英文窄屏布局。

## API

| 接口 | 用途与参数 |
| --- | --- |
| `POST /api/task-options` | `{name, ...修改字段}`，保存本任务执行参数 |
| `POST /api/task-action` | `{name, dir, action, section?}`，继续、恢复或重试；省略 section 时处理任务范围 |
| `GET /api/export` | `dir` 为当前工作台追踪目录，`name` 为任务名。成功返回 `application/zip` 下载。追踪目录已切换时返回 `409`，任务未完成、运行中或缺少正式交付时返回 `400`，错误形状为 `{error}`。 |
| `GET /api/export/cmo3/inspect`、`GET /api/export/cmo3` | 模型预检与下载。传入 `dir`、`name` 和 `format`（`cmo3`、`moc3` 或 `zipzi`），沿用已有接口路径。预检发现阻塞时下载返回 `422`。 |
| `GET /api/config/environment` | 读取配置和 revision，敏感值隐藏 |
| `POST /api/config/environment/preview` | `{revision, changes}`，预览生效配置 |
| `POST /api/config/environment` | `{revision, changes}`，保存配置；版本冲突返回 409 |
| `GET /api/studio/project` | `folder`，读取角色项目描述 |
| `GET /studio-artifact` | `folder`、`path`，读取项目约定中的工程与贴图 |
| `GET /api/version`、`GET /healthz` | 版本与服务状态 |

任务操作在任务锁内执行。单个步骤由 CLI 的 `--section` 和 `--step` 选择，task-action 接口支持 section 级选择。

环境保存仅更新提交的字段，保留已有密钥、未知配置和注释；写入使用私有临时文件并原子替换。配置在下一次启动或续跑时读取，运行中的请求使用已绑定的启动值。

## 产物与状态

[执行索引](execution-index.ts) 将任务的 `run.json`、`agents/progress/` 与 `agents/agent.jsonl` 关联到本步骤的请求。状态以生效执行为准。交付包只有 `run.delivered` 中列出的正式文件。会话内容和原始日志不通过产物接口公开。

- 普通摘要使用已验收请求的 `result.json` 中的 `finalResponse`。审阅从请求内的 `review.json` 读取结论和证据。轮询中只跟踪当前工作单元关联的请求。
- 过程图从 `workspace/<section>/<step>/` 聚合，按步骤限制为 1,000 项。并行成员状态按工作单元的 `targets` 展示。
- 正式产物直接使用任务根相对路径。同一路径存在后续改写者时，历史卡片附带 `execution`。服务端校验当前执行及其交付范围，再从对应 Git 提交提取文件。最新草稿仍使用普通 URL。
- [共享运行时](../.agents/skills/live2d-maker/shared/README.md) 维护路径与任务状态约定。Studio、工作流预览和导出复用同一版本索引。新增文件的专用展示由相应视图决定。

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
