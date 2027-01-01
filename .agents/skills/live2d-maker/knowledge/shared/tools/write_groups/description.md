在任务根目录保存人物的 `groups.json` 或衣服的 `clothing-groups.json`。传入非空 `groups` 数组，限一层顶级组。每组使用唯一的英文 snake_case `name`、空数组 `groups` 和 `note`。说明可写实体职责、可见范围与遮挡依据，无说明填 `null`。组 ID 取自名称。

返回文件路径 `path` 和组 ID 列表 `ids`。已成功保存的初始分组不能重复覆盖。若轮末发现正式文件缺失或无效，返修时可重新提交。
