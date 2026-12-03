读取、标定和求解身体骨架。参数和结果均使用源 KRA 的画布像素坐标，X 向右、Y 向下，左右腿的标点与图层归属使用同一套 left/right 标记。工具只写模型数据。

- 不传参数时返回 revision、图层部件、unassigned（待显式归属的图层）、已有 rig 或自动初猜（suggested 为 true）。标准素体部件、投影投射源和 KRA 同组透明度继承层自动解析归属；衣服、饰品及自由命名图层不按名称猜测，须在 rig.assignments 中显式指定后才能求解。
- 写入须带最新 revision。rig 包含 framing、pelvis、chest、neckBase、headPivot。全身须标定两条腿的 hip、knee、ankle、contact，可指定膝盖弯曲方向和过渡 softness。arms 可选。assignments 是以部件 id 或 partId 为键的字典，值为 {region, depth?}，同一层优先采用 id。region 支持 upper_body、pelvis、legs（跨双腿共享 IK）、leg_left、leg_right、arm_left、arm_right、skirt、neck、head_mount；depth 支持 front / mid / back 或像素深度。单独提交 rig 可先校对骨架。
- solveY.down 和 solveY.up 分别对应 -10 和 +10，可分开提交。pelvisDrop 为像素，下蹲取正、上提取负。upperPitch 为 ±12° 内的小幅俯仰，shoulderShift 为肩部像素偏移，skirtFollow 为 0–1。全身 footLock 默认 both，可选 left、right、none；其他构图不启用脚底约束。
- 求解写入 rig.json、body.json 和 deformers.json。在 -5 与 +5 分别独立求解并烘焙。diagnostics.y 返回限幅原因、实际幅度比例、各腿关节角和锁地误差、最小局部面积比和腿间距估计。factor 为 0 表示该方向没有可用运动。
