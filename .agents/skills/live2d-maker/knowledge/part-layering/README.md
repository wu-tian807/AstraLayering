# 人物分件提示词与参考

首次分组 `step08_initial` 交付顶层节点后，每层执行两步。先由 [`step09_outline`](step09_outline/agent.json) 提交完整的三态 SVG，再由 [`step12_children`](step12_children/agent.json) 读取已交付的父组 SVG 并登记直属子节点。下一层沿用同样的两步。

两个步骤均在 `agent.json` 的 `main.initial` 中声明首次调用的通用规则，并以 `main.then` 中的 `{ "id": "layer", "repeat": true }` 声明同一角色会话后续使用的提示词轮次。绘制与拆分各有自己的会话，运行时按当前层的待办节点展开文件列表。

在 `initial` 和可重复轮次中，用原生路径通配符 `prompts/groups/{group}/文件名.md` 加载节点先验。`{group}` 匹配待办 group 或 part 的完整 ID。已有文件按声明顺序组成该节点的附加正文，缺少专项文件时沿用通用规则。每个 ID 独立匹配，父节点的先验只在父节点待办时加载。已有专项文件为空会报错。

## 轮廓与补形

[`step09_outline/prompts/groups/`](step09_outline/prompts/groups/) 收录脸、脸底、头发、后发、手臂、躯干与十根手指的形体先验。手臂与躯干另有各自的关节搭接规则。先验按节点附加形体正文、关节约定和参考图说明，供同一次 SVG 制作使用。

两侧 `arms/arm_left/hand` 和 `arms/arm_right/hand` 下的 `thumb`、`index_finger`、`middle_finger`、`ring_finger`、`little_finger` 各有独立目录。每根手指引用同手掌片 `{uri:part-layering/parts/arms/<side>/hand/palm.svg}`（`<side>` 在文件中写作 `arm_left` 或 `arm_right`）和 `{reference:step09_outline/references/fingers/complete-fingers.png}`。掌片供核对当前角色在原画布上的隐藏根端与搭接位置。Milly 与樱桃的参考板供比较隐藏指身、近端厚度和搭接形态，具体位置和比例由当前角色决定。参考来源见 [`sources.json`](step09_outline/references/fingers/sources.json)。

## 直属拆分

[`step12_children/prompts/groups/`](step12_children/prompts/groups/) 存放脸、眼、手、躯干、腿脚及发区等节点的拆分规则。每次只登记当前节点的直属结构，给每个孩子填写 `kind` 和范围、独立控制等依据，后续绘制从该节点的 `note` 读取职责。`hair`、`hair/bangs`、`hair/back_hair` 的提示词引用 [`step12_children/references/hair/`](step12_children/references/hair/) 的五张结构参考板。

`{reference:…}` 从当前管线的知识目录解析，`{uri:…}` 从本次任务根目录解析。引用在请求正文中展开为路径，由 agent 按需用 `view_bitmap` 或 `preview_svg` 查看。实际请求正文与输入可在对应的 `prompt.md` 和 `request.json` 中查阅。修改提示词或参考图后，已完成且有效的交付继续复用。
