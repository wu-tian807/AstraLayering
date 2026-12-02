编辑身体九轴模型的组级 Warp 层级、图层绑定与三轴关键形（ParamBodyAngleX、ParamBodyAngleY、ParamBodyAngleZ）。调用 `{}` 返回 revision、作者文件路径、KRA 图层目录、解剖参考线（guides，含画幅、中轴、颈部锚点、腰线与底边）以及全部节点索引。

本工具不依赖外部拟合，直接通过组级 Warp 变形器与控制点编辑完成身体九轴。每个 Warp 变形器按画布坐标承载其全部子变形器和子部件；静态子件和关联投影只需挂入父 Warp 即可自动随动，无须逐件复制关键形。`head_mount` 为虚拟整头承载锚点，挂入上身或颈部 Warp 后，可带动已完成的整套头部九轴无缝跟随身体运动。

`operations` 按顺序批量执行：
- `create_warp`：`id`、`targets`，可选 `name`、`level`（`body`/`clothing`）、`parent`、`bbox`、`cols`/`rows`（默认 2×2）。建立组级父 Warp 并自动挂入 `targets`，保留其已有关键形的画布位置。
- `reparent`：`targets`、`parent`（`null` 解除父级）；`remove_warp`：`id`。调整父子层级并保持各轴画布形态不变。
- `transform`：`id`、角度 `x`/`y`/`z`（默认 0，支持单轴或两轴组合），支持围绕 `origin`（默认当前网格中心）依次执行 `scale:[sx,sy]`、`shear:[shx,shy]`、`rotate`（角度，顺时针为正）与 `translate:[dx,dy]`。适合一步完成扭腰（Z）、转身透视（X）、伸缩（Y）及手臂摆动。
- `drag`：`id`、`x`/`y`/`z`、`row`、`col`、`delta:[dx,dy]`、`radius`。按原画布像素软选择拖点。
- `points`：`id`、`x`/`y`/`z`、`points:[{row,col,to:[x,y]},…]`。按 `view_body_nine_axis` 返回的画布坐标精确定位控制点，工具自动反解父级变形。
- `interpolation`：`id`、`spatial`（`linear`/`smooth`）。
- `mirror_pair`：`targets:[节点A,节点B]`，显式配对左右对称的部件或组级 Warp。
- `mirror`：`targets`、可选 `axis`（`x` 或 `z`，默认 `x`）及角度。按中轴把负向 `X`（或负向 `Z`）形变反射到正向，成对节点取对侧，居中节点取自身；父 Warp 与子件均支持镜像。
- `add_part`：`part`（含 `id`、`uuid` 或 `material:"transparent"`、`bbox` 等）。
- `clip`：`id`、`by:[部件id]`、可选 `invert`；`by:null` 解除裁切。

传 `revision` 可防止并发覆盖；整批通过层级、绑定和防折叠网格校验后才原子保存。图像核对请使用 `view_body_nine_axis`。
