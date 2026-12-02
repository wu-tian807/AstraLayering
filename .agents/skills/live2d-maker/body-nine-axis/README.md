# 身体九轴

沿用头部九轴的 KRA 原生 UUID 绑定与组级 Warp 架构，提供身体三轴（`ParamBodyAngleX`、`ParamBodyAngleY`、`ParamBodyAngleZ`，默认 `±10`）的确定性准备步骤与纯 `edit` + `view` 工具链（不含 `fit` 工具）。

## 独立运行

在 `.agents/skills/live2d-maker` 目录执行：

```sh
pnpm body-nine-axis --name <任务名> --krita <Krita可执行文件> [--dir <绝对运行根目录>] [--step step01_preparation] [--dry-run]
```

## 当前步骤

| 步骤 | 内容 |
| --- | --- |
| `step01_preparation` | 纯程序确定性准备：读取上游最新 KRA（优先已完成头部九轴引用的工程，缺省 `shadow` / `character-assembly`），只查询身体、脖子（`neck`）、衣物与身体投影的图层 UUID、边界与层序，不导出 PNG、不复制 KRA；自动生成解剖参考线 `guides` 与虚拟整头承载锚点 `head_mount`，交付 `deformers.json`、`body_parts_manifest.json`、`export-record.json`、`source.json`。 |

## 已就绪工具（供后续 Agent 步骤直接接入）

- **`edit_body_nine_axis`**（[edit-tool.ts](edit-tool.ts) / [schema.json](../shared/tools/edit_body_nine_axis/schema.json)）：
  - 支持多层嵌套组级 Warp（`create_warp` / `reparent` / `remove_warp`），改挂自动保持各轴画布形态。
  - 支持单轴（`x` / `y` / `z`）及两轴组合关键形编辑：`transform`（`translate`、`scale`、`shear`、`rotate`、`origin`）、软选择 `drag`、精确 `points`、`clip`、`bindings`、`interpolation`。
  - 支持 `mirror_pair` 与 `mirror`（同时支持 `axis: "x"` 与 `axis: "z"`，覆盖对称部件与组级 Warp）。
- **`view_body_nine_axis`**（[view-tool.ts](view-tool.ts) / [schema.json](../shared/tools/view_body_nine_axis/schema.json)）：
  - 基于原生 KRA `paintStack` 与蒙版裁切渲染单帧或最多 16 帧联系表（`frames`）。
  - 支持 `grid` 网格叠加与坐标回传、`only` / `hidden` / `masks` / `level`（`body` / `full`），以及通过 `head_mount` 联动预览上游已完成头部（`head: {x, y, z}`）。

## 模型与数据约定

- 数据格式：`version: 2, kind: "body-nine-axis"`，校验与求值见 [body-nine-axis-model.js](../shared/body-nine-axis-model.js)，编辑操作见 [body-nine-axis-edit.js](../shared/body-nine-axis-edit.js)，渲染见 [body-nine-axis-render.js](../shared/body-nine-axis-render.js)。
- 脖子（`neck`）保留在身体九轴中随身体运动；头部九轴内裁切到 `neck` 的下巴阴影在合体预览时自动按 UUID 映射到变形后的身体 `neck`。
- 不同性格的正反绑策略、前倾轴、手臂姿势与身体物理留待后续步骤按需接入，不写死在准备阶段。
