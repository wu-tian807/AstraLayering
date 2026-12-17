# 默认动画与有源物理（`default-motion`）

位于基础流水线末端（默认承接 `facial-rig/step09_expressions`，无五官时自动顺延最新已完成的身体/头部九轴模型），用于规划并补齐角色的呼吸感、有源物理与常驻背景循环动画。

## 步骤划分

| 步骤 | 名称 | 默认模型槽位 | 核心职责 |
| :--- | :--- | :--- | :--- |
| `step01_plan` | 部件盘点与需求分类 | `default_motion_plan`（`gpt-6.3-astra-medium`） | 只读观察角色全身、图层结构、现有参数与物理链，用自然描述产出 `plan.json`（`activeParts` / `motionClips` / `skippedParts`）与 `notes.md`。 |

## 常用命令

在本技能目录执行：

```sh
pnpm default-motion --name my-character
pnpm default-motion --name my-character --step step01_plan
pnpm default-motion --name my-character --resume
pnpm default-motion --name my-character --retry --step step01_plan
```

## 产物

- `step01_plan/`：`source.json`、`plan.json`、`notes.md`
