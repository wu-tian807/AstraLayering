按 groupId 发布当前草稿到 <section>/parts/<id>.svg。提交前建议用预览核对当前草稿的轮廓与边界。

传 `reuseExtraction=true` 时，按已配准坐标裁齐提取 PNG 并发布为 `<section>/parts/<id>.png`（若有擦除则按最终 preserve 软掩膜裁净）；未传或为 `false` 时清理旧的正式 PNG。返回正式 SVG 路径、可选的 `reuseImagePath` 与本层剩余待办 `remaining`。
