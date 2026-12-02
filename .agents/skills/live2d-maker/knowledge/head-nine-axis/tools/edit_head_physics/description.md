读取或编辑当前步骤的 `physics.json`。可绑定范围来自已完成的九轴模型。

- `inspect` 返回当前文档（缺失时为空草案）、画布坐标下的部件边界及可随动的投影。
- `replace` 接收完整 `document`；`upsert_group` 按 `group.id` 更新或新增；`remove_group` 按 `groupId` 删除。
- 文档为 `version: 1`、`kind: "physics"`、`fps: 60`、`groups`，可选 `gravity`／`wind`。组包含 `id`、`name`、`inputs`、`pendulum`、`outputs`、`primitives`。输入含 `param/type/weight`（类型 `x/y/angle`），可选 `reflect`、`normalization: {min,center,max}`；摆段含 `length/mobility/delay/acceleration`；输出含 `id/vertex/scale/weight`，可选 `type: angle/x/y`、`reflect`，`vertex` 从 1 起。
- 原语含 `partId`、`type`、`anchor`、`maxAngle`，可选 `followShadows`（默认开）、`outputX`、`outputY`、`verticalAmplitude`。通道可跨组用 `groupId/outputId` 引用。`sway` 支持点或线段锚点，另需单位 `direction`、`fixedRatio`（0–0.7）、`segments`（1–3）；`rigid` 仅接受单点枢轴。
- 写入先校验配置与极限输出下新增的网格翻折，通过后原子替换并返回各组绑定摘要。失败保留原文件。
