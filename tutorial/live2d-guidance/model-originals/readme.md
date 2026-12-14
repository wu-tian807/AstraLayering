# 模型原件统一入口

> 2026-12-15 更新：仓库内所有第三方 `.moc3` 运行包、原画 PSD 及模型压缩归档已整体移出仓库至本机备份目录，仓库仅保留研究分析、视频、逐帧提取与核对清单（`readme.md`、`manifest.json` 及 `archives/qq-mail-20261009/` 下的文档/校验 JSON）。下文为历史整理记录。

Windows 实际目录：`D:\Resources\workspace\AstraLayering\tutorial\live2d-guidance\model-originals\`。

这里集中保存研究所用原件。原 ZIP 保持原字节；解压模型从既有 `../local-assets/` 复制，保留用户源文件。`local-assets` 是旧副本，本目录是当前统一入口。2026-10-20 按用户要求，将三套解压模型的 35 个原文件、作者说明和两份原 ZIP 纳入 Git，供相关参考资料保存与复现。临时审计和来包目录继续忽略。旧 [manifest.json](manifest.json) 保留 2026-10-08 的原始核对记录，其中 git_policy 是当时状态；当前逐文件哈希与存储状态见 [layering-reference-inventory.json](../layering-reference-inventory.json)。

## QQ 邮箱补齐的官方模型附件 · 2026-10-20

[25 封邮件附件](archives/qq-mail-20261009/README.md)已保存并纳入 Git：Haru、Hiyori、Koharu/Haruto、Mao、Miara、Natori 六套模型的 24 个分卷 ZIP，以及 Momose 完整教程 ZIP。共 254,857,598 字节；25 包 CRC 均通过，六组按序拼接的数据 SHA-256 均与包内原恢复说明相符，分卷齐全。

这是通过 QQ 邮箱取得的原附件，未改写原件。之前记录的 Library 云端容器包本身仍未下载；其官方模型 ZIP 数据现已通过这批邮件补齐，单独的云端研究报告包仍未取得。现有工作流保持原样。

## 本机已完成 · 2026-10-08

| 模型 | 当前位置 | 实际内容 | 来源与许可 |
| --- | --- | --- | --- |
| Milly／米粒 | `milly/` | 13 文件；1 PSD、原画、moc3、运行配置、纹理与表情 | 卡米雷特；包内 `米粒模型说明.txt` 已原样复制，明确禁止二次传播包内任何文件，并限制 PSD 挪用等用途 |
| Lier／修女莉尔 | `lier/` | 11 文件；moc3 与完整运行资源；无 PSD/cmo3/can3 | 作者及原链接未知；包内未找到独立许可，不因免费版名称推定可再分发 |
| 樱桃蛋糕天使 | `cherry-cake-angel/` | 11 文件；moc3、两张纹理、运行配置和附带 motion；无 PSD/cmo3/can3 | 来源及作者未知；既有实际纹理研究记录未经许可不得上传、禁止转卖、仅限购买者等限制，免费版文件名不是许可 |

运行包不等于可编辑 Cubism 工程。Milly 的 PSD 是分层原画，不代表已取得 cmo3。作者完整说明原文保存在受 Git 跟踪的 milly/米粒模型说明.txt，来源和限制描述保留。

| 原 ZIP | 本机源路径 | 体积（字节） | SHA-256 |
| --- | --- | --- | --- |
| `archives/归档.zip` | `C:\Users\22129\Downloads\归档.zip` | 68,562,527 | `dbdba19c2e25eaa163cb6812f6bfe1c5365b986c9d889a1867ab9efc37521a21` |
| `archives/A樱桃蛋糕天使免费版.zip` | `C:\Users\22129\Downloads\Compressed\A樱桃蛋糕天使免费版.zip` | 68,357,883 | `411f1a554c66c35b4aa43a2e860b2e7e492be876be0522cdd02d64b6d1eb7da1` |

两个 ZIP 共 79 条目，全部文件 CRC 通过；有效模型文件 35 个，逐一与旧副本和 ZIP 成员核对 SHA-256。归档包的目录和 macOS 元数据保留在原 ZIP 中，未重复复制到模型子目录。旧 Milly/Lier 清单的 24 项也全部核对一致。

35 个模型文件共 173,246,691 字节、34 个唯一 SHA-256。唯一重复是 Lier 与樱桃天使共用字节的 91 字节 xyplugin 配置；为保留各模型完整文件布局，在各自目录保留其要求的文件名，并在清单标出重复。Milly 与 Lier 共用一份原始 `归档.zip`，不按模型重复保存 ZIP。两份原 ZIP 共 136,920,410 字节。

复核工具：[inventory_model_originals.py](../tools/inventory_model_originals.py)，标准库，只检查两份明确指定的 ZIP 与三套旧本地副本。默认只检查；`--copy` 复制并核对，已有不同字节的目标会报错，不覆盖。

## 云端包：已收到引用，尚未本机导入

| 包 | Library ID | 提供的体积（字节） | 本机状态 |
| --- | --- | --- | --- |
| Oct1–8 原创研究，顶层 `tutorial/live2d-research/` | `libfile_7bf60220b26081919e7f751d83b16682` | 318,778 | 未落地；云端交接称 93 文件，尚未在本机验证 |
| 官方模型原件 part1 | `libfile_265151de70c48191855e783e0b85247e` | 64,787,396 | 未落地 |
| 官方模型原件 part2 | `libfile_19f4930f671881918cf0bb4704605c89` | 66,310,846 | 未落地 |
| 官方模型原件 part3 | `libfile_9920198926288191aa0398e6c55bfb80` | 52,023,926 | 未落地 |
| 官方模型原件 part4 | `libfile_2a1b41dc11448191ac261ca2fe3b8023` | 72,136,343 | 未落地 |

云端交接称四份模型包统一顶层 `model-originals/`，包括 Haru、Koharu/Haruto、Natori、Miara、Hiyori、Momose 教程 PSD、Mao 共七份官方原始 ZIP，以及许可和清单。四包合计 255,258,511 字节；这是交接元数据，不是本机完成证明。

2026-10-08 按当前 Library 技能对五个明确 ID 执行物化准备，得到授权引用与文件元数据。研究包首次下载报 `download failed`；对指定本机目录经相同助手做一次有界重试，明确报 `download failed with HTTP status 403`。没有生成可读的本机包，尚未执行身份扩展属性写入，因此当前阻点不是已证实的 `os.setxattr` 错误。已停止传输；其余四包没有另开绕过路线，也未从云端 `workspace_path` 假定本机存在。

后续需恢复这些 Library 文件的受支持下载访问，再由消费端按当前技能物化并确认可读，校验包内 SHA-256、CRC、许可与安全路径。研究按哈希与已有文件合并；不同字节同名文件保留两版供核对，不覆盖。官方 ZIP 保留原字节并归入本目录；这段为 2026-10-08 的原整理记录；2026-10-20 已取得的三套本机模型和两份原 ZIP 按本文首段纳入版本控制。

指定 `C:\Users\22129\Downloads\natori_arm_research_2026-10-02_publication.zip` 未找到；没有搜索无关 Downloads 子目录。现有研究入口见 [本机研究总索引](../../live2d-research/local-index.md)。
