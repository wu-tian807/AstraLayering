# 衣服分件验证记录

自动测试覆盖 preparation 的内置工具请求、缓存及失败恢复、穿插衣片的独立产物与分组调度。[共享交付测试](../shared/tests/part-delivery.test.ts) 对人物和衣服使用相同的越界样例，核对提交、直接写入和恢复的判定，以及中断后按衣片返修、保留合格稿。模型响应使用测试替身，真实生图与视觉质量另行验收。

现已完成 [2026-10-18—19 真实实跑](https://github.com/wu-tian807/AstraLayering/blob/main/demos/jianma/clothing-raster-layering/README.md)：原生 ImageGen 提取衣服，5 层、93 节点、68 个终止 part，最终交给栅格流程生成 KRA。最终深度检查曾两次由外部局部重开跨深度悬绳，再通过原流程制作；这不代表当前代码已具备自动回拆。案例仅保留关键 KRA、过程图片与简要说明，LLM 中间记录保留本地；该历史案例推动的多深度与 step01 拆层协议现已接入，说明见 [共享流程](../shared/README.md#多深度与上游修正)。
