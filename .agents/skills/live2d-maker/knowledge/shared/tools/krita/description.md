管理本 section 专属的 Krita。每个 section 最多一个，首次执行脚本时自动启动，section 结束时由框架关闭。Krita 只通过 Python 脚本操作，没有鼠标和可见界面。不要另起其他 Krita 进程，不修改用户的 Krita 配置。

- status：返回 state（stopped / starting / running / crashed）、pid、版本、桥接目录、启动次数；crashed 时附上次退出码和日志末尾。
- start：启动并等到桥接就绪（通常 20–60 秒），已运行时直接返回。
- restart：关闭当前 Krita（包括卡死的）后重新启动。崩溃或被脚本卡死时使用；未保存的文档和 session 变量会丢失，从已保存的 .kra/PNG 重新打开。
- `run` 在 Krita 界面线程执行 `script` 指定的 Python 文件。相对路径从任务根目录解析。`timeout_seconds` 默认 600，可设为 1 至 3600 的整数。返回 `ok`、`result`、输出、错误、提示、对话框和耗时。脚本成功只代表执行完成，磁盘上的 KRA 以实际保存结果为准。

脚本中可直接使用 Krita、krita、BRIDGE（桥接目录）、持续到本 Krita 关闭的 session 字典；把要返回的 JSON 值赋给 result。脚本按提交顺序一个个执行。

对话框会让无人操作的 Krita 卡住。桥接让新建、打开的文档以及 exportImage / saveAs / save 始终处于批处理模式，其他仍弹出的对话框会被自动取消，该次 ok 为 false，dialogs 列出标题。导出参数用 InfoObject 传入，导出后核对文件。失败时先读 hints。

绘制前用 `Krita.instance().activeWindow().addView(doc)` 打开视图，笔刷、颜色、尺寸从 activeView() 设置。Krita 5.3 的 paintLine 使用两个整数 QPoint，第 3、4 个参数是两端压感，每次调用在两点间画直线段；画弧线、发梢、眼线与有机轮廓时，先用贝塞尔或样条按 2–4 px 步长密采样成平滑点列并随首尾渐变设置压感，需要锐利收尖或干净边界时可用抗锯齿 `QPainterPath` 构建 `Selection`（`doc.setSelection(...)`）约束笔触，修完及时取消选区。paintRectangle 和 paintEllipse 使用一个 QRectF。

在部件内部调色、融色时开启 `node.setAlphaLocked(True)`。修外轮廓、去锯齿、修发梢尖端或清理白边与溢出时先 `node.setAlphaLocked(False)`。擦除时同时切到橡皮笔刷（或 `view.setCurrentBlendingMode('erase')`）并开启 `view.setEraserMode(True)`，擦完恢复 `'normal'` 与 `False`。高分辨率画布下做精细修画前，可先在临时预览副本上绘制浅色坐标网格确认像素坐标，再按单个区域绘制并导出 PNG 核对。需要微调部件位置时可直接移动该图层。

后台读取的文档可在当前脚本中用 `doc.close()` 关闭。通过 addView 打开的文档保存完成后，另一次调用 `krita`，通过 `Krita.instance().activeDocument()` 重新取得并确认要关闭的文档，再调用 `close()`。关闭后丢弃它的文档、图层和视图引用。重新打开后先调用 `doc.waitForDone()`，确认 `doc.rootNode()` 不是 None 再继续，视图另行 addView。

也可在 shell 中提交同样的脚本：node <status 返回的 submit> <script.py> --bridge <status 返回的 bridge>。
