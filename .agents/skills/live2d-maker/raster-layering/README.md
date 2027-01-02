# 人物栅格分层与修画

读取[人物分件](../part-layering/README.md)的轮廓、参考、分组与深度。在 Krita 完成绘制、修画和换装素体，交给[穿戴组装](../character-assembly/README.md)。

[安装与前置](../references/setup.md) · [模型方案](../references/model-presets.md)

## 单独运行本 section

从 skill 根目录执行：

```sh
pnpm raster-layering --name my-character --krita /绝对路径/krita --knowledge /绝对路径/knowledge
# 续跑同样带 --krita 与 --knowledge（独立 section 不保存配置）
# 自定义运行根目录时，首次与续跑均追加 --dir
pnpm raster-layering --name my-character --dir /绝对路径/运行根目录 --knowledge /绝对路径/knowledge --dry-run
# 单独核对指定 Krita 入口
pnpm raster-layering --check-krita --krita /绝对路径/krita
```

从任务根读取 `groups.json`、`occlusion.json`、`parts/character/` 和 `base-subject.png`。独立启动时传入 `--krita` 和 `--knowledge`。

三步都在本 section 的私有 Krita 中操作：工作流只准备环境并占名额，agent 通过 `krita` 工具自行启动，section 结束时关闭；私有进程、并发名额与显示见 [Krita 与显示环境](../references/setup.md#krita-与显示环境)。

## 三步交付

| 步骤 | 职责与提示词 | 必需成果 |
| --- | --- | --- |
| step01 | [分层与补全](../knowledge/raster-layering/step01/prompts/01-分层与补全.md)，[review](../knowledge/raster-layering/step01/prompts/01-review.md) 与[返修](../knowledge/raster-layering/step01/prompts/01-repair.md) | `base-character.kra` |
| step02 | [边缘精修](../knowledge/raster-layering/step02/prompts/02-边缘柔化与去锯齿.md)，逐层自检 | `base-character.kra`、`base-character.png` |
| step03 | [素体内衬优化](../knowledge/raster-layering/step03/prompts/03-素体内衬优化.md)，叠加原服装防穿帮并按内衬参考精修 | `base-character.kra`、`base-character.png` |

三步的 agent 都有 `krita` 工具；此外按环节注册的流程工具如下（仅 agent.json 的 tools 声明 `imagegen` 的角色按 harness 提供生图）：

| 环节 | 工具 |
| --- | --- |
| step01 绘制与返修 | `prepare_part_reference`、`edit_groups`、`edit_occlusion`、`upscale_image` |
| step01 review | `annotate_review_regions` |
| step02 | `edit_occlusion` |
| step03 | 无 |

### 人物与衣服绘制的验收

[结构编辑工具](../shared/raster/structure-tools.ts) 在保存前检查分组树、终止部件与深度表的一一对应，以及每件的非空 SVG 引用。修改分组时保留 `hiddenInReference` 和原拆分依据。形体修正直接画入 KRA，分组编辑不改 SVG。终止 ID 改变时一并提供完整深度表。校验失败保留原文件，错误返回当前画师。

画师和返修会话由 [checkedTurn](../shared/harness/checked-turn.ts) 核对必交文件。原地精修时还须保存新的 KRA 内容。缺件等可修复问题在同一工作单元最多返修两次，工具报错不扣次数。视觉审阅另按下方轮次进行。

[Step01 和 Step02 的交付诊断](../shared/raster/part-section.ts) 复查分组、深度和 SVG 引用，发现异常仅记录“结构检查提示”，不触发返修或阻止完成。必交画稿和预览缺失仍会阻止交付。详见[结构回归测试](../shared/tests/structure-tools.test.ts)。

部件原尺寸满足摆放要求时直接使用。需要放大时，可用 [upscale_image](../knowledge/shared/tools/upscale_image/description.md) 等比批量处理，再配准到任务画布。此工具复用[管线准备的 Upscayl CLI](../references/setup.md#超分环境与自动安装)。

素体未换装时 step03 沿用 step02 的 KRA 与 PNG，仍保留独立的步骤提交。需要精修时直接更新 `base-character.kra`，每步提交可单独查看。

step01 的优化主要依靠 reviewer 的框选结果：reviewer 看图确认确定问题，通过 `annotate_review_regions` 生成带编号框、图层说明与同坐标局部对照，返修按这些框逐项修复。可使用本部件自己的原图可见像素覆盖，补绘与覆盖区靠画笔修自然，其他部件的像素各自保留归属。

部件绘画补充位于 step01 的 `prompts/先验/`，由主文档「01-分层与补全」在对应制作环节引用，agent 按需读取。当前[后发上色补充](../knowledge/raster-layering/step01/prompts/先验/后发上色.md)只说明生图办法和基本目标，使用文字先验；制作、保护、检查与交付仍遵循主文档。repair 沿用已有会话，review 职责保持原样。

单部件验证复用 step01 正式 `agent.json` 中的完整提示词组合与工具配置，包括本步正文、绘画先验和共享职责。制作范围由输入的部件集合限定；验证后发时只提供 `back_hair` 的部件数据和对应素材，原样使用正式 step01 要求进行生成、配准、修整、自检与交付。验证不另写制作提示词，不删减正式流程要求；只改变输入范围，才能检验正式 step01 在该部件上的表现。

step02 沿用已确认结构，先把整图与原图并排看，列出部件瑕疵、接缝不足和画风差异的清单，再逐项在所属部件上用 Krita 修画，保持图层结构；结论靠看图，不做像素差异比对。step03 先叠加原服装简化图与当前素体合成图排查穿帮区和可收紧区，再对照男/女内衬参考图（[女款](../knowledge/raster-layering/step03/references/女款内衬参考.png)、[男款](../knowledge/raster-layering/step03/references/男款内衬参考.png)）与已有皮肤，在 Krita 中用画笔手工优化对应部件，按“不穿帮 > 内衬、皮肤完整性和部件连贯性 > 服饰形态贴近参考图”的顺序完成验收交付。默认 agent.json 不声明 imagegen，因此本步不提供生图能力；Codex 原生 imagegen 在启动和恢复会话时均禁用，旧的 `raster_step03_image_model` 配置不能重新开启工具。

每步检查保存重开后的图层和合成效果，程序按实际文件验收。

## step01 审核与修复

画师与审阅者分别使用独立的持久会话。审阅意见和证据保存在对应请求的 `review.json`，并绑定本轮 KRA 版本。首轮通过即结束，要求修改时由原画师修复，再审阅新版本。第二轮仍需修改时，画师修复后结束并记录“已修复，未经再次审阅”。阻断会暂停工作流。

[运行目录与步骤记录](../workflow/README.md#输入产物与续跑) · [继续、恢复与重试](../workflow/README.md#恢复方式)
