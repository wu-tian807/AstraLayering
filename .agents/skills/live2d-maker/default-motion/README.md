# 默认动画与有源物理（`default-motion`）

位于基础流水线末端（默认承接 `facial-rig/step09_expressions`，无五官时自动顺延最新已完成的身体/头部九轴模型），用于规划并制作角色的全身呼吸、有源物理与常驻背景循环动画。

## 步骤划分与模型分工

| 步骤 | 名称 | 默认模型槽位 | 核心职责 |
| :--- | :--- | :--- | :--- |
| `step01_plan` | 部件盘点与分工规划 | `default_motion_plan`（`gpt-6.3-astra-medium`） | 只读观察角色全身、图层结构、现有参数与物理链，按“有源物理 / 纯动画 / 协同 / 跳过”输出 `motion-plan.json`。 |
| `step02_active-idle` | 有源物理与默认动画制作 | `default_motion_active_idle`（`gpt-6.3-astra-high`） | 在**同一个持久化上下文**内分两轮完成：第一轮（`initial`）按 `motion-plan.json` 自主安排顺序逐部件制作呼吸形变、现有物理微风混入与有源物理摆链；第二轮（`motions`）叠着有源物理逐条制作 `role: "idle"` 默认循环动画并做长周期整身联检。 |

## 常用命令

在本技能目录执行：

```sh
pnpm default-motion --name my-character
pnpm default-motion --name my-character --step step01_plan
pnpm default-motion --name my-character --step step02_active-idle
pnpm default-motion --name my-character --resume
pnpm default-motion --name my-character --retry --step step02_active-idle
```

## 产物与导出

- `step01_plan` 通过受控提交工具交付根目录的 `motion-plan.json`。已选择的上游执行保存在计划步骤的 `sources` 中。
- `step02_active-idle` 在任务根更新当前模型、物理、关键形、`motions.json` 与 `animations/`。轮次与会话进度独立保存。
- 步骤状态、Agent 请求和过程图见[运行目录与恢复](../workflow/README.md#输入产物与续跑)。继续保留原会话，恢复从当前进度换会话，重试只撤回目标及受影响的交付。
- Studio 与 Cubism 导出自动优先发现已完成的 `default-motion/step02_active-idle`，并将多条 `role: "idle"` 动画合并为运行时 `animations/idle.motion3.json`，写入 `.model3.json` 与 `.vtube.json` 的 `IdleAnimation`。
