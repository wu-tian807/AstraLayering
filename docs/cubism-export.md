# Cubism 和 Zipzi 2D 模型导出

## 从制作工作台导出

在[制作工作台](../web/README.md#导出模型)选中已完成的任务或只读成果，点击 **导出模型**。在「格式」下拉菜单中按用途选择。

| 用途 | 选择 | 导出内容 |
| --- | --- | --- |
| <img src="icons/zipzi.svg" width="22" align="middle" alt=""> 在 Zipzi 2D 中继续编辑 | Zipzi 2D 可编辑工程 | 单个 `.zipzi` 文件，含图集、变形器、物理、独立动作和表情 |
| <img src="icons/live2d-cubism.png" width="22" align="middle" alt=""> 在 Live2D Cubism Editor 中调整绑定 | Cubism 5.3+ 工程 | 单个 `.cmo3` 文件，保留部件、网格、变形器和参数，不嵌入动作和表情文件 |
| <img src="icons/vtube-studio.png" width="22" align="middle" alt=""> 在 VTube Studio 中使用面捕、待机和热键 | MOC3 v5 运行时包 | ZIP 包含 `.moc3`、`.model3.json`、`.cdi3.json`、图集、`.vtube.json` 和模型已有的物理、动作及表情文件 |

首次导出可保留「混合」变形器设置。点击 **预检**，通过后点击 **下载**。若提示 `PHYSICS_Y`，说明 CMO3 无法保留该模型的 Y 向物理。需要继续编辑时可改选 Zipzi，需要运行模型时可改选 MOC3，再次预检后下载。

导出器只读访问已保存的 KRA 和正式 JSON 产物。要修改原画，请用[导出成果](../web/README.md#导出成果)取得分层 KRA。批量处理或指定输出路径时，参见[命令行用法](../.agents/skills/live2d-maker/workflow/README.md#导出模型)。

## Zipzi 2D 工程

用 [Zipzi 2D v0.9.0-alpha.2](https://github.com/getzipzi/zipzi-2d/releases/tag/v0.9.0-alpha.2) 直接打开下载的 `.zipzi`，无需解压或转换。AstraLayering 写出原生容器 v1、文档 v47。该版编辑器[可以读取 v47，保存时写为 v48](https://github.com/getzipzi/zipzi-2d/blob/v0.9.0-alpha.2/crates/zipzi-project/README.md#L71-L75)。如果还要在旧版编辑器中打开原文件，请用「另存为」保存修改。

工作台和 `pnpm export --format zipzi` 使用同一套[工程编码器](https://github.com/getzipzi/zipzi-2d/tree/8267274a27c6252003020725f4c828246af04103/crates/zipzi-project#native-project-container)。`format.json` 记录 `project.json` 的 SHA-256，`assets/` 按 PNG 内容摘要存储图集。

工程沿用下文的变形器采样规则，保留离屏组、组蒙版、BlendShape 约束和 Y 向物理输入。每个待机动作、触发动作和表情分别写入工程，保留各自的名称和淡入淡出设置。VTube Studio 面捕、热键和合并待机播放使用 MOC3 运行时包。修改原始画稿仍使用 KRA。

大工程打开时需要内存来解压和解析关键形数据。若 Zipzi 编辑器提示 `BUDGET_EXCEEDED: Transfer workspace exceeds host memory budget`，可等其他占用内存的任务结束后重新打开同一个文件。

## 纹理防漏色

导出时沿每个部件的轮廓和内部切口，把边缘颜色延伸到完全透明的像素。保留所有透明度和可见像素的颜色。图集按区域直接复制 RGBA，独立大纹理也做同样处理。这样在缩小显示或部件落在像素之间时，采样不会混入切口处的透明黑。交付后重新合成或优化 PNG 可能清掉透明区的颜色，详见 [Cubism 纹理设置](https://docs.live2d.com/zh-CHS/cubism-editor-manual/texture-setting/)。

## v3 快照

导出器与 Studio 共用快照发现规则、KRA 图层目录和 Rig 求值器。任务已完成时，导出优先读取正式 v3 快照及其配套 KRA。快照由 `deformers.json`、`parameters.json`、被引用的 `forms/*.json` 以及可选的 `physics.json`、`vtube.json`、`motions.json`（及 `animations/*.motion3.json`）、`expressions.json`（及 `expressions/*.exp3.json`）组成。旧版任务继续使用旧九轴交付文件。

v3 导出保留参数 ID、范围与默认值。Zipzi 和 CMO3 工程以及 MOC3 的 `.cdi3.json` 共用工作台参数分类，五官按眼部、视线、眉毛和嘴部分组。自定义参数区分面捕映射、其他控制和物理输出。变形器优先使用作者填写的名称，归入所有受控图层共有的最深部件，图层本身的归属和合成顺序不变。

默认 `hybrid` 模式保留符合条件的父子旋转链、旋转下的四边形 Warp，以及顶层共享或带 BlendShape 的四边形 Warp。不同密度的控制网格按各轴最小公倍数对齐，新增细分最多使用 1024 个控制点。普通关键形与叠加位移绑定在同一个父级，子网格和随动蒙版在父级的局部坐标中采样。曲面下的旋转关节保留原求值器的支点与角度计算。无法保留的层级仍按原求值器采样为网格关键形。

旋转链从父到子处理。子关节的原点在父关节静止坐标系中表示，角度、缩放和位移由当前关节独立采样。仅含叠加轨道的关节也保留一个静止关键形。旋转专用的约束驱动在同一关节已有控制轴时，直接在局部网格内采样约束。遇到无法独立表达的祖先时，其下级一起烘焙，避免重复施加上游变形。

运行时包使用同一套投影关系展开投影源与受影对象。单个受影对象关闭时，导出器将投影的最终轮廓收成零面积，物理增量仍处于该裁切之内。多个受影对象共用一层投影时，动态切换的对象使用独立的透明裁切网格，复用原图集和变形。多个轮廓仍按并集合成，投影只绘制一次。此处理只对 MOC3 生效，KRA 和普通可见网格保留原样。该方案针对显隐切换，半透明渐变期间的裁切强度和复杂的联合显隐仍需用[同帧对照](../web/README.md#对照实际导出包)核对。

原生单轴 BlendShape 按完整强度采样位移和不透明度，约束的控制参数、键位与权重写入 Cubism，由运行时应用一次。多轴组合保留联合采样。如果约束只引用网格已有轴，导出时在权重转折点和变化区间补采样，保留原始键位和权重曲线的共同作用。

同一零默认值物理输出兼做普通轴与独立约束的单轴 BlendShape 时，导出器在原物理组内为不同约束增加同源输出。各输出共用摆链、倍率与写入顺序，原始输入、下游物理和面捕映射保持原 ID。这些额外参数只存在于导出包。仍无法表示的约束会报告损失并停止。采样和网格插值属于常规转换，不触发损失确认。明显变形、穿帮或丢失随动按导出缺陷处理，应使用相同输入对照原始与导出画面。旧版的 Warp 拟合和参数范围重映射只适用于旧九轴模型。

v3 物理使用源快照的摆锤、归一化、参数绑定和输出比例。可编辑 `.cmo3` 的物理设置包含 X 与 Angle 通道，遇到无法保留的 Y 平移通道时，编码器以 `PHYSICS_Y` 阻止写出残缺工程。运行时包的 `.physics3.json` 保留 Y 输入。

运行时包尝试生成 512 × 512 透明半身图标 `icon.png`。导出时用工作台渲染器绘制模型默认姿态，静态画稿使用 KRA 的保存合成图。取景以脸为中心，保留发顶、头饰和上身。缺少轮廓时根据可见像素取景。成功时 `.vtube.json` 中的 `FileReferences.Icon` 指向图标。图标生成失败时直接跳过，保留模型和 VTube Studio 配置，图标字段留空，导出报告标记 `ICON_SKIPPED`。绑定模型渲染失败时不会改用静态合成图。

运行时包在 `animations/` 下单独交付标准 Cubism v3 动画。单条待机动画原样输出为 `idle.motion3.json`。有多条时，导出器按公共周期平铺曲线和事件，保留独立轨道的插值。同一目标的后续覆盖轨道取代在先轨道，重叠的加算轨道按最高源帧率采样。公共周期按微秒计算，展开量超过 200 万点的组合会报错。每条触发动画按 `<id>.motion3.json` 原样输出。

`.model3.json` 中的 `FileReferences.Motions.Idle` 和 `Tap` 分别用带 `animations/` 的相对路径引用待机和触发动画，`FileReferences.Expressions` 用 `expressions/<id>.exp3.json` 引用表情预设。`.vtube.json` 的 `FileReferences.IdleAnimation`、`TriggerAnimation` 与 `ToggleExpression` 热键的 `File` 只写文件名。导出保留原有热键，并为缺少触发项的动画和表情追加热键。编辑模型的 `.cmo3` 文件不嵌入动画与表情文件。

### VTube Studio 运行包的表情与热键

源文件、工作台与 Zipzi 保留 Cubism 表情语义。MOC3 运行包中的表情由打包器根据模型参数默认值单独生成。以下规则以 VTube Studio 1.35.10 为准。

| 工作台表情 | 运行包 | VTS 读值 |
| --- | --- | --- |
| `Overwrite` | `Overwrite`，写入目标值减默认值 | 默认值加文件值，限制在参数范围内 |
| `Add` 或省略模式 | `VTS_Add` | 在动态输入与倍率之后叠加 |
| `Multiply` | `Multiply` | 实时值乘以倍率 |

例如，眼睛默认睁开为 1，闭眼目标为 0，运行包写入 −1。不要把运行包表情复制回源模型。动态增量绝对值超过参数两端绝对值的较大者时，VTS 会截断增量。此时导出器采用默认输入对应的固定目标并报告 `VTS_EXPRESSION_RANGE`，需要复核面捕和表情叠加。VTS 的倍率范围是 −100 到 100。

打包时保留用户指定的热键过渡时间，包括 0。缺少过渡时间时采用片段的淡入时间。不同的淡入、淡出时长不能用单个热键完全表达。触发动作的循环和加算也需实机复核。物理帧率优先使用已设置的 VTS 档位，缺省时按 Physics3 的 30、60、120 FPS 映射，其他值跟随客户端。

### 工作台预览与宿主验证

用已完成、与导出时一致的任务目录做离线核对。运行环境需要 Node 24、Python 3、本机 Cubism Core 和 Krita。

```sh
node scripts/audit-moc3.mjs TASK MODEL.zip CORE REPORT.json KRITA [ACCEPTANCE.json]
```

脚本核对参数端点、各绑定关键形组合、转头与眼口组合、表情目标和每秒 60 帧的动作采样。物理使用工作台解算值，Core 读取实际 MOC3。报告记录对应顶点误差、未匹配顶点、可见性、不透明度、相对绘制顺序及裁切引用。裁切引用无法证明最终像素一致，尤其是动态投影、抗锯齿和边缘采样。

离线检查存在问题或缺少实机验收时命令返回非零。实机记录使用与报告一致的 `sha256`，逐项检查后填写布尔值 `blinkAndMouth`、`expressionsAndRelease`、`motionAndRecovery`、`tracking`、`physics` 和 `turnAndMasks`。该命令独立运行，发布 CI 不依赖真实角色。

在工作台的「动画」或「表情」页内，点击卡片可以单独测试一项。展开「参数来源与热键」查看当前模型启用的按键组合。在页面内按键可以一起触发同键绑定的动画与表情。预览支持 `TriggerAnimation`、`ToggleExpression` 和 `RemoveAllExpressions`，按绑定处理松键与定时解除。未匹配的目标及未模拟的组合会列在下方。输入框和弹窗内不接管按键。

动画、表情、跟踪平滑与物理共用预览时钟。暂停后可以回看最近 300 个已显示的采样帧。到达最新帧后，每次「下一帧」推进 1/60 秒。回看沿用当帧物理结果，事件不会重发。操作新姿势会回到实时位置。预览速度、历史和临时状态仅保留在本次调试中。

MOC3 对照使用同一组参数核对几何与显隐。VTube Studio 的全局热键和插件事件仍需在宿主中验证。常驻姿态使用运行包中的表情预设，短动作可驱动单独的参数。两者的组合由模型关键形决定，导出包不需要外部控制程序。

## 模块组成

- [sources.ts](../.agents/skills/live2d-maker/cubism-export/sources.ts)：校验已完成产物、`maindoc.xml` 与绑定图层 UUID，生成阻塞与转换损失诊断。
- [poses.ts](../.agents/skills/live2d-maker/cubism-export/poses.ts)：构建 `ParamAngleX/Y/Z`（默认重映射至 `±30`）、`ParamBodyAngleX/Y/Z`（默认 `±10`）及变形器映射（`hybrid` / `bake` / `fit`、`--keep-native-ranges`）。
- [rig-poses.ts](../.agents/skills/live2d-maker/cubism-export/rig-poses.ts) 复用 v3 求值器，将关键形和组蒙版映射到 ArtMesh。
- [physics-bake.ts](../.agents/skills/live2d-maker/cubism-export/physics-bake.ts) 序列化 v3 原生物理配置，并为旧九轴模型通过 `physicsExportChannels` 生成物理 BlendShape。
- [mesh-trim.ts](../.agents/skills/live2d-maker/cubism-export/mesh-trim.ts)：按像素覆盖裁剪透明三角形，并以 `clipPolygonToRect` 沿纹理包围盒精确裁剪跨边界三角形。
- [ir-builder.ts](../.agents/skills/live2d-maker/cubism-export/ir-builder.ts)：组装图层树、投影裁切、选择性 `Offscreen` 离屏组及身体下蹲阴影。
- [texture-atlas.ts](../.agents/skills/live2d-maker/cubism-export/texture-atlas.ts)：在映射至 2 的幂次图集页面（最大 `4096`，四周扩展 4px 边缘像素）前先将越界 UV 裁剪到 `[0, 1]`。
- [wasm-runner.ts](../.agents/skills/live2d-maker/cubism-export/wasm-runner.ts) 与 [tools/cubism-wasm](../tools/cubism-wasm/Cargo.toml)：通过 Node WASI 调用基于 MIT 协议 `zipzi-2d` 编译的编码器，执行预检、`encode` 与 `roundtrip` 校验。
- [export-cubism.ts](../.agents/skills/live2d-maker/cubism-export/export-cubism.ts)、[cli.ts](../.agents/skills/live2d-maker/cubism-export/cli.ts)、[web/server.ts](../web/server.ts) 与 [web/cubism-export-dialog.js](../web/cubism-export-dialog.js)：提供任务锁保护、输出路径安全校验、CLI `pnpm export:cmo3` 与工作台预检/下载入口。

## 关键语义约定

- **导出完整性**。CLI 和工作台使用同一套检查，无法保留的通道或图层会阻止写包，并给出具体原因。
- **物理坐标系与单位**：重力与风力按 Y 轴向上转换，默认重力为 `{ X: 0, Y: -1 }`。旧版未显式配置 `scale` 的角度输出按 `1 / (maxAngleDeg * π / 180)` 换算为弧度比例。v3 输出比例直接沿用源配置。
- **离屏与阴影可见性**：透传组不创建 `Offscreen`，仅当非透传组含组蒙版、组不透明度、非正常混合、组级透明继承或未裁切的继承透明子层时启用离屏；当阴影声明的接收层或投射源均不可见时，该阴影网格在导出结果中隐藏（`opacity = 0`）并记录 `EMPTY_CLIPPING_SOURCE`。
- **MOC3 v5 的组内裁切**。带组蒙版的离屏组转成网格裁切时，若继承透明度的图层使用正向裁切且接收层都在组内，导出以组蒙版限制可见范围。这样组内接收层移出开口时，其原始轮廓不会扩大投影。该转换近似处理嵌套裁切。若接收层只覆盖开口的一部分，应对照工作台检查边界。
- **绘制顺序归一化**：导出时将 `Part`、`ArtMesh` 及其关键形的 `drawOrder` 统一归一化到 Cubism 的 `0–1000` 整数区间并保持相对先后（避免 Cubism Core 对带 BlendShape 的 `ArtMesh` 截断到 `1000` 后与高序 `Offscreen` 组发生遮挡反转）；若不同绘制顺序值超过 `1001` 个，则单调压缩并报告 `DRAW_ORDER_COMPRESSED`。
- **仅含蒙版的空组**：若组内所有绘制层不可见，丢弃其 `Part` 时同步回滚孤立透明度蒙版与内部节点映射，并跳过误报的 `KRA_GROUP_MASK_*` 诊断。
- **Cubism 版本与许可提示**：`.moc3` 使用版本 5，离屏组和继承透明度转换为网格裁切，复杂混合须核对实机观感。运行时包原样保留 `ParameterSettings` 和 `ModelPositionMovement`。`.cmo3` 继续使用 Cubism 5.3 的离屏绘制与扩展混合特性。含 4096 宽图集或 5.3 特性的工程在 Cubism FREE 版中可能触发纹理/功能限制提示，需要 PRO 或试用许可才能保存或二次导出。

## WASM 重建与第三方许可

仓库内置预编译模块 [astra_cubism_wasm.wasm](../.agents/skills/live2d-maker/cubism-export/wasm/astra_cubism_wasm.wasm)，常规使用与测试无需安装 Rust。修改 Rust 桥接层后需先安装 `wasm32-wasip1` 目标（可用环境变量 `RUSTUP_TOOLCHAIN` 指定工具链版本），然后在仓库根目录执行：

```sh
node tools/cubism-wasm/build.mjs
pnpm --dir .agents/skills/live2d-maker test:cubism
```

内嵌编码器依赖的 `zipzi-2d`（commit `8267274a27c6252003020725f4c828246af04103`：`zipzi-core`、`zipzi-contract`、`zipzi-cmo3`、`zipzi-moc3`、`zipzi-animation`、`zipzi-live2d` 和 `zipzi-project` 的文档及动画转换模块）MIT 许可文本同时保存在源码目录与 `.wasm` 同级的 [THIRD-PARTY-LICENSES.md](../.agents/skills/live2d-maker/cubism-export/wasm/THIRD-PARTY-LICENSES.md) 中，随发布包一并分发。

构建时 [build.rs](../tools/cubism-wasm/build.rs) 从 Cargo 锁定的同一份 Zipzi 源码编译内存编码模块。更新依赖时需核对工程文档版本、动作和表情导入接口及容器清单，并用 Zipzi 的 `ProjectIo.load` 回读样例。

文档图标取自 [Zipzi 2D](https://github.com/getzipzi/zipzi-2d/blob/v0.9.0-alpha.2/crates/zipzi-editor/assets/branding/zipzi-logo.svg)、[Live2D Cubism 官网](https://www.live2d.com/wp-content/uploads/2024/11/cropped-favicon-180x180.png)和 [VTube Studio 品牌页](https://denchisoft.com/branding/)，仅用于标识导出目标。各标识归其权利人所有。
