查看当前角色的完整合成图与既有骨架信息，并保存身体九轴方案（`plan.json`）。无需提供任何文件路径。

- **查看角色与上下文**：空参调用 `{}` 返回上游真实完整角色合成图、图像尺寸、来自 Step02 `rig.json` 的骨架基础信息（`framing`、`footLock`、`regions`）以及已保存的 `plan`（如有）。如需放大核对面部神态、服饰结构或站姿细节，可只传 `crop: [x, y, width, height]`（原图像素选框）和可选 `scale`（`0.25–8`）。
- **提交方案**：同时传入 `deformationStyle`（`c_sway` / `s_curve` / `upright`）、`binding`（`{ x, z }`，各为 `forward` / `reverse`）与非空 `reason`，工具校验后原子写入 `plan.json` 并返回保存结果。查看参数（`crop` / `scale`）与提交参数不可混用。
