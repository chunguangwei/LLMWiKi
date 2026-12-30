# LLM Wiki v0.9.7

[GitHub 发布页](https://github.com/chunguangwei/LLMWiKi/releases/tag/v0.9.7) · [上游问题记录](../UPSTREAM.md) · [更新与回退](release-and-update.md)

## 影响复核

- 网关响应头包含中文等 UTF-8 字符时，桌面端保留原始字节，避免连接测试和入库报错。兼容层只作用于 HTTP 插件响应，不重发请求。固定插件前端版本，升级时需复查兼容层。
- MinerU 云端 API 不再自动携带 WebView 的 Origin。本地服务和外部上传地址沿用已有策略。
- 混合搜索固定向量候选范围和图谱种子。在索引、查询向量和外部评分不变时，增大 topK 可保留已有排序和分数。小 topK 查询可能增加候选处理开销。
- 检查与审阅优先打开目标原文。连续点击时只显示最后选中的文件，切换项目或离开视图后丢弃迟到的响应。缺少研究来源时提示配置，避免意外建页。语义冲突仍由用户编辑。
- Linux 缺少托盘库时跳过托盘初始化，关闭确认允许最小化。知识库格式及配置未变，无需重新摄入。

## 验证

本地干净安装、桌面前端构建、2,863 项前端模拟测试、25 项 MCP 测试和构建清理回归测试通过。两个 npm 依赖审计均未报告漏洞。网关和 MinerU 使用模拟请求，未调用付费服务。

- 2026-12-30 17:24（北京时间）发布，标签对应提交 `aaf89bf`。[三平台 CI](https://github.com/chunguangwei/LLMWiKi/actions/runs/52708099713) 通过。macOS 因托管运行器容量不足重新排队一次。Rust 测试在 macOS 和 Linux 各通过 494 项，Windows 通过 476 项，各忽略 2 项，零失败。
- [发布工作流](https://github.com/chunguangwei/LLMWiKi/actions/runs/52712132354) 的 7 个任务全部通过。macOS Apple Silicon、Windows x64、Linux x64 和 ARM64 的安装包及浏览器扩展已公开，共 21 个非空附件。
- 公开 latest.json 返回 0.9.7。13 个条目的地址均匹配正式附件，签名字段与 9 份对应签名文件一致。清单、签名文件和扩展 ZIP 的 SHA-256 与 GitHub 记录一致。ZIP 完整性、扩展版本、图标及弹窗文件均已检查。未逐个安装或独立验签桌面安装包，未实测缺失托盘库的 Linux 桌面。
- 远程发布成功后，本机监听遇到 GitHub API 超时。恢复检查后自动删除 dist 和两个 TypeScript 增量文件，保留 PDFium 和运行依赖。后续维护脚本加入只读请求重试。
