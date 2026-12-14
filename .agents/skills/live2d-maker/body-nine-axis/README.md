# 身体九轴

## 累计模型流程

从已完成的头部 `nine-axis/step09_head-physics` 继续。在 skill 目录执行

```sh
pnpm body-nine-axis --name <任务名> --from-step step01 --to-step step06
```

用 `--dir` 指定绝对运行根目录，`--step` 选择其中一步，`--dry-run` 查看组装后的制作提示。六步共用 `body_nine_axis_agent_model`。再次执行可以接续中断的会话，跳过已完成的步骤。

| 步骤 | 本步关键形 | 职责 |
| --- | --- | --- |
| `step01_body-y` | `bodyY` | 从原站姿下蹲和起身。屈膝、上身起落和手臂随动共用身体 Y |
| `step02_body-x` | `bodyX` | 从脚、膝和髋部到胸肩的转身透视，按需在 `bodyXY` 补四角差异 |
| `step03_body-z` | `bodyZ` | 侧倾、承重、腰侧伸缩和肩颈衔接 |
| `step04_body-shading` | `bodyShading` | 在独立画稿上制作下蹲接地阴影，按需修补露底与姿态明暗 |
| `step05_body-physics` | `physics` | 头身惯性和交叉微动，手臂到指尖的滞后，可见大腿的局部弹性，衣物、长发和饰物的余动 |
| `step06_body-distance` | `bodyDistance` | 前倾和后仰，独立表现上身靠近、下降和身体透视，保留原来的起落 |

每步继承前一步，保存累计的 `deformers.json`、`parameters.json`、`physics.json`、`vtube.json` 和本步的 `forms/<关键形>.json`。上游关键形仍引用原步骤文件，沿用最新 KRA 与投影。工作台和工具从同一条快照链读取。导出仅带上已完成的步骤。

前三步、物理和前后倾分别在原制作会话中自查。轮次进度保存在步骤内的 `.rounds.json`。自查中断后续跑只接回未完成的轮次。步骤完成标记和会话记录独立保存，轮次记录不随模型导出。

### 输入、姿势与物理

三个身体姿势参数 `ParamBodyAngleX/Y/Z` 范围均为 -10 到 10。负值依次代表向画面左转、下沉、左倾，正值代表右转、起身、右倾。前三步可以直接查看关键形。

Step04 复用头部收尾步骤的画稿继承逻辑。首次启动时复制最近的 `character-nine-axis.kra` 和 `shadows.json`，后续步骤继承此副本。站姿角色的脚底阴影用实际绘图层 UUID 绑定到身体 Y，中位透明，下蹲时从脚下显出并加宽。需要补画时只处理运动暴露的部分。

Step05 在 `vtube.json` 中将各轴 `FaceAngle` 同时映射到 `ParamHeadInput` 和 `ParamBodyInput` 的对应轴。物理制作会话最后一轮用 `reverseX` 与 `reverseZ` 分别选择身体转身和侧倾的默认方向，只切换身体输入的输出区间。原生 `physics.json` 按顺序求解头部、身体和末梢。旋转输入决定停稳姿势，横向支点运动在转头时带出短暂的起伏和侧倾。制作目标见[身体物理知识](../knowledge/body-nine-axis/step05_body-physics/prompts/身体物理制作.md)。

在 `edit_physics` 中单独预览身体起落用 `ParamBodyInputY`。已选图层的 `motion.offsets` 是相对同一输入停稳时的位移，画布向下为正。比较垂手与躯干的偏移差，能分辨下沉时手留在高处、起身时手落在下方的时间差。

Step06 的 `ParamBodyDistanceInput` 经 `BodyDriveDistance` 驱动 `ParamBodyDistance`（-10 到 10 之间独立叠加），`FacePositionZ` 减小对应靠近。Agent 在本步制作前倾与后仰主姿势，并用 `edit_physics` 调节前倾缓冲及复用已有物理组产生余动。其他三轴的静态停稳姿势保持原值。

Step05 还要回看大腿裸露处或紧身袜、腿环勾出的轮廓。起落、换重心和急停都有局部压缩、回弹与收稳，膝踝和脚底保持稳定。

### 在 Studio 调节身体运动

「静态验收」关闭物理与跟随，只显示已制作的各轴。双击滑杆单独归零。「跟随预览」开启物理，用鼠标模拟转头、抬低头，用 Z 滑杆模拟歪头。X、Z 正反绑仅在本次预览切换。完成前倾后两种模式均可直接调节距离。

## 旧版独立流程

在 `.agents/skills/live2d-maker` 目录执行：

```sh
pnpm body-nine-axis --name <任务名> [--dir <绝对运行根目录>] [--krita <Krita可执行文件>] [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--dry-run]
```

准备与身体轴向制作需要 Krita。上游两步完成后，可用 `--step step03_body-plan` 单独运行身体方案，无需提供 Krita。X、Z 各自记录完成状态与会话，使用相同命令可接回该步保存的会话。

### 旧版步骤

| 步骤 | 内容 |
| --- | --- |
| `step01_preparation` | 纯程序确定性准备：读取上游最新 KRA（优先已完成头部九轴引用的工程，缺省 `shadow` / `character-assembly`），只查询身体、脖子（`neck`）、衣物与身体投影的图层 UUID、边界与层序，不导出 PNG、不复制 KRA；自动生成解剖参考线 `guides` 与虚拟整头承载锚点 `head_mount`，交付 `deformers.json`、`body_parts_manifest.json`、`export-record.json`、`source.json`。 |
| `step02_body-y` | 标定骨架并求解 Y 轴，分别烘焙 `-10/-5/0/5/10`。全身默认双脚锁地，半身和胸像使用整体起伏。交付 `rig.json`、`deformers.json` 和 `body-progress.json`。 |
| `step03_body-plan` | 根据完整角色合成图和已标定骨架，选择躯干形变方式和 X、Z 轴各自的头身正反绑，交付 `plan.json`。 |
| `step04_body-x` | 根据方案求解身体 X 轴的五个关键形，通过头身联动预览核对肩颈、腰胯和脚底。交付累计 `deformers.json` 和 `x.json`，制作说明保存到 `notes.md`。 |
| `step05_body-z` | 在 X、Y 累计模型上求解 Z 轴的五个关键形，核对脊柱弧线、手臂垂落、锁脚及头部挂接角度。交付累计 `deformers.json` 和 `z.json`，制作说明保存到 `notes.md`。 |
| `step06_body-lean` | 在 X、Y、Z 累计模型上求解独立前后迫近参数 `ParamBodyDistance`（`+10` 前倾迫近为主表演、`-10` 轻度后仰惯性回弹），支持 `head_mount` 等比缩放与全身锁脚。交付累计 `deformers.json` 和 `lean.json`，制作说明保存到 `notes.md`。 |

## 已就绪工具（供后续 Agent 步骤直接接入）

- **`solve_body_rig`**（[rig-tool.ts](rig-tool.ts) / [schema.json](tools/solve_body_rig/schema.json)）读取骨架初猜、保存校准、烘焙身体 Y 关键形并返回脚底误差与限幅诊断。
- **`plan_body_nine_axis`**（[plan-tool.ts](plan-tool.ts) / [schema.json](tools/plan_body_nine_axis/schema.json)）读取真实合成图、骨架摘要和已保存方案，支持局部裁剪与缩放，提交时原子写入形变方式、头身正反绑和判断理由。
- **`solve_body_x`**（[x-tool.ts](x-tool.ts) / [schema.json](tools/solve_body_x/schema.json)）按已保存的方案和骨架烘焙身体 X 轴，通过检验网格、锁脚精度和腿间距确定可用幅度。Step 04 的局部精修直接编辑累计 `deformers.json`。
- **`solve_body_z`**（[z-tool.ts](z-tool.ts) / [schema.json](tools/solve_body_z/schema.json)）保留上游 X、Y 关键形，按方案烘焙身体侧倾，用网格、锁脚和头部挂接倾角约束行程。模型会保存 `secondaryCoupling` 的随动参数。
- **`solve_body_lean`**（[lean-tool.ts](lean-tool.ts) / [schema.json](tools/solve_body_lean/schema.json)，仅注册在 `step06_body-lean`）保留上游 X、Y、Z、`headCoupling` 与 `secondaryCoupling`，一体化提供带 Y 标尺的中性图读取、独立前后迫近参数 `ParamBodyDistance` 求解烘焙、默认上限落盘（`leanDynamics`）及关键帧/连续帧/头身联动预览，并校验网格、锁脚与 `head_mount` 等比缩放。
- **`edit_body_nine_axis`**（[edit-tool.ts](edit-tool.ts) / [schema.json](tools/edit_body_nine_axis/schema.json)）：
  - 支持多层嵌套组级 Warp（`create_warp` / `reparent` / `remove_warp`），改挂自动保持各轴画布形态。
  - 支持单轴（`x` / `y` / `z`）及两轴组合关键形编辑：`transform`（`translate`、`scale`、`shear`、`rotate`、`origin`）、软选择 `drag`、精确 `points`、`clip`、`bindings`、`interpolation`。
  - 支持 `mirror_pair` 与 `mirror`（同时支持 `axis: "x"` 与 `axis: "z"`，覆盖对称部件与组级 Warp）。
- **`view_body_nine_axis`**（[view-tool.ts](view-tool.ts) / [schema.json](tools/view_body_nine_axis/schema.json)）：
  - 基于原生 KRA `paintStack` 与蒙版裁切渲染单帧或最多 16 帧联系表（`frames`）。
  - 支持 `grid` 网格叠加与坐标回传、`only` / `hidden` / `masks` / `level`（`body` / `full`），以及通过 `head_mount` 联动预览上游已完成头部（`head: {x, y, z}`）。
  - `showRig` 可叠加当前姿态下的骨盆、脊柱、整头接点、腿和锁地线。
  - `coupleHead` 与工作台共用求值规则，显式身体角度优先。模型启用 `Head X/Y → Head Z` 时，`Body X → Body Z` 在水平跟随时保持全幅，随头部上下角度增加按平方衰减，在头部 Y 轴端点让位于 `Head Z → Body Z`。两路次级联动均可通过 `secondaryCoupling: false` 关闭。

## 模型与数据约定

- 数据格式：`version: 2, kind: "body-nine-axis"`，校验与求值见 [body-nine-axis-model.js](../shared/body-nine-axis-model.js)，编辑操作见 [edit.js](edit.js)，渲染见 [body-nine-axis-render.js](../shared/body-nine-axis-render.js)。
- 脖子（`neck`）保留在身体九轴中随身体运动；头部九轴内裁切到 `neck` 的下巴阴影在合体预览时自动按 UUID 映射到变形后的身体 `neck`。
- X、Z 分别沿用身体方案中确定的形变方式和正反绑。各轴烘焙时写入本阶段的 `headCoupling`，Step 05 的累计 `deformers.json` 还保存次级随动参数 `secondaryCoupling`。
