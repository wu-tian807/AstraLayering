为待办父组 `parentId` 登记全部直属节点。顶层 `note` 说明拆分或终止依据，保存到父组的 `splitReason`。`children` 最多 64 项。父组本身已是制作单元时传空数组，不能只用一个 `part` 包装它。

每项填写同级唯一的英文 snake_case `name`、可继续拆分的 `kind: "group"` 或终止的 `kind: "part"`，并在 `note` 中说明范围与职责。整体不可见但需要制作的节点标记 `hiddenInReference=true`。完整形体确需超出父轮廓时标记 `outOfParent=true`，在说明中记录方向与依据。两个标记相互独立。

返回 `parentId` 和本批仍待处理的父组列表 `pending`。
