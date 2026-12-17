从本步原视频按位置取帧，保存原帧、规范化图片和可选的对照叠图。可直接导出已在视频中看准的位置，也可抽取候选帧比较。

video 使用本步提供的方向名。frameIndex 从 0 起，timeSeconds 非负，两者选一个。output 为本选帧步骤内的 PNG，可用绝对路径或相对任务根的路径。候选可放在 candidates/，文件名带方向和位置。工具把原帧存到 frames/ 下，按 output 相对本步骤的子目录和文件名保存，例如 references/left/mid.png 对应 frames/references/left/mid.png。再次写同一路径会覆盖该原帧。

output 等比规范化到裁框大小。offsetX、offsetY 是规范化后的整数像素平移，向右、向下为正，默认 0，露边补灰。原帧保持不变。overlay 指向本步骤内另一 PNG，保存平移结果与正面等权混合的叠图，带正面固定中轴。output 和 overlay 都留在 frames/ 之外。

返回 video、path、rawFrame、frameIndex 或 timeSeconds、size、offsetX、offsetY 及请求的 overlay 路径。可直接沿用这些位置与路径记录选帧。
