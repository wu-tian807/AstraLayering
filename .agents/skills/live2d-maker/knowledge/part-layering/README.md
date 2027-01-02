# 人物分件提示词与参考

首次分组 `step08_initial` 交付顶层节点后，每层先由 [`step09_outline`](step09_outline/agent.json) 提交三态 SVG 和可选的同形提取 PNG，再由 [`step12_children`](step12_children/agent.json) 读取父组 SVG 并登记直属子节点。下一层沿用同样的两步。

绘制和拆分分别分配会话。同层不同根组可并行绘制，同一根组内的父组批次按序复用绘制会话。两步的 `agent.json` 在 `main.priors` 声明节点 ID 模式和对应文件。`main.initial` 与可重复的 `layer` 轮次都在 `"@priors"` 处插入本轮待办匹配的先验，同一文件每轮插入一次。轮次中更换会话时，用通用初始规则恢复上下文，当前层先验随本轮请求提供。

- [轮廓制作的部位先验](step09_outline/prompts/priors/)涵盖脸底与双耳、头发、肩臂与躯干、手掌和五指。脸底、肩臂、手指参考板用于核对完整形体、隐藏延续与关节余量。手指还对照同侧掌片，参考来源见 [手指参考板](step09_outline/references/fingers/README.md)。
- [直属结构拆分先验](step12_children/prompts/priors/)涵盖脸、五官、发区、躯干、四肢及附件。每轮只登记当前节点的直属结构，并在各子件的 note 记录范围、归属与控制依据。按需查看[五张头发结构参考板](step12_children/references/hair/README.md)。

`{reference:…}` 从当前管线的知识目录解析，`{uri:…}` 从本次任务根目录解析。引用随请求展开为路径，位图可直接打开，精查局部或裁取素材时用 `view_bitmap`，预览 SVG 用 `preview_svg`。实际请求可查 `prompt.md` 和 `request.json`。修改提示词或参考图后，已完成且有效的交付继续复用。
