# 身体九轴

## Step01 身体物理

从已完成的头部 `nine-axis/step09_head-physics` 继续。在 skill 目录执行

```sh
pnpm body-nine-axis --name <任务名> --step step01_body-physics
```

使用 `--dir` 指定绝对运行根目录。加 `--dry-run` 查看组装后的制作提示。制作模型沿用 `body_nine_axis_agent_model`。再次执行同一命令可接续中断的会话，已完成的步骤会跳过。

直接继承头部模型、画稿、投影和跟踪映射。补齐 `ParamBodyAngleX/Y/Z` 三个输入，Agent 通过共享工具制作各轴共用的身体物理，也可让已有头发物理响应身体运动。身体内收、下蹲等主姿势留给后续步骤。制作目标见[身体物理知识](../knowledge/body-nine-axis/step01_body-physics/prompts/身体物理表现.md)。

`body-nine-axis/step01_body-physics` 保存累计的 `deformers.json`、`parameters.json`、`physics.json`、`vtube.json` 和本步的 `forms/physics.json`。上游关键形仍引用原步骤文件。可在 Studio 的模型工作台调节身体参数预览。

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
