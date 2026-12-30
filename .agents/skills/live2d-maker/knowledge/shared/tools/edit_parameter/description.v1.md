编辑当前工程的参数和绑定。提交最新 `revision` 和按顺序执行的 `operations`。保存时返回新版本、`applied` 和受影响的 `bindings` 摘要。传 `dryRun: true` 查看 `planned`，不保存。

- `set_parameter` 编辑标准或已有参数，`create_parameter` 新建自定义参数。范围、默认值和键使用参数自身单位。首次绑定标准参数时按目录登记。
- `set_binding` 设置或替换绑定。`primary` 直接定义形状，多轴共用一张交点表。`blend` 相对基准姿势叠加，可指定 `baseKeyIndex` 和限权曲线 `constraints`。更换绑定会清理失去全部引用的本地姿势。
- `keyforms` 按轴顺序用零基索引指向姿势名，例如 `"2,1"` 是第 3、2 键的交点。`rest` 表示原形。复用姿势名保留已有形状，未使用过的名字创建空姿势。默认线性插值，离散切换可设 `step`。越界时默认隐藏主形目标或停用增量，`outOfRange: "clamp"` 保持端点姿势。
- `insert_key` 从当前插值起稿，多轴同步补齐整行或列。`move_key` 移动键值并保留姿势，键序须递增。`remove_key` 删除相应行列。`remove_binding` 解绑。两者均清理失去全部引用的本地姿势。`remove_parameter` 删除已解除引用的自定义参数。
