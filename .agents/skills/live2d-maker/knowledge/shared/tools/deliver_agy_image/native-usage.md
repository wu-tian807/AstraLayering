【Antigravity 原生生图工具】
使用 invoke_subagent 调内置 image-generator。TypeName 为 image-generator，Role 为简短名称，Workspace 选 inherit。Prompt 写完整生图任务、参考图绝对路径、透明度及目标比例。不硬卡 K 档，不拉伸图像，不调用其他服务。
等待子代理完成，再调用 deliver_agy_image 登记其实际返回的本轮 PNG，后续使用登记返回的 savedPath。
