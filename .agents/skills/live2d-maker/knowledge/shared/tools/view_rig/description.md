直接查看当前模型的实际渲染。返回中附图，savedPath 指向原尺寸 PNG。连续片段另附同一次渲染的原速 MP4 路径 videoPath。revision 对应查看的模型版本。

用 frames 排列画面，每次选择一种输入。inspect_paramaters 可查当前有效输入与映射。

- params 直接调节可控参数，适合尚无面捕映射的模型，也可单独观察某个输入的影响。物理输出和本轮锁定项由模型控制。
- signals 输入面捕信号，按当前映射分别应用目标区间、方向、限幅和平滑。一个信号能同时带动多个目标。画幅固定，呈现模型内部的映射和物理。

单张或对照图省略 time。每格从默认值独立求稳，可以添加 label。例如 {"frames":[{"params":{}},{"params":{"ParamAngleX":12}}]}。

连续运动给每个键加 time，单位秒。从零开始，时间递增，相邻键至少间隔一帧。相邻值线性过渡，省略的通道保持上个值，初始参数取模型默认值，初始信号取零。连续片段会在物理求解前叠加待机动画。需要物理或面捕平滑时，末键后保持输入继续求解，图集和视频都覆盖这段回摆。循环待机时最多跟拍 2 秒，其他情况最多跟拍 30 秒。达到上限时返回说明。回中时显式给出回中值。例如 {"frames":[{"time":0,"signals":{"FaceAngleX":0}},{"time":0.25,"signals":{"FaceAngleX":12}},{"time":0.55,"signals":{}},{"time":0.8,"signals":{"FaceAngleX":0}}]}。

一次可给 1–16 个姿势或 2–16 个时间键，输入时长最多 12 秒。求解与视频按每秒 60 帧推进，图集选取关键时刻和过渡。

only 或 hidden 接受图层 UUID、组 UUID 和原画路径前缀。投影随投射与接收部件显隐。crop 可选 full、half、head 或画布边界 [左,上,右,下]。size 为最长边或 [宽,高]。mode 可选 color、edge（青色模型轮廓、橙色参考边）或 wireframe（overlayNodes 选择网格或旋转轴）。reference 可直接给 PNG 路径，局部图用 path 和 bounds 标明画布位置。output 可指定任务内的 PNG 路径。
