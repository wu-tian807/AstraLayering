在当前步骤的可编辑范围内创作物理，自动写入原生 physics3、输出参数和加算关键形。使用画布静止坐标，原点左上，向右、向下为正。

- inspect 返回 revision、输入参数范围、可用驱动、可绑定图层和当前制作组。bbox 为 [左,上,右,下]。groups 为 null 表示只有原生产物，无法恢复制作组。
- set 传最新 revision 和 groups，按 id 整组新增或替换，remove 可列出要移除的组 id。replace 用完整 groups 重建本步骤物理。每个组用以字母开头的英文数字、下划线或短横线 id，可附 name。组内 primitives 共用同一摆链。一个图层只能直接绑定一次。
- 每组自定 inputs 和 pendulum。inputs 使用已有 param，type 为 x、y 或 angle，每种最多一个。weight 在 0–1 之间，reflect 可反向。x、y 的 scale 是输入到极值时根节点平移的模拟距离（再乘权重），与摆长同单位。angle 使用 angleRange。纵向起伏还需 y 输入和 verticalAmplitude。
- pendulum 是从根到末端的 1–5 个摆段。length 是模拟单位下的摆长，写为原生 radius。mobility（0–1，越大越保留惯性）、delay（响应速度）、acceleration（重力加速度）直接写入原生顶点。三者靠近 1 时响应较快且惯性明显。每段可选 gain 调整相对摆角的输出倍率（默认 1，负值反向），不改变传给下一段的模拟运动。每段独立生成加算关键形。多段的运动沿链传递，后段可以有自己的节奏。
- 每个原语用 partId 指定 UUID 或唯一图层名，anchor 为枢轴点 [x,y]，maxAngle 为单段关键形的摆角范围（度），verticalAmplitude 为纵向幅度（像素），followShadows 默认带动单投射者阴影。
  - rigid 围绕单点整块转动，保持形状。maxAngle 大于 0 且不超过 180。
  - sway 沿单位向量 direction 渐弯。anchor 也可为横跨根部的两点。必填 fixedRatio（固定比例 0–0.7）、segments（1–5 且不超过摆链节数），可选 flare（纵向运动时外扩强度 0–10）。ends 可指定各段在自由部分的结束比例，严格递增至 1，默认等分。response 可指定每段相对摆角对本层的倍率（默认 1，范围 −3 到 3）。两数组长度均为 segments。同一摆链的不同部件可共享上段运动，在下段各自塑形。
  - jelly 绕锚点回弹并挤压伸展。必填 squash（0–0.35），可选 fixedRatio（0–0.7），maxAngle 为 0–45。
- preview 传 motion，按时间连续模拟并返回关键时刻的 PNG 拼图 savedPath，使用 view_bitmap 查看。每个元素是 {"time":秒,"params":参数值对象}，共 2–16 个，从 0 秒起严格递增至多 12 秒，间隔至少 1/60 秒。相邻值线性过渡，省略的参数保持上一值，首帧缺省用默认值。可选 crop、size 和 only 与 view_rig 一致。
- preview 默认显示输入关键时刻。指定 samples（2–16）可独立于输入关键点按时间均匀采样，展示过渡和停稳过程。返回的 peaks 统计整个模拟中各段角度输出在限幅前的最大百分比 percent、峰值时间 time 和超出范围的帧数 clippedFrames。长时间超限会截平运动曲线。结合画面判断，百分比无需追求满值。
