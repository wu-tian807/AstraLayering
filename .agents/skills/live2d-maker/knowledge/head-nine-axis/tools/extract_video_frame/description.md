从本步原视频按位置取帧，保存原帧、规范化图片和可选的对照叠图。可直接导出已在视频中看准的目标或中间过渡帧，也可抽取候选帧比较。

video 使用本步提供的方向名（`left`、`up` 或 `down`）。frameIndex 从 0 起，timeSeconds 非负，两者选一个。output 为允许输出目录下由你自拟的 PNG 路径，可用绝对路径、相对任务根的路径或相对输出目录的路径：在 `step02_angles` 中输出目录为共享 `frames/`，正式保存的目标帧与中间过渡帧会随本步交付给后续头发与头饰复用，建议在文件名中直接带上方向、帧位或对应参数键等元数据（例如 `left_f44_x-30.png`、`left_f22_x-15.png`、`up_f30_y25.png`），候选帧与叠图放进 `candidates/` 或 `overlays/` 子目录，不计入正式参考帧；在后续步骤中输出目录为当前步骤工作区，仅在 `frames/` 目录未覆盖某处遮挡转折时补抽。工具把原帧存到输出目录下的 `frames/` 子目录中，按 output 相对路径保存，例如 `left_f44_x-30.png` 对应 `frames/left_f44_x-30.png`。再次写同一路径会覆盖该原帧。

output 等比规范化到 `videos/crop.json` 的裁框大小（与 `videos/upper-body.png` 同尺寸、同坐标）。offsetX、offsetY 是规范化后的整数像素平移，向右、向下为正，默认 0，露边补灰。原帧保持不变。overlay 指向允许输出目录下的另一 PNG（例如 `overlays/left-check.png`），保存平移结果与正面 `videos/upper-body.png` 等权混合的叠图，带正面固定中轴。output 和 overlay 都留在原帧子目录 `frames/` 之外。

返回 video、path、rawFrame、frameIndex 或 timeSeconds、size、offsetX、offsetY 及请求的 overlay 路径。返回的 `path` 可直接作为同画布参考 PNG 传给生图、轮廓预览、拟合与模型渲染对照。
