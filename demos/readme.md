# 人物分层成果

从角色原图制作人物与衣服的独立图层，补全遮挡，组装角色并绘制阴影。带有 `-old` 的目录保存差异，构建方法见[九轴工程](#九轴工程)。Pink Doll 和 Black Pink Doll 附头部与身体九轴工程，狸猫女孩为新版 4K 人物部件拆分（`part-layering`）。

| 案例 | 成果 | 文件 |
| --- | --- | --- |
| 狸猫女孩 | 新版 4K 人物部件拆分（77 个终止件，三态贝塞尔轮廓 + 5 件直复用 PNG） | [案例](tanuki-girl/README.md) · [矢量预览](tanuki-girl/part-layering/preview.svg) |
| Pink Doll | 60 层人物、11 层衣服，组装、阴影与完整头部九轴 | [案例](pink-doll/README.md) · [KRA](pink-doll/shadow/step01_mask/character-shadowed.kra) |
| Black Pink Doll | 完整头身九轴、五官表情、身体物理、面捕与呼吸待机 | [只读成果](black-pink-doll/) · [KRA](black-pink-doll/character.kra) · [物理](black-pink-doll/physics.json) · [面捕](black-pink-doll/vtube.json) |
| Pink Doll (old) | 前倾、后仰及依赖的身体 Z 轴差异 | [案例](pink-doll-old/README.md) · [前倾模型](pink-doll-old/body-nine-axis/step06_body-lean/deformers.json) |
| Pink Elf | 70 层人物、32 层衣服，组装与阴影 | [案例](pink-elf/README.md) · [KRA](pink-elf/shadow/step01_mask/character-shadowed.kra) |
| Jianma | 人物与衣服分层、穿戴组装与阴影 | [案例](jianma/README.md) · [KRA](jianma/shadow/step01_mask/character-shadowed.kra) |
| Closed Face | 半身闭眼闭嘴角色，49 个绘画层与阴影 | [案例](closed-face-full-20261026/README.md) · [KRA](closed-face-full-20261026/shadow/step01_mask/character-shadowed.kra) |

KRA 保留可编辑图层，PNG 展示合成结果。下面依次是 Jianma、Pink Doll 和 Pink Elf 的原图、成品与分层展开。

![Jianma 分层展示](../showcase/jianma-reference-composite-exploded.png)

![Pink Doll 分层展示](../showcase/pink-doll-reference-composite-exploded.png)

![Pink Elf 分层展示](../showcase/pink-elf-reference-composite-exploded.png)

## 九轴工程

[Black Pink Doll](black-pink-doll/) 是当前工作台可直接打开的只读成果，包含完整模型及其实际引用的关键形、表情与动画。[Pink Doll v2](pink-doll-v2/) 提供静态画稿、预览和投影关系。

在工作台把基准目录设为 `demos`，选择 `black-pink-doll` 即可查看模型、面捕映射和待机动画。也可以在仓库根目录运行以下命令，直接从只读成果生成 VTube Studio 运行包。请使用尚不存在的输出路径。

```sh
cd .agents/skills/live2d-maker
pnpm export --format moc3 --dir ../../../demos --name black-pink-doll --output ../../../black-pink-doll-VTS.zip
```

[Pink Doll](pink-doll/README.md) 保留到身体 Body Z，使用旧版任务格式，打开或重新导出时请使用对应版本的程序。

[Pink Doll (old)](pink-doll-old/README.md) 在仓库只保存新增动作、不同的上游模型和必要的回放依赖。在仓库根目录安装项目依赖后运行以下命令，输出目录需要是新目录。

```sh
node scripts/build-demo-versions.mjs --output .run/demo-versions
```

将旧版工作台的基准文件夹选为 `.run/demo-versions`，即可分别打开两版 Pink Doll。构建后的工程可单独移动。

构建脚本只读取清单内的文件。它会验证共享依赖和差异文件的 SHA-256，再按原始字节重建旧版归档和清单。如果新版画稿或动作变化导致依赖不一致，需要核对对应的 `delta.json`。新版补齐动作后，可移除旧版中已被替代的差异，同时保留其他旧动作仍在使用的依赖。
