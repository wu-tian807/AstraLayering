按 groupId 发布当前草稿到 <section>/parts/<id>.svg。可见部件提交前须看过同一版草稿的 svg 与 edge 视图；完全遮挡件（hiddenInReference）须看过 svg 与 blend 视图。编辑工具返回的对应预览也计入，缺哪一种就补哪一种；修改后核对新版。若收到 outsideBox，按该原图坐标检查子组与父轮廓的交界。

传 `reuseExtraction=true` 时，校验最终 SVG 不含待补全区且未超出已配准提取图（纯 erase 清理允许复用，程序按最终 preserve 软掩膜裁净），在不放大的前提下按已配准坐标裁齐到原画布比例，发布为 `<section>/parts/<id>.png`；未传或为 `false` 时清理旧的正式 PNG。返回正式 SVG 路径、可选的 `reuseImagePath` 与本层剩余待办 `remaining`。普通子组须在父组轮廓内，`outOfParent` 沿用已登记的越界依据。
