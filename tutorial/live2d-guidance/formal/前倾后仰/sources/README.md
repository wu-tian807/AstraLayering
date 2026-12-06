# 前倾后仰视频与抽帧来源

本目录保存「前倾后仰」专题引用的三段原始 Bilibili 视频（720P MP4）及通过 macOS `AVFoundation` 按固定时间戳提取的关键帧，供后续算法设计、参考板制作与视觉复核溯源。

## 原视频清单

| 文件 | BV 号 | 标题 | 作者 | 时长 | 大小 | SHA-256 | 抽帧目录 |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| [bv1ztwp6desf-body-distance-vs-body-y.mp4](bv1ztwp6desf-body-distance-vs-body-y.mp4) | `BV1ztWp6dESf` | 「前俯后仰」不对应「身体旋转Y」哦！【Live2D小妙招·捕捉】 | 卡米雷特 | `143s` | `12.09 MB` | `edfed8bed92eb814c461bb63f5c228f84185471d00f7a109c4a34b4d24c4e125` | [bv1ztwp6desf-frames](bv1ztwp6desf-frames)（12 帧） |
| [bv1bxn1zgeis-body-lean-tutorial.mp4](bv1bxn1zgeis-body-lean-tutorial.mp4) | `BV1bXN1zGEiS` | 【LIve2D碎片】40秒就会的自然大角度前倾动效 | 曦城城城城城城 | `41s` | `2.90 MB` | `8fb630209796a157c22342e27f011b375ea8109cc5f95455fa200c5d1b6cbd13` | [bv1bxn1zgeis-frames](bv1bxn1zgeis-frames)（9 帧） |
| [bv1s3mwbzesq-fullbody-lean-tutorial.mp4](bv1s3mwbzesq-fullbody-lean-tutorial.mp4) | `BV1S3mwBzESQ` | 【Live2D】近半年做的部分前倾合集 | 海幻Umi | `41s` | `9.45 MB` | `27db7fd301aba654f725d2bf30ca95cc02e46d44d72d404da3c9548a61342b11` | [bv1s3mwbzesq-frames](bv1s3mwbzesq-frames)（16 帧，8 组成对中性／前倾） |

结构化元数据见 [manifest.json](manifest.json)。第三方原视频仅用于本仓库内部学习与方法研究，不作他用。
