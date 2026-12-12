按 groupId 发布当前草稿到 <section>/parts/<id>.svg。提交前须看过同一版草稿的 svg 独显与 blend 叠图。编辑工具返回的对应预览也计入，缺哪一种就补哪一种。修改后核对新版。若收到 outsideBox，按该原图坐标检查子组与父轮廓的交界。

传 `reuseExtraction=true` 时，校验当前提取 PNG 与所提交 SVG 的外框和孔洞一致，在不放大的前提下按已配准坐标裁齐到原画布比例，正式发布为 `<section>/parts/<id>.png`；未传或为 `false` 时清理旧的正式 PNG。返回正式 SVG 路径、可选的 `reuseImagePath` 与本层剩余待办 `remaining`。普通子组须在父组轮廓内，`outOfParent` 沿用已登记的越界依据。
