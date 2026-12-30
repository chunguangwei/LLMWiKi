# LLM Wiki v0.9.6

[GitHub 发布页](https://github.com/chunguangwei/LLMWiKi/releases/tag/v0.9.6) · [图标预览](brand/README.md) · [更新与回退](release-and-update.md)

## 影响复核

- 浅色主题使用靛蓝主按钮和淡蓝选中背景，深色主题采用较亮的雾蓝。链接、键盘焦点、聊天工具和剪藏扩展同步调整。成功提示、文件增删及图谱分类保留语义色。
- 桌面图标、移动端资源、网站图标和扩展资源均从 SVG 母版导出。扩展源码版本与发布包同步。
- 构建与发版流程新增[本地缓存清理](release-and-update.md#构建后自动清理本机缓存)。等待远程发布期间若切换了提交，自动清理会停止。后续 Rust 编译可能耗时更长。
- 本次无知识库格式、索引或模型配置迁移。无需重新摄入资料。

## 验证

本机桌面前端构建通过，前端模拟测试 2,857 项、MCP 测试 25 项和清理回归测试通过。检查了浅色与深色背景下的图标。未调用真实模型。

- 2026-12-30 15:21（北京时间）发布，标签对应提交 `ec6f113`。[三平台 CI](https://github.com/chunguangwei/LLMWiKi/actions/runs/52693727981) 通过。Rust 测试在 macOS 与 Linux 各通过 493 项，Windows 通过 475 项，各忽略 2 项。
- [发布工作流](https://github.com/chunguangwei/LLMWiKi/actions/runs/52695956305) 全部 7 个任务通过。支持 macOS Apple Silicon、Windows x64、Linux x64 与 ARM64，21 个附件均非空。
- 公开 latest.json 返回 0.9.6，13 个条目均指向正式附件，签名字段与对应的 9 份签名文件一致。更新清单、签名文件和扩展 ZIP 的 SHA-256 与 GitHub 记录一致。扩展通过 ZIP 校验，版本为 0.9.6，弹窗和图标与源码一致。未逐个安装或独立验签桌面安装包。
- 本机发布脚本已自动清理 dist 和两个 TypeScript 增量文件，保留运行依赖与 PDFium。GitHub Actions 提示部分操作使用旧版 Node 运行时，本次运行已由平台切换到 Node 24。
