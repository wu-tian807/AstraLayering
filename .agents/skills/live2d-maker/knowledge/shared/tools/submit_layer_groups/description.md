用 parentId 指定当前父组，children 列出全部直属下一层节点（英文 snake_case，同级名称唯一），空数组表示当前父组直接作为终止单元。父组 note 记录拆分或终止依据。hiddenInReference 表示需要制作且在参考中整体不可见的结构。outOfParent 用于连续实体或被遮挡后部确实跨出父组轮廓的情况，note 记录越界方向与依据。
