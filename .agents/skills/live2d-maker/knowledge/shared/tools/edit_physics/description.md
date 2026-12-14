在当前步骤的可编辑范围内创作物理，自动写入原生 physics3、输出参数和加算关键形。使用画布静止坐标，原点左上，向右、向下为正。

- inspect 返回 revision、参数、可绑定图层和 physics.json 的全部原生组 native。bbox 为 [左,上,右,下]。每次写入都传最近的 revision。
- 修改现有物理用 set 的 native 数组。每项给出 id 和要改的字段，可更新 name、inputs、vertices、outputs、normalization。省略的字段保持原值，数组按整项替换。原生权重使用 0–100，同一方向合计不超过 100。驱动也可能出现在纵向响应等后续组，按各组的实际输入检查联动。只改输入不会重画关键形。
- 新建或重做形变用 set 的 groups 数组。每组使用以字母开头的英文数字、下划线或短横线 id，可附 name。组内 primitives 共用摆链，一个图层可以受到多个组的影响。原语直接生成原生组和关键形，inspect 读回编译结果。set 重做同名组时保留其求解位置，新组按提交顺序追加。remove 列出移除的组 id，移除原语主组时同时清理其生成的辅助组。replace 重建本步物理，保留未指名的继承组。所有改动只保存到当前步骤。
- groups 中的 inputs 使用已有 param。type 指摆链怎样受力，与参数名里的轴无关。x 横移支点，y 纵移支点，angle 改变重力相对摆链的方向。沿静止摆杆纵移时，单独的 y 输入通常不会产生摆角。要让起落激起横摆，也可以把起落参数作为 x 输入。纵向起伏使用 y 输入和 verticalAmplitude。
- 同一方向可混合多个参数。原语 weight 在 0–1 之间，reflect 可反向。x、y 的 scale 是输入到极值时根节点平移的模拟距离（再乘权重），与摆长同单位。angle 按 angleRange 计算。组按 physics.json 中的顺序求解。下游组可以读取 inspect 返回的上游输出，也可以在同一次提交里引用前面新建组的输出，例如第一个摆段的 ParamSwing_<组名>_0。
- pendulum 按从根到末端的顺序列出摆段。length 是模拟单位下的摆长，写为原生 radius。mobility（0–1，越大越保留惯性）、delay（响应速度）、acceleration（重力加速度）直接写入原生顶点。三者靠近 1 时响应较快且惯性明显。每段可选 gain 调整相对摆角的输出倍率（默认 1，负值反向），不改变传给下一段的模拟运动。每段独立生成加算关键形。多段的运动沿链传递，后段可以有自己的节奏。
- 每个原语用 partId 指定 UUID 或唯一图层名，anchor 为枢轴点 [x,y]，maxAngle 为单段关键形的摆角范围（度），verticalAmplitude 为纵向幅度（像素）。投影自动跟随投射部件，共用投影按各投射部件的位置混合位移。
  - rigid 围绕单点整块转动，保持形状。maxAngle 大于 0。
  - sway 沿单位向量 direction 渐弯。anchor 也可为横跨根部的两点。必填 fixedRatio（固定比例，须小于 1）、segments（不超过摆链节数），可选 flare（纵向运动时外扩强度）。ends 可指定各段在自由部分的结束比例，严格递增至 1，默认等分。response 可指定每段相对摆角对本层的倍率（默认 1）。两数组长度均为 segments。同一摆链的不同部件可共享上段运动，在下段各自塑形。
  - jelly 绕锚点回弹并挤压伸展。必填 squash，可选 fixedRatio。
- preview 传 motion，按时间连续模拟并返回关键时刻的 PNG 拼图 savedPath，使用 view_bitmap 查看。每个元素是 {"time":秒,"params":参数值对象}，共 2–16 个，从 0 秒起严格递增至多 12 秒，间隔至少 1/60 秒。相邻值线性过渡，省略的参数保持上一值，首帧缺省用默认值。可选 crop、size 和 only 与 view_rig 一致。
- preview 默认显示输入关键时刻。指定 samples（2–16）可独立于输入关键点按时间均匀采样，展示过渡和停稳过程。返回的 peaks 统计整个模拟中各段角度输出在限幅前的最大百分比 percent、峰值时间 time 和超出范围的帧数 clippedFrames。长时间超限会截平运动曲线。结合画面判断，百分比无需追求满值。
- preview 指定 only 时，还会返回 motion.times 和 motion.offsets。后者按图层 UUID 给出各采样时刻网格包围框中心相对同一姿势停稳后的 [dx,dy]，单位为原画像素，向右和向下为正。不可见的样本为 null。用它区分主姿势位移和惯性，结合图像判断旋转、形变与遮挡。
