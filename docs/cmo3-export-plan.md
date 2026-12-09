# Live2D Cubism `.cmo3` / `.moc3` 导出实施计划（定稿）

> 状态：**已完成实现与验收**
> 目标：将 AstraLayering 任务正式产物（KRA 原画与图层栈、阴影蒙版、头部九轴、身体九轴、头部物理）通过内嵌的 **Rust → WASM** 编码模块，导出为可在 **Live2D Cubism Editor 5.3+** 直接打开编辑的 **`.cmo3` 工程文件**，并同一底座顺带支持导出 **`.moc3` 运行时包**。

命令用法见[工作流交付说明](../.agents/skills/live2d-maker/workflow/README.md#导出-cubism)。编码器采用 Zipzi 的 WASI 构建。开发时先执行 `rustup target add --toolchain 1.95.0 wasm32-wasip1`，然后在仓库根目录运行 `node tools/cubism-wasm/build.mjs`，重建后运行技能目录的 `pnpm test:cubism`。两种格式均使用带边缘余量的图集。KRA 继续承担原画图层编辑。

---

## 1. 已锁定的核心设计决策

| 编号 | 决策项 | 定稿方案 |
| --- | --- | --- |
| D1 | 编码层形态 | **Rust → WASM 内嵌**，基于 MIT 协议的 `getzipzi/zipzi-2d`（`zipzi-core` + `zipzi-cmo3` + `zipzi-moc3`），与本仓库 LGPL-3.0 兼容 |
| D2 | 运行端与分发 | **仅在 Node.js 端运行 WASM**（CLI 与工作台服务端共用）；仓库提交预编译 `.wasm` 产物与可复现重建脚本，普通用户与 CI 免装 Rust |
| D3 | 导出格式范围 | 同一 WASM 同时暴露 **`.cmo3`（主目标）** 与 **`.moc3` 运行时包**（`.moc3` + `.model3.json` + `.physics3.json` + `.cdi3.json` + 图集） |
| D4 | 资产覆盖范围 | **一次性端到端**：静态分层 + 阴影裁切 + 头部九轴（X/Y/Z）+ 身体九轴（X/Y/Z/lean/kneeInward/`headMount`）+ 头部物理（BlendShape + 内置物理） |
| D5 | 变形映射策略 | **混合模式**（默认）：`headRoll`/`headMount` → `RotationDeformer`；简单父级 `deformers` → `WarpDeformer`；高密或含 `axisSources` 部件 → `ArtMesh` 顶点烘焙；开放 `--deformer-mode hybrid\|bake\|fit` 覆盖 |
| D6 | 目标 Cubism 版本 | 直接锁定 **Cubism Editor 5.3+**（完整使用 Offscreen Drawing、BlendShape、扩展混合模式、Inverted Mask） |
| D7 | 参数范围映射 | 默认按端点重映射到 Cubism 标准区间（`ParamAngleX/Y/Z: ±30`，`ParamBodyAngleX/Y/Z: ±10`），提供 `--keep-native-ranges` 保留原区间 |
| D8 | 损失策略（`LossPolicy`） | **默认严格拦截（`LossPolicy::Reject`）**：预检发现任何无法 1:1 表达的特性时，在读图前直接拒导并返回结构化诊断报告；仅用户显式传 `--allow-loss`（或工作台二次确认）时产出文件 |
| D9 | 入口与契约边界 | **独立入口**：CLI `pnpm export:cmo3`（与可选 `--format moc3`），工作台新增独立导出按钮与 `/api/export/cmo3` / `/api/export/cmo3/inspect`，**不改动现有 `pnpm export`（`.zip` 交付包）契约** |
| D10 | 验收环境 | 使用 **官方正版 Live2D Cubism Editor 5.3+（Free / Trial 官方安装包）** 真机打开验证，**严禁使用任何破解补丁**；配合 round-trip 单测与 `pnpm check` / `pnpm check:web` |

---

## 2. 总体架构与职责切分

```mermaid
flowchart LR
  subgraph Input["AstraLayering 真相源（只读）"]
    KRA["saved .kra\n(图层树/UUID/像素/blend/inheritAlpha)"]
    SH["shadows.json (v2)"]
    HEAD["nine-axis/step12_head-roll/deformers.json"]
    PHY["nine-axis/step13_head-physics/physics.json"]
    BODY["body-nine-axis/step05_body-z/deformers.json"]
  end

  subgraph TS["TypeScript 编译层 (.agents/skills/live2d-maker/cubism-export/)"]
    LOAD["1. 校验完成态 & 持有只读任务锁\n解析 KRA 图层栈与 native UUID"]
    MESH["2. 图层切图 PNG + 透明三角裁剪\n(Alpha 2-4px padding)"]
    EVAL["3. 复用原生求值器采样\n(nine-axis-model / body-nine-axis-model / physics)"]
    IR["4. 生成 AstraCubismIR JSON\n+ 前置 Astra 损失项"]
  end

  subgraph WASM["Rust WASM 编码层 (Node.js WASI / 纯内存)"]
    BUILD["IR -> zipzi_core::DocumentState"]
    PRE["zipzi_cmo3::inspect_export\n(LossPolicy::Reject / Allow)"]
    ENC1["zipzi_cmo3::encode_cmo3\n(Cubism 5.3 main.xml + 64px UV + CAFF)"]
    ENC2["zipzi_moc3 导出\n(.moc3 + model3/physics3/cdi3 + 图集)"]
  end

  subgraph Entry["交付入口"]
    CLI["pnpm export:cmo3"]
    WEB["web/server.ts\n/api/export/cmo3/inspect\n/api/export/cmo3"]
  end

  KRA --> LOAD
  SH --> EVAL
  HEAD --> EVAL
  PHY --> EVAL
  BODY --> EVAL
  LOAD --> MESH --> EVAL --> IR
  IR --> BUILD --> PRE
  PRE -->|通过或 allow-loss| ENC1
  PRE -->|通过或 allow-loss| ENC2
  ENC1 --> CLI
  ENC1 --> WEB
  ENC2 --> CLI
  ENC2 --> WEB
```

### 2.1 为什么把数学求值留在 TS、Schema 编码留在 WASM？
- **零算法漂移**：AstraLayering 的张量 Catmull-Rom `smooth` 插值、`axisSources` 叠加、`ellipse` 插值、`bodyGridForm` 三线性修正、`swayTransform`/`rigidTransform`/`jellyTransform` 物理原语全部已经稳定实现在 `shared/nine-axis-model.js`、`shared/body-nine-axis-model.js`、`shared/physics.js`。TS 侧直接调用它们采样生成中性 IR，避免在 Rust 里重写第二套求值器。
- **零 XML / CAFF / MOC3 维护负担**：Rust WASM 侧只做 `AstraCubismIR -> zipzi_core::DocumentState` 的纯数据映射，所有 Cubism 5.3 `main.xml` 对象图、64px Mipmap UV 对齐、`CAFF` 封装与 `.moc3` 二进制布局全权委托给 MIT 协议的 `zipzi-cmo3` / `zipzi-moc3`。

---

## 3. 核心数据结构与语义映射规范

### 3.1 `AstraCubismIR`（TS → WASM 边界契约）
TS 侧构造一份纯 JSON IR（外加一个 `Map<assetId, Uint8Array>` 压缩 PNG 字节表）传入 WASM，WASM 不触碰磁盘：
- `canvas`: `{ width, height, origin, pixelsPerUnit }`
- `parameters`: 列表，包含 `id`、`name`、`min`、`default`、`max`、`keys`、`isBlendShape`、`groupPath`
- `assets`: 列表，包含 `id`、`width`、`height`、`bounds`（画布定位）
- `parts`: 树形分组，包含 `id`、`parentId`、`name`、`drawOrder`、`offscreen`（用于 KRA 组级 `inheritAlpha` / 组蒙版）
- `deformers`: 层级 `RotationDeformer` / `WarpDeformer`，含 `parentId`、坐标与各 `Parameter` 关键形
- `meshes`: `ArtMesh` 列表，含 `id`、`partId`、`parentDeformerId`、`assetId`、`vertices`、`uvs`、`triangles`、`drawOrder`、`opacity`、`colorBlend`、`alphaBlend`、`clipBy`、`invertMask`、`keyforms`（普通参数网格）、`blendShapes`（相对默认姿态的 Morph 位移增量）
- `physics`: 物理组列表（`id`、`name`、`fps=60`、`gravity`、`wind`、`inputs`、`pendulum`、`outputs`）
- `upstreamDiagnostics`: TS 侧在降级/预检阶段发现的 Astra 专属损失项（合并进最终 `Cmo3Report`）

### 3.2 逐项映射规则

#### A. 原画、KRA 图层栈与透明三角裁剪
1. **真相源选择**：
   - 有完成态 `nine-axis` → 读取 `nine-axis/step09_head-accessories/character-nine-axis.kra`；
   - 否则读取 `shadow/step01_mask/character-shadowed.kra`。
   - 保持 native layer UUID 绑定，与现有 `nine-axis/kra-materials.ts` / `body-nine-axis/kra-materials.ts` 复用同一套图层解析逻辑。
2. **透明外框裁剪（ArtMesh 洁净度）**：
   - 基于 `renderMeshSamples`（[nine-axis-render.js](../.agents/skills/live2d-maker/shared/nine-axis-render.js)）生成基础网格后，逐三角形检查对应图层 Alpha 掩码（先对非零 Alpha 做 `2–4px` 形态学膨胀作为抗锯齿安全边）；
   - 剔除 3 个顶点及内部全部透明的三角形，重压缩顶点表与索引表，再统一在剩余顶点上采样所有 Keyform 与 BlendShape。
3. **混合模式、裁切与 KRA 组级 `inheritAlpha`**：
   - `normal` / `multiply` / `add` → Cubism 5.3 `ColorComposition`（`NORMAL` / `MULTIPLY` / `ADD`）。
   - `clip: { by, invert }` & `role: 'mask'` → Cubism `ArtMesh` Clipping GUIDs + `invertMask`；`role: 'mask'` 部件设为不可见遮罩 Mesh（`opacity = 0` 但参与 Clipping 引用，或遵循 Cubism mask 约定验证真机行为）。
   - `shadows.json` 投影层 → 独立 `ArtMesh`（`MULTIPLY`，`clipBy = receivers`，运动跟随 `caster`）。
   - KRA 非 `passThrough` 组上的 `inheritAlpha` / 组蒙版 / 组不透明度 → 映射到 Cubism 5.3 **Part `Offscreen` 离屏合成** + `AlphaComposition`（如 `ATOP`）。

#### B. 头部与身体九轴（混合变形策略）
1. **刚体旋转（确定走 `RotationDeformer`）**：
   - `headRoll: { pivot, parts }` → 绑定 `ParamAngleZ` 的父级 `RotationDeformer`。
   - `body-nine-axis` 的 `headMount: { nodeId, pivot }` → 承载整颗头部子树（含头部的 `RotationDeformer` 与发丝/脸部节点）的父级 `RotationDeformer` / `WarpDeformer`（由 `evaluateHeadMountPose` 在 `ParamBodyAngleX/Y/Z/lean` 关键点采样生成位置/旋转/缩放）。
   - **避免二次变形**：头部部件先以中性画布坐标进入头部子树，再挂载到 `headMount` 下，绝不在身体和头部重复施加同一变形。
2. **混合模式默认判定规则（`--deformer-mode hybrid`）**：
   - **转 `WarpDeformer`**：位于 `deformers[]` 中、不含 `axisSources`、网格尺寸 `<= 4×4` 且无非线性 `ellipse` 的父级容器变形器 → 转换为 Cubism `WarpDeformer`（自动计算所有子网格在各姿态下的包围盒并外扩余量，确保 Cubism 中不出现子顶点越界警告）。
   - **烘焙为 `ArtMesh` Keyforms**：含 `axisSources`、网格 `> 4×4`（如 `warp/face/jaw` 的 `24×14`）、或直接挂在 `parts[]` 上的局部精修形变 → 用 `evaluatePoints` / `evaluateBodyPoints` 在各参数关键点直接采样顶点位置写入 `ArtMesh` Keyforms。
   - **`parameterInterpolation.x === 'ellipse'`**：在 `ParamAngleX` 自动插密中间键（例如 `[-30, -15, 0, 15, 30]`）采样，平滑逼近椭圆轨迹。
   - 同时保留 `--deformer-mode bake`（除 `headRoll`/`headMount` 外全烘焙，100% 像素保真基线）和 `--deformer-mode fit`（尽力将所有 `WarpGrid` 拟合为 Bézier `WarpDeformer`）供切换对比。
3. **参数区间映射**：
   - 默认模式：将头部 `ParamAngleX`（原 `±30`）、`ParamAngleY`（原 `±25` → 映射至 `±30`）、`ParamAngleZ`（原 `±15` → 映射至 `±30`），以及身体 `ParamBodyAngleX/Y/Z`（原 `±10`）对齐 Cubism 标准范围与标准 ID（`ParamAngleX/Y/Z`、`ParamBodyAngleX/Y/Z`），并在映射参数时同步按比例缩放物理输入 `normalization` 与 `weight`，确保物理响应幅度不变。
   - `--keep-native-ranges` 模式：保留原始 `min/max/keys` 不做端点重映射。

#### C. 物理系统（`physics.json` → BlendShape + 内置物理）
1. **解耦组合爆炸（BlendShape 机制）**：
   - 为每个启用的物理组 `group` 与有效摆段生成合成 BlendShape 参数：
     - 水平/角度摆动段：`ParamPhysics_<groupId>_<seg>`（范围 `[-1, 1]`，默认 `0`）
     - 垂直起伏通道（若启用 `verticalAmplitude` 或 `outputY`）：`ParamPhysics_<groupId>_Y`（范围 `[-1, 1]`，默认 `0`）
     - 果冻挤压通道（`type === 'jelly'`）：`ParamPhysics_<groupId>_Squash`（范围 `[-1, 1]`，默认 `0`）
   - 在静止姿态下调用 [physics.js](../.agents/skills/live2d-maker/shared/physics.js) 的 `swayTransform` / `rigidTransform` / `jellyTransform`，分别在通道 `-1` 和 `+1` 采样顶点相对中性姿态的位移增量，写入对应部件（以及 `followShadows: true` 的关联阴影层）的 **BlendShape `KeyFormMorphTargetSet`**。
2. **摆锤动力学写入 `CPhysicsSettingsSourceSet`**：
   - `type: 'x'` / `'angle'` 的 `inputs`、`pendulum`（`length`/`mobility`/`delay`/`acceleration`）、`outputs` 直接写入 Cubism 物理组，输出目标绑定到上述 `ParamPhysics_*` BlendShape 参数。
   - **物理 Y 轴近似（已知 Cubism 限制）**：`zipzi-cmo3` 源码确认 Cubism `.cmo3` 原生物理仅支持 `X` 和 `Angle` 轴（`SRC_TO_X` / `SRC_TO_G_ANGLE`），不原生支持 `PhysicsAxis::Y`。对于含 `type: 'y'` 输入或内置垂直弹簧 `verticalChannel` 的物理组，拆出一条独立辅助摆锤组以 `ParamAngleY` 作为 `SRC_TO_X` 驱动 `ParamPhysics_<groupId>_Y` BlendShape，同时向诊断报告写入一条 `Loss` 记录（`code: "PHYSICS_Y_APPROXIMATED"`）。

#### D. 严格损失预检清单（`LossPolicy::Reject` 默认行为）
以下各项均在 **读图与编码前** 完成静态检查并返回结构化 `Cmo3Report`；默认 `LossPolicy::Reject` 遇到任意 `Loss` 或 `Blocker` 即拦截并给出清晰修复/降级说明，需显式 `--allow-loss` 放行：

| 诊断 Code | 级别 | 触发条件 | `--allow-loss` 时的降级行为 |
| --- | --- | --- | --- |
| `UNSUPPORTED_NORMAL_DEPTH` | `Loss` | 任务启用了 `normal-depth`（2.5D MToon 动态光照贴图） | 忽略法线/深度贴图，仅导出原画与蒙版阴影 |
| `NONLINEAR_HEAD_COUPLING` | `Loss` | 存在 `secondaryCoupling`（`headXYToZ > 0` 或 `headXToZ != 0`） | 跳过脚本级非线性耦合公式（保留独立 Z 轴） |
| `BODY_SPRING_DYNAMICS` | `Loss` | 身体含 `yDynamics` / `leanDynamics` 弹簧阻尼配置 | 保留静态关键形（`ParamBodyAngleY`/`lean`/`kneeInward`），跳过运行时弹簧 |
| `SQUAT_SHADOW_APPROXIMATED` | `Loss` | 存在 `squatShadow` 程序化腿部阴影 shader | 近似生成绑 `ParamBodyAngleY` 透明度的 `MULTIPLY` 阴影 ArtMesh（或跳过） |
| `PHYSICS_Y_APPROXIMATED` | `Loss` | `physics.json` 使用了 `type: 'y'` 输入、内置垂直弹簧或 `flare` 空气感外扩 | 转为独立 `SRC_TO_X` 摆锤 + BlendShape 近似，忽略非线性 `flare` |
| `ELLIPSE_KEYFORM_SAMPLED` | `Info` | 存在 `parameterInterpolation.x === 'ellipse'` | 插入中间键线性采样逼近（误差 < 0.2px，不触发 Reject） |
| `MOC3_OFFSCREEN_UNSUPPORTED` | `Blocker` / `Loss` | 导出 `.moc3` 时若遇到目标运行时不支持的扩展特性（由 `zipzi-moc3` 预检返回） | 遵循 `zipzi-moc3` 原生预检报告 |

---

## 4. 目录布局与入口契约

### 4.1 代码组织
```text
tools/cubism-wasm/                  # 薄 Rust adapter crate（不加入 JS workspace）
  Cargo.toml                        # 依赖 zipzi-core / zipzi-cmo3 / zipzi-moc3 (MIT, 锁定 commit)
  src/
    lib.rs                          # WASM 导出接口：inspect / encode_cmo3 / encode_moc3
    ir.rs                           # AstraCubismIR serde 类型定义
    convert.rs                      # IR -> zipzi_core::DocumentState 转换
  THIRD-PARTY-LICENSES.md           # 保留 zipzi-2d MIT 版权与许可声明

.agents/skills/live2d-maker/
  cubism-export/                    # TS 编译层 + 预编译 WASM 资产
    wasm/
      astra_cubism_wasm.wasm        # 预编译产物（提交到仓库，普通用户免装 Rust）
    ir-builder.ts                   # KRA + 九轴 + 身体九轴 + 物理 -> AstraCubismIR
    mesh-trim.ts                    # 透明三角形裁剪与安全边膨胀
    physics-bake.ts                 # sway/rigid/jelly BlendShape 采样 + 物理转换
    wasm-runner.ts                  # Node.js WASM 加载器（WASI / 纯内存桥接）
    export-cubism.ts                # 总编排（任务锁、完成态检查、输出写盘、防覆盖）
    cli.ts                          # pnpm export:cmo3 CLI 入口
    tests/                          # 单元测试 + fixtures 回归测试

web/
  server.ts                         # 新增 GET /api/export/cmo3/inspect & GET /api/export/cmo3
  app.js                            # 任务页新增独立「导出 .cmo3」按钮 + 损失预检确认弹窗
  tests/export-cmo3.test.ts         # 工作台 API 契约测试
```

### 4.2 CLI 契约（独立于 `pnpm export`）
在 `.agents/skills/live2d-maker/package.json` 新增脚本 `"export:cmo3": "node cubism-export/cli.ts"`：
```sh
pnpm export:cmo3 --name <任务名> [--dir <运行根目录>] [--output <路径.cmo3 或 目录/.zip>] \
  [--format cmo3|moc3] \
  [--deformer-mode hybrid|bake|fit] \
  [--keep-native-ranges] \
  [--allow-loss] \
  [--inspect-only] \
  [--json]
```
- 复用 `workflow/state.ts` 的 `acquireTaskLock`、`taskStatus`、`readRun`，沿用现有导出安全护栏：任务运行中拒绝导出、禁止符号链接穿越、输出路径不得覆盖或嵌入原任务目录、输出已存在时报错。
- 未加 `--allow-loss` 且存在任意 `Loss` / `Blocker` 时，退出码非 0，返回完整 JSON/中文诊断列表，**不读取全部图层图片、不写入任何目标文件**。

### 4.3 工作台 API 契约
- `GET /api/export/cmo3/inspect?dir=<dir>&name=<name>&format=cmo3|moc3&deformerMode=hybrid`
  - 返回 `{ ok, hasLoss, hasBlocker, diagnostics, summary }`，供前端先展示损失预检清单；
- `GET /api/export/cmo3?dir=<dir>&name=<name>&format=cmo3|moc3&allowLoss=1&deformerMode=hybrid&keepNativeRanges=0`
  - `format=cmo3` 返回 `application/octet-stream`（`<name>.cmo3`）；
  - `format=moc3` 返回 `application/zip`（内含 `.moc3`、`.model3.json`、`.physics3.json`、`.cdi3.json` 与纹理图集 PNG）；
  - 若 `allowLoss` 未启用且存在损失，返回 HTTP `422` + `{ error, report }`，前端弹窗展示损失详情并由用户点击「仍然导出」触发第二次带 `allowLoss=1` 的请求。

---

## 5. 分阶段实施与真机验收清单

### Step 0：WASM 编译可行性验证 & 环境准备（1 天）
1. 锁定 `getzipzi/zipzi-2d` 具体 Git commit，搭建最小 `tools/cubism-wasm` crate。
2. 验证 `cargo build --target wasm32-wasip1 --release`（Node.js `node:wasi` 直接运行）是否能零改动编译 `zipzi-core` + `zipzi-cmo3` + `zipzi-moc3`；如遇到 `zipzi-core` 个别非 WASM 兼容点（如 `uuid`/时间戳），记录并处理最小兼容补丁。
3. 在本机安装 **官方正版 Live2D Cubism Editor 5.3+（Free / Trial 官方安装包）**，准备真机打开验收环境。

### Step 1：TS IR 编译器 + WASM 编码打通（端到端初版，4–5 天）
1. 实现 `mesh-trim.ts`（透明三角裁剪 + 2–4px 膨胀边距 + UV 保持）及单测。
2. 实现 `ir-builder.ts`：
   - 静态分层 + `shadows.json` 裁切 + KRA 组级 `Offscreen`；
   - 头部九轴（混合模式：`headRoll` → `RotationDeformer`，父级简单 `WarpDeformer`，高密/`axisSources` → `ArtMesh` Keyforms，`ellipse` 插密）；
   - 身体九轴（`ParamBodyAngleX/Y/Z`、`lean`、`kneeInward`、`headMount` 挂载、`squatShadow` 近似）；
   - 参数区间默认重映射（`±30` / `±10`）与 `--keep-native-ranges`。
3. 实现 `physics-bake.ts`：`sway`/`rigid`/`jelly` BlendShape 采样 + 摆锤转 `CPhysicsSettingsSourceSet` + 物理 Y 轴近似与诊断。
4. 实现 `tools/cubism-wasm` 转换 `AstraCubismIR -> DocumentState`，打通 `inspect_export`、`encode_cmo3` 和 `zipzi-moc3` 导出，生成预编译 `.wasm`。

### Step 2：真机与自动化验收（2–3 天）
以 [demos/pink-doll](../demos/pink-doll)（完整静态 + 阴影 + 头部九轴 + 头部物理 + 身体九轴）与 [demos/tanuki-girl](../demos/tanuki-girl) 为基准样本：
1. **官方 Cubism Editor 5.3+ 真机测试**：
   - 打开导出的 `pink-doll.cmo3`，核对零报错弹窗、Parts 层级树、纹理清晰度（无 64px UV 漂移）、Clip/Inverted Mask 与 Multiply 阴影、Offscreen 组；
   - 拖动 `ParamAngleX/Y/Z`（9 个极值姿态）与 `ParamBodyAngleX/Y/Z`，截图对照工作台预览，确认无撕裂、无翻折、无父 Warp 越界红框；
   - 打开 Cubism 物理预览窗口测试急转头/歪头/点头，验证 BlendShape 物理摆动自然；
   - 在 Cubism Editor 内点击「导出为 `.moc3`」，验证可顺利二次导出；
   - 同时直接加载本工具导出的 `.moc3` 运行时包，验证 Cubism Viewer / `csmHasMocConsistency` 通过。
2. **4K 内存压测**：使用 4K 多图层样本验证 `wasm32` 峰值内存稳定不 OOM。
3. **自动化测试与检查**：
   - `zipzi-cmo3::import_model` 往返校验测试（验证写出的 `.cmo3` 几何、参数、BlendShape、物理可无损回读）；
   - `LossPolicy::Reject` 拦截测试与 `--allow-loss` 放行测试；
   - 运行 skill 目录 `pnpm check` 与根目录 `pnpm check:web` 全绿。

### Step 3：工作台集成与文档收尾（2 天）
1. 接入 `web/server.ts` 与 `web/app.js` 的预检弹窗 + 独立导出按钮（`.cmo3` / `.moc3`）。
2. 补齐 `web/tests/export-cmo3.test.ts` 与文档说明（含 `THIRD-PARTY-LICENSES.md` 对 `zipzi-2d` MIT 的致谢声明）。

---

## 6. 验收记录

### 6.1 核心交付物与关键修复
- **Rust → WASM 编码器**：[tools/cubism-wasm/](../tools/cubism-wasm/Cargo.toml) 基于 `getzipzi/zipzi-2d`（commit `8267274a27c6252003020725f4c828246af04103`）编译为 Node WASI 模块 [astra_cubism_wasm.wasm](../.agents/skills/live2d-maker/cubism-export/wasm/astra_cubism_wasm.wasm)，同时支持 `.cmo3` 与 Cubism 5.3 `.moc3` 运行时包。
- **TS IR 编译器与工作台/CLI 入口**：[.agents/skills/live2d-maker/cubism-export/](../.agents/skills/live2d-maker/cubism-export/export-cubism.ts) 接入 `pnpm export:cmo3` 与工作台 [web/server.ts](../web/server.ts)（`/api/export/cmo3/inspect`、`/api/export/cmo3`）及 [web/cubism-export-dialog.js](../web/cubism-export-dialog.js)。
- **物理与离屏语义修正**：
  - [physics-bake.ts](../.agents/skills/live2d-maker/cubism-export/physics-bake.ts) 将 Y-down 重力/风力转为 Cubism Y-up（默认 `{ X: 0, Y: -1 }`），消除误报的 `PHYSICS_FORCES` 损失诊断，并按 `1 / (maxAngle * π / 180)` 计算未显式声明角度输出的弧度 `Scale`。
  - [ir-builder.ts](../.agents/skills/live2d-maker/cubism-export/ir-builder.ts) 跳过透传组 `Offscreen`，仅对存在组蒙版、组不透明度、非正常混合、继承透明未裁切子层或混合组隔离的组创建 `Offscreen`（`pink-doll` 从 41 个降至 8 个，`tanuki-girl` 降至 1 个）。

### 6.2 真实样本导出与 WASM Roundtrip 验证（完整 Krita 5.3.5）
- **`pink-doll`（`hybrid` / `--allow-loss`）**：`pink-doll.cmo3`（1 张 `4096×1024` 图集、108 网格、8 Offscreen、34 参数、2 变形器、68 BlendShape、物理开关启用）与 `pink-doll-moc3.zip`（含 `pink-doll.moc3`、`textures/0.png`、`pink-doll.cdi3.json`、`pink-doll.physics3.json`、`pink-doll.model3.json`）均通过 WASM `roundtrip`；`--inspect-only` 无 `--allow-loss` 按预期返回状态码 1 拦截损失且不再包含 `PHYSICS_FORCES`；`pink-doll.physics3.json` 含 `Gravity: { X: 0, Y: -1 }`。
- **`tanuki-girl`（`hybrid` / `fit` / `moc3`）**：`tanuki-girl.cmo3`（1 张 `4096×2048` 图集、131 网格、1 Offscreen、28 BlendShape、11 参数）、`tanuki-girl-fit.cmo3`（47 变形器）与 `tanuki-girl-moc3.zip` 均成功导出并通过 WASM `roundtrip`。

### 6.3 官方 Cubism 5.3.05 真机验证
- **Live2D Cubism Editor 5.3.05（FREE 版打开校验）**：
  - `pink-doll.cmo3` 与 `tanuki-girl-fit.cmo3` 均完成加载（`-- load document end`），日志无模型或序列化 `ERROR`/`Exception`；立绘、阴影裁切、部件树、Offscreen 组与 `fit` 模式变形器（含 `头部挂载`/`头部旋转 Z` 旋转变形器）均正常渲染。
  - 注：使用 FREE 版许可打开时，因包含 4096 宽图集及 5.3 离屏特性，编辑器会弹出 FREE 版限制提示（「纹理数量超过FREE版的限制(1枚)。注意：超过限制后将无法保存文件。」），点击确定后可正常载入预览；PRO / 试用许可下无此保存限制。
- **Live2D Cubism Viewer (for OW) 5.3.05**：加载解包后的 `pink-doll.model3.json`（Cubism Core `06.00.0513` / `SDK5.3/Cubism5.3`）正常渲染立绘且无错误输出。

### 6.4 自动化类型与测试结果
- Skill 目录（[.agents/skills/live2d-maker](../.agents/skills/live2d-maker/package.json)）：`pnpm check` 通过；`pnpm test:cubism` 7/7 通过（含透明三角裁剪、WASM 双向读写、物理 Y-up/Scale、选择性 Offscreen、`bake`/`fit` 与区间重映射、图集打包及 4K 压测）；`physics.test.ts` + `workflow/tests/export.test.ts` 38 通过、0 失败（1 项 Windows 文件符号链接权限用例按环境条件跳过）。
- 仓库根目录：`pnpm check:web` 通过；`web/tests/export-cmo3.test.ts` + `web/tests/export.test.ts` 3/3 通过。
