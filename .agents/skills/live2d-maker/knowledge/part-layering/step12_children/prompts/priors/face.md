## 脸部与脸底（face、face_base）

当前 face 常见直属节点为 face_base（part，正脸轮廓）、eyes、eyebrows、ears、mouth（group）及按结构判断的 nose。左右成对五官先按种类归组，左右各件与眼内、口内结构留给下一层。face_base 只含正脸轮廓（额头、双颊、下颌及下巴），五官下保持连续底色，眼口处不挖洞；耳朵、颈、头发或疑似相邻实体的色片各有归属，父稿联合范围、肤色接近或相互连通都不能据此将其归入脸底。是否另拆后脑 `head_back`（`part`，指这个生物头的脑后，包括一部分侧面，位于脸底、双耳及侧戴饰件之后，正面全遮时标 `hiddenInReference=true`，越出父稿时标 `outOfParent=true`），只看后脑是否已被其他内容（如完整覆盖后脑的 `hair/back_hair`、全包头盔或帽兜后壳）完全覆盖：已被完全覆盖时不拆 `head_back`；未被完全覆盖且存在耳或侧戴饰件夹层时，在 `face` 下与 `face_base`、`ears` 平级拆出 `head_back`，不改变 `face_base` 职责。后续线色处理无需拆结构。

用于表情、需独立显隐的明确腮红可列 blush_left、blush_right（part）；无明确边界的普通脸颊柔红留在脸底。眼下或脸颊边界清晰的痣、心形或星形面纹、色块贴花、创可贴与纹身等随脸前表面及邻近五官滑移和透视压缩，单件列 face_mark 或 cheek_mark 等 part，多件先成组再分列。note 说明位于哪侧眼下或颊面，脸底在其后保持干净连续肤色。

nose 若是统一移动的鼻点或简单鼻线，直接为 part；鼻点、鼻影、鼻梁线转头时确有不同位移才用 group。
