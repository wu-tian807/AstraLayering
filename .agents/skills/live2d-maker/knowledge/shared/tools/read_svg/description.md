用 `path` 读取本地 SVG 源码，便于复用曲线并核对祖先的变换和填充规则。相对路径以任务根目录为基准。`offset` 是字符偏移，默认 0。`limit` 默认 16000，最多 65536。

返回 `svg`、`totalCharacters`、`sha256` 和 `nextOffset`。后者非空时可继续读取，跨页用 `sha256` 核对版本。`complete` 仅在本次返回了完整源码时为真。
