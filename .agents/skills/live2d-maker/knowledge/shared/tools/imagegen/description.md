生成或编辑 PNG 图像。具体模型、服务和鉴权由工作流配置，调用者无需选择或传入。

prompt 传入完整绘图要求，保持任务给出的绘图提示词。input_images 按顺序传入参考图片的绝对路径；没有参考图时传空数组。background 可为 transparent 或 auto，省略等同 auto。任务要求透明 PNG 时，显式传 transparent。需要指定画幅时，在 prompt 中写明目标宽高比，并优先沿用参考图的比例和部件位置。

transparent 请求的模型适配与背景处理由工具统一完成，调用者仍按任务要求请求透明 PNG，无需选择背景色或自行抠图。auto 保留模型生成的背景。

input_images 和可选的 output_path 都只接受绝对路径，与 Codex 原生生图的参考图规则一致；output_path 指定 PNG 保存位置，省略时使用本步骤默认生图目录。原生 Codex 生图沿用其自身输出路径。返回实际 savedPath（绝对路径）、model、width、height 和 hasAlpha。用已有读图能力检查生成结果；hasAlpha 为 false 时不能声称已经交付透明背景。工具将生成结果写入所选输出路径。接口失败会返回具体原因，不以原图替代生成结果。

如果本轮给出了逐组的 extraction 路径，用该组的 extraction 作为 output_path，供追踪工具读取。
