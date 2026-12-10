在本轮 Antigravity 的 `image-generator` 子代理完成后，交付它实际返回的 PNG 文件。参数 `path` 为本轮 PNG 的绝对路径，须位于隔离会话目录或本轮指定交付目录中。工具验证并登记图片，返回后续步骤可用的 `savedPath`，不生成图片，不接受旧图、参考图或伪装成 PNG 的文件。
