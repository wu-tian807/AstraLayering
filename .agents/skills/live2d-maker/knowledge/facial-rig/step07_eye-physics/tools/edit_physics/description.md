本步眼部物理组输入可使用眼部参数（`ParamEyeLOpen` / `ParamEyeROpen`、`ParamEyeLSmile` / `ParamEyeRSmile`、`ParamEyeBallX` / `ParamEyeBallY`）、头部三轴（`ParamAngleX` / `ParamAngleY` / `ParamAngleZ`）以及上游或前序物理输出；上游物理组须保持原样，新组追加在末尾。

- **同源多节串联摆链与量纲**：眼部在画面中虽小，物理求解仍在 `normalization ±10` 的同一模拟空间，切忌因眼睛小就把 `length` 缩成 `1–4` 的短硬摆。同侧眼睑/睫毛共用一条多节串联摆链（前段带眼睑波浪，后段带睫毛甩尾），同侧眼内果冻与光效共用一条高速度保留（高 `mobility`、柔和 `acceleration`）的多节串联摆链，将“瞬时拉伸 → 弹跳分合 → 摇曳 → 尾声明灭”依次挂到由近及远的不同摆节上，即可自然产生协调的波浪相位与绵长余韵，避免拆成一堆各自急停的单节短摆。
- **支持 `opacity` 外观通道**：本地眼部物理关键形组同时支持网格形变与 `opacity`（通过 `edit_form` 的 `set_appearance` 写入）。在 `blend` 模式下，静息不透明度为 `1.0` 的图层向 `[0, 1]` 向下调制明灭，配合位移与缩放即可表现睁眼先蓄暗再闪亮回落与呼吸微闪。
