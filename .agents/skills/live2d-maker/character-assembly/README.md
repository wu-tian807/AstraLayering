# 穿戴组装

将[人物画稿](../raster-layering/README.md)和[衣服画稿](../clothing-raster-layering/README.md)组装成 `character.kra`，对照简化穿衣参考自检，再交给[阴影制作](../shadow/README.md)。未拆衣时直接沿用人物画稿和合成图。

拆衣路线使用 `assembly_agent_model`，默认值见[模型方案](../references/model-presets.md)。

## 单独运行本 section

先准备下表中的人物 KRA、衣服 KRA 与简化穿衣参考，再从 skill 根目录执行。同任务的总调度先停止，保持单一执行入口。该命令调用组装模型并保存穿戴成果：

```bash
# 先检查输入、Krita 和提示词
pnpm character-assembly --name my-character --krita /绝对路径/krita --knowledge /绝对路径/knowledge --dry-run
# 开始组装
pnpm character-assembly --name my-character --krita /绝对路径/krita --knowledge /绝对路径/knowledge
# 续跑（独立 section 不保存配置，仍须带 --krita 与 --knowledge）
pnpm character-assembly --name my-character --krita /绝对路径/krita --knowledge /绝对路径/knowledge
# 自定义运行根目录时，首次和续跑均加 --dir
pnpm character-assembly --name my-character --dir /绝对路径/运行根目录 --krita /绝对路径/krita --knowledge /绝对路径/knowledge
```

默认任务目录是 `<仓库>/.run/<name>/`，独立安装时为 `<skill上一级>/.run/<name>/`。显式 `--dir` 则使用 `<dir>/<name>/`。拆衣路线从同名任务读取以下文件。

| 输入 | 任务目录内的位置 |
| --- | --- |
| 人物素体 | `base-character.kra` |
| 衣服终稿 | `clothing.kra` |
| 简化穿衣参考 | `simplified-subject.png` |

关闭拆衣或素体判定无需拆衣时，仍读取简化穿衣参考，用 `base-character.png` 代替衣服输入，直接复制人物 KRA 与 PNG 为组装成果，跳过组装 Agent。缺少必要输入时在调用前提示具体路径和上游。

默认按原坐标组装，对照简化穿衣参考确认衣装位置。遇到整体偏差时，才统一等比缩放或平移整套衣装。接缝先核对层序和衣片覆盖，局部漏肤确实无法解决时才用可关闭的原生透明度遮罩。[完整绘制提示词](../knowledge/character-assembly/step01/prompts/01-人物与衣服组装.md)

交付 `character.kra`、`character.png`，可选 `final-overall-comparison.jpg`。轮末检查两份必交文件是否为非空普通文件。图层、穿插和合成效果由组装者保存后重开核对。阴影和法线流程按本步骤的提交读取组装稿。

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)

`--dry-run` 检查上游和指定的 Krita、显示本次完整提示词，不调用模型、不写文件。配置与安装见 [SKILL.md](../SKILL.md)。
