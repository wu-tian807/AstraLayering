# 默认动画与有源物理（`default-motion`）

制作全身呼吸、有源物理与常驻循环。`--live` 接续[五官绑定](../facial-rig/README.md)的 `step09_expressions`，在 `step02_active-idle` 完成交付。独立运行时也可使用最新完成的身体或头部九轴模型。

## 步骤划分与模型分工

| 步骤 | 工作内容 | 模型配置键 |
| --- | --- | --- |
| `step01_plan` | 盘点画稿、参数和物理链，为各部件选择有源物理、动画、两者协同或跳过 | `default_motion_plan_agent_model` |
| `step02_active-idle` | 同一会话先做呼吸形变、微风与有源物理，再叠加待机循环并检查全身联动 | `default_motion_active_idle_agent_model` |

默认模型和力度见[模型方案](../references/model-presets.md#默认配置)。在 Studio「动画」逐条切换待机，再到「物理」查看有源与混合分组。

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
- [运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)
- Studio 保留独立的待机轨道。导出运行时包时，多条待机合并为 `animations/idle.motion3.json`，由 `.model3.json` 的 `Motions.Idle` 与 `.vtube.json` 的 `IdleAnimation` 引用。
