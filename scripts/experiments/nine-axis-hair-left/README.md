# Left 头发液化试验

本目录保留基于 tanuki-girl demo 的历史 left 转头试验。试验中的制作入口依赖已移除的 v2 编辑与预览工具。复现制作请使用移除前的版本。离线预览与叠图脚本仍可使用历史成果。

刘海、侧发与后发都可单独优化。原发型、完整头型和转头自然感优先，参考帧只辅助理解转向与空间关系，不要求逐线一致。后发默认保持原形，依靠前侧发相对它的运动与遮挡体现层次；必要时才局部微调。原素材已有的凸台、截断或衔接缺陷应标明，不靠扭曲整片掩盖。

[历史输入模型](https://github.com/wu-tian807/AstraLayering/blob/25cfd46e2bbed0cdc89d9a5c7c68a003823afc13/demos/tanuki-girl/nine-axis/step08_hair/hair-x.json)及其贴图来自旧版 demo。当前 `demos/tanuki-girl` 已替换为完成到阴影的新版本；离线预览时，先在独立检出中恢复上述提交的狸猫女孩归档。准备脚本默认从该归档的 `hair-x.json` 开始。

## 优化目标

一个制作 agent 在同一回合内完成调整与自检。各片头发共用 [优化目标](hair-reference-review.md)：原发型和头型完整，前后发衔接自然、发面有体积，后发尽量少动。edge、blend 和原色模型都是观察手段，参考边线不重合本身不是失败。

## 历史试验的 Agent 比较

`view_nine_axis` 带参考图时默认使用 `mode="edge"`，显式设置 `mode="blend"` 才使用 50% 叠图。两者都提供参考／当前／叠图三联图，并使用 `reference={path:"nine-axis/step08_hair/references/left.png",bounds:[319,-21,774,774]}` 保持画布坐标；不自动平移、缩放或重居中参考。不带参考图时仍是当前模型的原色预览。

- edge 把实际渲染的可见透明轮廓以青色叠到参考上，作为整头和局部几何校对的默认方式；不含棋盘、控制网格或裁剪产生的假边。用 only 单看刘海／近侧发／远侧发，分区放大可靠可见轮廓。
- 内部分束线与高光看当前原色模型，需要时用 blend 辅助。
- 修形后看目标发片与相邻发片的组合，以及 X=0、-7.5、-15、-22.5、-30 的自然过渡。left 参考仅对应 -30°，辅助理解朝向，不要求匹配其轮廓。

## 预览与叠图

以下是侧发实验原有的离线预览与边缘脚本。预览需要 Playwright Chromium 和 PATH 中的 ffmpeg；Python 图片脚本需要 Pillow、NumPy。`compare.py` 还需提供上一版截图的绝对路径；agent 内的 blend/edge 比较不依赖这些离线脚本。

```sh
node scripts/experiments/nine-axis-hair-left/prepare.mjs .run/hair-left-preview --current
node scripts/experiments/nine-axis-hair-left/preview.mjs . .run/hair-left-preview side-hair-left side-hair-rerun
python3 scripts/experiments/nine-axis-hair-left/compare.py .run/hair-left-preview /绝对路径/previous-left.png
node scripts/experiments/nine-axis-hair-left/edge-overlay.mjs . .run/hair-left-preview
python3 scripts/experiments/nine-axis-hair-left/blend.py .run/hair-left-preview
```

叠图中青色是当前模型的边缘，底图是 left 参考，使用同一画布窗口 `[319,-21,774,774]`。
