# 表情差分

在已通过新版八步五官验收（`facial-rig/step95_legacy-verify`）的任务上运行 `pnpm expressions --name <任务名> --dir <运行根目录> --krita <程序路径>`。也可显式选择 `pnpm section expressions`。这是独立可选终点。仅需要更新目录与图像时，使用 `--step step04_verify --retry`。中断时沿用工作流的继续与恢复语义。

同一运行目录有已验收的同底模工程时，可在独立命令中加 `--reuse-from <来源任务名>`。目标任务需已有同底模的已验收五官和画稿。此模式跳过绘制和绑定会话，重新执行相同验收。没有纹理缓存时仍需 Krita。旧合并工程的 KRA 整份复制，未使用的图层保留隐藏，按姿势名称迁移表情姿势与裁切，跳过旧吐舌拉伸和旧舌贴图；不会导入手势绑定、播放轨道或快捷键。已有其他改动的画稿会保留并报错。旧六步五官工程只能通过显式兼容入口（复用或归档导入）读取，不会自动补写新步骤完成标记。

1. step01_preparation 核对 `facial-rig/step95_legacy-verify` 及整条八步五官链的完成状态、来源、前驱、真实可读快照引用和 KRA 原生图层与绑定一致性，登记表情参数、来源与脸/眼候选；不复制上游关键形。
2. step02_artwork 在上游 KRA（含默认隐藏的外舌副本）的副本补绘。重开后核对原 UUID、中性合成、图层类别、新增层有效像素与五官原舌；缺少原舌时记录警告并标记吐舌不可用，其余 14 项继续。
3. step03_binding 建立并拥有 expression-face 和 expression-eye-style，控制显隐、透明度及裁切，并把替换部件挂到原部件同一上游变形器；不改写原舌或外舌副本。周围星光可与星瞳同时开启，含泪和落泪互斥。
4. step04_verify 只拥有自己的 expression-follow 跟随组，按拥有者读取绑定关键形并依据挂载补齐跟随，同时生成 expressions.json、VTube 映射、validation.json、参数清单 SVG、实渲 expressions-overview.png、expressions-checks.png、portraits 单图与 gallery.json。表情阶段不生成内容哈希、版本摘要或继承收据。步骤继承、关键形归属、写权限与交付依赖由 [chain.ts](chain.ts) 的累计快照声明统一管理。需要可用的本地 WebGL 渲染环境。出图失败时保留诊断，修复后继续本步。

在 Studio 中单击或按 Shift 加数字 1 至 9、Q W E R T Y 开关，Esc 全部关闭。表情只覆盖自身参数。对照图复查侧视、闭眼、闭口、组合与复位。检查表情开启时是否露出旧虹膜，复位后五官追踪是否继续工作。

吐舌只触发五官阶段注册的 `ParamTongue`。口内原舌与外舌副本、`ParamTongue × ParamMouthOpenY` 联合关键形、同源形变、互补显隐、闭口收回和露出长度均由 `facial-rig/step03_mouth` 制作；表情阶段不再做原舌拉伸、收舌补偿或跨蒙版提层。验收时生成伸舌与开口量的联动，在 `expressions-tongue.png` 按开口 0、0.25、0.5、0.7、1 与伸舌 0、0.5、1 对照，并核对闭口复位与参数归零恢复原口型；同时输出吐舌微笑、撇嘴与转头组合。以半开全强度为主，检查舌根衔接、短圆略偏的舌尖和约嘴宽六分之一的露出长度。缺少原舌时验收报告记录 `TONGUE_UNAVAILABLE` / `TONGUE_ASSET_MISSING`，吐舌预设不可用而不阻断其余表情。

泪目沿用原瞳和眼线，含泪、泪目、落泪三档互斥。旧稿以整眼替换表现泪目时，复用入口会保留原眼，利用独立泪光和泪滴生成叠层。有含泪图层范围时生成 `expressions-tears.png`，用相同的闭口姿势对照四张眼部近景。预览中的口型不写入运行预设。

Cubism 运行包为可用项生成 exp3 和 model3 引用；吐舌 `exp3` 以绝对值覆盖 `ParamTongue`，关闭后释放。导出包同时保留口内原舌（口腔蒙版裁切）与外舌副本（蒙版外、下唇上方）两个 ArtMesh，参数表只登记一个 `ParamTongue`。自定义快捷键和互斥组需在目标播放器另行核对。
