# 头饰左右转面

完成 Y=0 下 X=−30° 与 X=+30° 的头饰。已保存 `nine-axis/step09_head-accessories/character-nine-axis.kra` 与 `nine-axis/step09_head-accessories/accessories.json`。累计发布文件 `nine-axis/step09_head-accessories/deformers.json` 与作者文件一致。

## 原生图层与承载

| 画层 | 原生 UUID | 承载 Warp |
| --- | --- | --- |
| 十字发夹 `hair_clip_upper` | `77fef9ef-da1c-4f8a-86bc-a2bd6d0ce686` | `warp/accessory/clip-upper` |
| 爱心发夹 `hair_clip_lower` | `b6786b57-b967-4d8d-a8b7-2f0a85eadd23` | `warp/accessory/clip-lower` |
| 深发侧饰片 `front_panel` | `30eaf6c2-b6cc-4143-8b00-7b6bc127afb6` | `warp/accessory/ruffle-right` |
| 深发侧主褶边 `ruffle` | `b77dab6f-d734-4587-ad9a-cd25e51f1b5c` | `warp/accessory/ruffle-right` |
| 深发侧后褶 `ruffle::rear_pleat` | `e758a979-b9f1-4b3c-80cb-a199e2e745f2` | `warp/accessory/ruffle-right` |
| 银发侧饰片 `front_flap` | `72f41971-0568-42e7-8788-32726f788d72` | `warp/accessory/ruffle-left` |
| 银发侧主褶边 `ruffled_panel` | `4788fb8f-96b0-46fa-acda-39b8c2f4bd41` | `warp/accessory/ruffle-left` |
| 银发侧后褶 `ruffled_panel::rear_pleat` | `f5470601-7556-4156-b946-e84a7dc298e5` | `warp/accessory/ruffle-left` |

- 发夹各自继承 `warp/bangs/silver`，用四点承载保持十字的直段和爱心的弧度。褶边的共享 Warp 分别继承 `warp/side-hair/dark` 与 `warp/side-hair/silver`，在耳上发面定位，褶边下沿搭住马尾根。远侧饰片随侧发遮住，近侧黑饰片与缎面褶边一起转出。
- 按左转视频中渐露的第二层布边补绘两片后褶，置于原主褶边下、后发和马尾上方。各自沿用所属主褶边的 `partId`，由新层 UUID 独立取样。正面由原褶边覆盖，转向近侧时逐步露出，远侧收在主褶后。两侧马尾和头饰的附加摆动留给物理阶段。
- 重开保存的 KRA，逐项核对了原有 195 个层或蒙版的相对层序、UUID、属性与可读像素。原有 69 个作者节点及各轴源数据与上游一致。新增两层的正面合成差异局限于主褶边下，最大 RGB 差为 3／255，最大 alpha 差为 4／255，按 alpha≥128 取轮廓时逐像素一致。

## 投影

| 投影 | 原生 UUID | 投射者 | 接收者 | Krita 混合与强度 |
| --- | --- | --- | --- | --- |
| 十字发夹投影 | `15c98617-2d46-459a-acb9-47dbbbcb2a04` | `head_accessories/hair_clip/hair_clip_upper` | `hair/bangs/lock_left` | 正片叠底，135／255 |
| 爱心发夹投影 | `03d59598-e66a-4a3b-a79c-aac886836272` | `head_accessories/hair_clip/hair_clip_lower` | `hair/bangs/lock_left` | 正片叠底，122／255 |

两层沿用「投影裁切 / 银色刘海」原生层位，各自跟随对应发夹的 Warp。模型登记了 `shadow.casters`、`shadow.receivers` 和指向银色刘海变形后 alpha 的动态 `clip`。正面与左右端点开关投影后，合成外缘叠图逐像素一致。褶边布面明暗画在本层。已核对 `shadow/step01_mask/shadows.json`，本轮两条头饰投影均已接入，没有待接入身体或衣物的头饰投影记录。

## 对照与检查

- 正面用 `nine-axis/step02_video/upper-body.png`，左端用 `nine-axis/step03_frames/left.png`。用同画布取景叠加可见边界。左转动画 `nine-axis/step02_video/left.mp4` 用于核对褶边显露顺序，并以第 30 帧同坐标核对 X=−15° 的显露量。
- 六份 `source`／`target` 对应点在 `nine-axis/step09_head-accessories/outline/`，均先 `inspect` 核对原生 alpha 与参考，再拟合。左端十字、爱心和远褶的对应点平均误差约为 1.1、1.4、3.5 px。近褶整体拟合后局部收齐了黑饰片和浅褶内沿。左转参考的近褶边折线更锐，后褶浅色露缝更窄。工程保留原缎面纹理和黑布边的弧度。
- 右侧褶边由左右配对镜像起形，再结合银发外弧微调远侧露量。两枚发夹依据原画各自在银色刘海上的挂点及右转切向独立作形。`nine-axis/step09_head-accessories/outline/right-clip-target.png` 是以现有右转发面和发夹原稿制作的目标，素材只提供正面与左转实帧。
- 以统一原画布取景 `[715, 105, 1260, 970]` 核对正面、两端、X=±15° 的饰品独显与脸发饰品原色组合。确认马尾根部的盖量、前后褶搭接、发夹与银发边缘及两层投影。Y=0 下对 X=−30° 至 +30° 每 0.5° 采样本轮 14 个节点的四分网格，未出现翻折。

[五姿态合成与独显](review/motion.png) · [正面轮廓](review/front-silhouette.png) · [左端轮廓](review/left-silhouette.png) · [左转中段轮廓](review/left-transition.png) · [两枚发夹轮廓](review/clip-contours.png) · [发夹投影开关](review/shadows.png)
