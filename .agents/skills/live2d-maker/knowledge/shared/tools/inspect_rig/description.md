读取当前已保存的 Krita 工程。空参数列出画布、原生图层和组的名称、UUID、路径、父子关系、顺序、显隐、透明度与混合模式。masks 列出直接附着的蒙版，alphaInherit 和 alphaInheritedFrom 显示透明度继承与组内裁切来源。图层边界按已有画布数据提供。

用 pathPrefix 选取一个组或子树，用 targetIds 选择图层或蒙版 UUID。保留原画中的名称和层级。模型编辑时可用返回的 revision 提交下一次修改。
