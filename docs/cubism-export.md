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

工作台和 Agent 的模型预览按同一份[图集排版](../.agents/skills/live2d-maker/shared/deformer/material-layout.ts)计算采样位置。预览仍逐层加载，只补齐各层的透明边缘，并对齐前四级缩小采样的像素块。检查嘴角、手指等细缝时，可在相同姿势和缩放下使用[同帧对照](../web/README.md#对照实际导出包)。更小的显示比例、不同播放器的滤镜和抗锯齿仍会影响边缘。

## 模型快照

导出器从[正式交付](../.agents/skills/live2d-maker/workflow/delivery.ts)读取画稿和模型。原任务以任务 Git 当前提交为准，只读成果以 `manifest.json` 为准。未提交的修改和工作区草稿不参与导出。模型快照包含 `character.kra`、`deformers.json`、`parameters.json`、引用的 `forms/*.json`，以及已有的投影、物理、面捕、动作和表情文件。

`parameters.json.version` 标识模型格式。制作只用 v2，v1 仍可加载、在工作台查看和导出。两版均使用版本 3 的 `deformers.json`。导出保留参数 ID、范围与默认值。Zipzi 和 CMO3 工程以及 MOC3 的 `.cdi3.json` 共用工作台参数分类，五官按眼部、视线、眉毛和嘴部分组。自定义参数区分面捕映射、其他控制和物理输出。变形器优先使用作者填写的名称，归入所有受控图层共有的最深部件，图层本身的归属和合成顺序不变。

v2 预检先读取 KRA 图层目录，检查绑定、投影、关键形和驱动关系。实际导出时，Krita 提供画层像素与边界，隐藏画层也提供边界。写包前按这些边界执行与制作共用的[运动几何检查](../.agents/skills/live2d-maker/shared/deformer/motion-geometry.js)。该检查对键间插值和相关参数组合做有限采样。预检通过后，实际导出仍可能发现翻折或退化。

v2 的 `--deformer-mode` 默认选择 `hybrid`，按父子顺序保留符合条件的 Warp 和旋转变形器。选 `bake` 时，导出器把父级运动采样到画层的 ArtMesh 关键形。Warp 按对象的 `divisions` 取分割数，普通关键形和 BlendShape 共用控制网格。画层的网格密度独立。每个对象的普通轴按自己的联合关键形表采样，子层在父级局部坐标中采样。子关节继承父级形变后的轴心和朝向。Glue 接缝或部分层级需要把父级运动烘焙到画层网格时，报告用 `RIG_V2_BAKED_DEFORMERS` 列出受影响的变形器。此时键间插值可能有差异。

各格式沿用预览里的投影源与受影对象。若投射层或受影层全部被空蒙版遮住，画在组外的投影也会隐藏。MOC3 v5 还会把动态显隐写入运行包。多个受影对象共用一层投影时，独立切换的对象可使用透明裁切网格，复用原图集和变形。多个轮廓按并集合成，投影只绘制一次。半透明渐变期间的裁切强度和复杂的联合显隐仍需用同帧对照核对。

v2 的单轴 BlendShape 由专用参数驱动。导出器按完整强度采样增量，将约束的控制参数、键位与权重写入 Cubism，由运行时应用一次。

[v1 兼容导出](../.agents/skills/live2d-maker/cubism-export/legacy-v1.ts) 读取旧绑定，沿用连续场嵌套。多轴修形保留联合采样。约束引用网格已有轴时，可在权重转折点和变化区间补采样。同一零默认值物理输出兼做普通轴与独立限权的单轴修形时，可在原物理组内为不同约束增加同源输出。额外参数只存在于导出包，原工程保持不变。

无法表示的约束会报告损失并停止。采样和网格插值属于常规转换，不触发损失确认。明显变形、穿帮或丢失随动按导出缺陷处理，应使用相同输入对照原始与导出画面。采用版本 3 变形器树的模型选择 `fit` 会触发 `RIG_V3_FIT_UNSUPPORTED`，`--keep-native-ranges` 不改变这些模型的参数范围。

`physics.json` 中的摆锤、归一化、参数绑定和输出比例沿用源快照。可编辑 `.cmo3` 的物理设置包含 X 与 Angle 通道，遇到无法保留的 Y 平移通道时，编码器以 `PHYSICS_Y` 阻止写出残缺工程。运行时包的 `.physics3.json` 保留 Y 输入。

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

- [sources.ts](../.agents/skills/live2d-maker/cubism-export/sources.ts) 读取已交付的模型、KRA 目录与投影，检查图层引用和模型数据。
- [rig-poses.ts](../.agents/skills/live2d-maker/cubism-export/rig-poses.ts) 根据对象和父级关系保留变形器或烘焙到 ArtMesh。[rig-sampling.ts](../.agents/skills/live2d-maker/cubism-export/rig-sampling.ts) 负责关键形采样，[legacy-v1.ts](../.agents/skills/live2d-maker/cubism-export/legacy-v1.ts) 单独处理 v1 绑定。
- [physics-bake.ts](../.agents/skills/live2d-maker/cubism-export/physics-bake.ts) 序列化原生物理配置。
- [mesh-trim.ts](../.agents/skills/live2d-maker/cubism-export/mesh-trim.ts)：按像素覆盖裁剪透明三角形，并以 `clipPolygonToRect` 沿纹理包围盒精确裁剪跨边界三角形。
- [ir-builder.ts](../.agents/skills/live2d-maker/cubism-export/ir-builder.ts) 组装图层树、投影裁切与离屏组，实际导出时读取贴图并检查运动几何。
- [texture-atlas.ts](../.agents/skills/live2d-maker/cubism-export/texture-atlas.ts)：在映射至 2 的幂次图集页面（最大 `4096`，四周扩展 4px 边缘像素）前先将越界 UV 裁剪到 `[0, 1]`。
- [wasm-runner.ts](../.agents/skills/live2d-maker/cubism-export/wasm-runner.ts) 与 [tools/cubism-wasm](../tools/cubism-wasm/Cargo.toml)：通过 Node WASI 调用基于 MIT 协议 `zipzi-2d` 编译的编码器，执行预检、`encode` 与 `roundtrip` 校验。
- [export-cubism.ts](../.agents/skills/live2d-maker/cubism-export/export-cubism.ts)、[cli.ts](../.agents/skills/live2d-maker/cubism-export/cli.ts)、[web/server.ts](../web/server.ts) 与 [web/cubism-export-dialog.js](../web/cubism-export-dialog.js)：提供任务锁保护、输出路径安全校验、CLI `pnpm export:cmo3` 与工作台预检/下载入口。

## 关键语义约定

- **导出完整性**。CLI 和工作台使用同一套检查，无法保留的通道或图层会阻止写包，并给出具体原因。
- **物理坐标系与单位**　重力与风力按 Y 轴向上转换，默认重力为 `{ X: 0, Y: -1 }`。角度输出的 `scale` 沿用源配置，以每弧度对应的参数增量计。
- **组蒙版**在组内绘制完成后生效。停用蒙版会解除裁切。启用但全透明的蒙版会遮住整组，包括子组和其他姿态。CMO3 保留离屏组，MOC3 v5 展开离屏组时也保留零覆盖。只读图层目录时无法判断像素是否全透明，实际导出以 Krita 提供的像素为准。
- **画层裁切**沿用画层自身蒙版处理后的像素，包括仅用作裁切源的隐藏画层。正向裁切源全空时隐藏目标，反向裁切源全空时显示完整目标。多个来源中仍有可见像素时，保留有效来源。
- **透明度继承**沿用 Krita 的合成范围。透传组在当前范围内绘制，独立组从透明背景开始。继承透明度的虹膜和高光不会扩大眼白的轮廓。
- **MOC3 v5 组内裁切**只支持一组裁切源的并集。开口已完全落在同一不透明锚点内时，可省去重复的正向裁切。自动投影需要同时受开口和独立运动的接收层限制时，可保留开口和接收层显隐，边缘近似会报告 `MOC3_APERTURE_APPROXIMATION`。无法等价表达的手写双重裁切、反向裁切与多层开口仍报告 `MOC3_MASK_INTERSECTION`。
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
