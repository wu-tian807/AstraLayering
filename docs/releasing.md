# 版本发布

根 `package.json`、`CHANGELOG.md` 和 Git 标签使用同一版本号。新增功能或配置迁移使用次版本；已有行为的修复使用补丁版本。配置迁移在对应版本的更新记录中说明。

## 准备与合入

1. 从最新 `main` 整理发布 PR，更新根版本号与对应更新记录，核对升级操作、README 演示和工作台截图。使用 `codex/release-vX.Y.Z` 或 `release/` 下的分支名，也可以为 PR 加上 `release` 标签。
2. 每个 PR 都要通过 Linux、Windows、macOS 三项 `Quick` 检查。发布 PR 额外运行三项 `Full` 检查。实际构建运行时和安装包由发布工作流执行。
3. 等六项检查通过后再合入。发布工作流核对合入提交与 PR 验证过的 Git 文件树一致，然后创建 `vX.Y.Z` 标签、打包 ZIP 并发布同名 GitHub Release。相同版本已发布时跳过。

普通合入结束于 PR 检查。若合入后的版本文件树缺少匹配的验证结果，可在 `main` 上手动运行 `Publish release`。手动发布会先为选定的提交重跑六项检查。

## PR 合并门禁

在 GitHub 的 `main` 分支规则中要求通过 `Quick (Linux)`、`Quick (Windows)` 和 `Quick (macOS)` 后才能合入。`Full` 由发布流程按需触发，合入发布 PR 前等待三项 `Full`。自动发布会再次核对六项结果和文件树。

| 检查 | 范围 |
| --- | --- |
| Linux Quick | 每个 PR 必跑。两台机器分别运行完整常规工作流测试和工作台测试（含 Chromium 预览）。两组都成功后 `Quick (Linux)` 才通过 |
| Windows / macOS Quick | 当 PR 改动涉及跨平台路径（`.github/`、`scripts/`、`start-workbench.*`、`web/`、`workflow/`、运行时与路径适配层等，见 `.github/ci-scope.mjs`）、带 `cross-platform` / `release` 标签或属于发布分支时执行精简套件（不含 Chromium）；其余纯业务逻辑或提示词 PR 跳过 Win/Mac 机器申请并由汇总步骤直接放行 |
| 三平台 Full | 在各平台运行完整常规工作流和工作台测试，再单独验证大型示例工程与真 Krita |

新测试默认加入普通套件。涉及平台差异的核心回归也应加入 `.github/workflows/pr.yml` 的 Windows 和 macOS 测试清单，并在 `.github/ci-scope.mjs` 中纳入对应源码路径。需要启动真 Krita、读取大型示例工程或构建发布产物的检查放在发布阶段。

## 本地打包

已有标签可直接打包：

```sh
pnpm release:pack vX.Y.Z
```

输出 `.release/AstraLayering-vX.Y.Z.zip`。打包器读取标签中的 Git tree 和 `.gitattributes`，包含工作台、完整 skill、展示图、许可证，以及映射到 `.run/pink-doll` 的默认案例。其他案例、教程和历史资料保留在仓库。

解压后核对版本、默认案例和启动入口。升级安装保留原目录的 `.run/`、`.web/settings.json` 与 skill `.env`。

## 同版本重建

确需替换已发布安装包时，更新 `.github/release-rebuild.json` 的版本、预期标签提交及 Release／资产 ID，并按发布 PR 流程合入。若需手动重验并发布，启用 `Publish release` 的 `rebuild_existing` 选项。普通版本升级不改此文件。
