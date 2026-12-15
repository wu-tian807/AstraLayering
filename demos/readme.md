# 人物分层成果

从角色原图制作人物与衣服的独立图层，补全遮挡，组装角色并绘制阴影。带有 `-old` 的目录保存差异，构建方法见[九轴工程](#九轴工程)。Pink Doll 和 Black Pink Doll 附头部与身体九轴工程，狸猫女孩为新版 4K 人物部件拆分（`part-layering`）。

| 案例 | 成果 | 文件 |
| --- | --- | --- |
| 狸猫女孩 | 新版 4K 人物部件拆分（77 个终止件，三态贝塞尔轮廓 + 5 件直复用 PNG） | [案例](tanuki-girl/README.md) · [矢量预览](tanuki-girl/part-layering/preview.svg) |
| Pink Doll | 60 层人物、11 层衣服，组装、阴影与完整头部九轴 | [案例](pink-doll/README.md) · [KRA](pink-doll/shadow/step01_mask/character-shadowed.kra) |
| Black Pink Doll | 头部 Step10、6DOF 身体 Step08 与基础五官 Step01–Step03（4×4 精细二维嘴形），已按导出打包格式清理中间过程 | [案例](black-pink-doll/README.md) · [五官 KRA](black-pink-doll/facial-rig/step02_clean-overlays/character-facial.kra) · [物理](black-pink-doll/body-nine-axis/step08_body-vtube/physics.json) |
| Pink Doll (old) | 前倾、后仰及依赖的身体 Z 轴差异 | [案例](pink-doll-old/README.md) · [前倾模型](pink-doll-old/body-nine-axis/step06_body-lean/deformers.json) |
| Pink Elf | 70 层人物、32 层衣服，组装与阴影 | [案例](pink-elf/README.md) · [KRA](pink-elf/shadow/step01_mask/character-shadowed.kra) |
| Jianma | 人物与衣服分层、穿戴组装与阴影 | [案例](jianma/README.md) · [KRA](jianma/shadow/step01_mask/character-shadowed.kra) |
| Closed Face | 半身闭眼闭嘴角色，49 个绘画层与阴影 | [案例](closed-face-full-20261026/README.md) · [KRA](closed-face-full-20261026/shadow/step01_mask/character-shadowed.kra) |

KRA 保留可编辑图层，PNG 展示合成结果。下面依次是 Jianma、Pink Doll 和 Pink Elf 的原图、成品与分层展开。

![Jianma 分层展示](../showcase/jianma-reference-composite-exploded.png)

![Pink Doll 分层展示](../showcase/pink-doll-reference-composite-exploded.png)

![Pink Elf 分层展示](../showcase/pink-elf-reference-composite-exploded.png)

## 九轴工程

[Pink Doll](pink-doll/README.md) 保留安装包使用的完整工程，身体九轴到 Body Z。[Black Pink Doll](black-pink-doll/README.md) 从头部 Step09 继续到身体 Step06，可在工作台切换静态验收和跟随预览。两者均可直接打开。

[Pink Doll (old)](pink-doll-old/README.md) 在仓库只保存新增动作、不同的上游模型和必要的回放依赖。在仓库根目录安装项目依赖后运行以下命令，输出目录需要是新目录。

```sh
node scripts/build-demo-versions.mjs --output .run/demo-versions
```

将工作台基准文件夹选为 `.run/demo-versions`，即可分别打开新旧两版 Pink Doll。构建后的工程可单独移动和重新导出。安装包仍只附带 `pink-doll`。

构建脚本只读取清单内的文件。它会验证共享依赖和差异文件的 SHA-256，再用正式导出流程生成旧版。如果新版画稿或动作变化导致依赖不一致，需要核对对应的 `delta.json`。新版补齐动作后，可移除旧版中已被替代的差异，同时保留其他旧动作仍在使用的依赖。
