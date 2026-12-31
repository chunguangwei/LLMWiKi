# Upstream & Fork

本项目（LLMWiKi）是 [`nashsu/llm_wiki`](https://github.com/nashsu/llm_wiki) 的 fork，实现了 Andrej Karpathy 的「持久化 wiki」模式（[原始 gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)）。

| 项 | 值 |
|---|---|
| Upstream | `nashsu/llm_wiki` `main` 分支（remote `upstream`）|
| 我们的仓库 | `chunguangwei/LLMWiKi`（remote `origin`，Public，自动更新源）|
| Fork 时间 | 2026-05-18（shallow clone；2026-05-20 已 `--unshallow` 补全历史）|
| 最近一次 sync | 2026-10-26（Round 17，上游 `e08cfce` / v0.6.13 与 Round 16 相同，无新提交，无需 merge）|
| License | **GPL v3** — 我们的分发版本同样保持 GPL v3 |
| Upstream 版本号 | `0.6.13`（MinerU 4 V1 API / 预览前进后退导航 / 移除已停止 Ingest 任务 / 自定义 Provider 请求选项扩展 / 概览与 Review 生命周期 / 大文档 Ingest 可靠性）|
| **本 fork 版本** | `0.8.0`（Round 17 新品牌、来源与聊天拖放、剪藏弹窗优化）|

> **Round 3 同步原则（2026-06-23）**：用户指示「冲突处优先采用上游、丢弃我方实现」；独立不冲突的 fork 功能保留。**唯一排除** `d969cd4`（schema 路由，触碰核心 34 类 split/schema 红线）。**需一次测试发版验证**：MCP 资源打包、托盘/开机自启运行时、新的中央预览布局。

> **Round 4 同步（2026-06-29，v0.5.1 → v0.5.3）**：移植 24 个上游提交。
> - **核心**：schema 感知分析（`f714076`+`6085149`）——把项目 schema 注入 stage-1 分析与长文分块分析，让内容能被推荐/路由到正确的 34 类页面类型（手工并入 forked `buildAnalysisPrompt`/`buildChunkAnalysisSystemPrompt`，附 3 个新测试）。
> - **功能**：Brave 搜索 provider（`f6a9413`/`87310cc`/`4756bfe`，hand-merge 因上游仍带我们已移除的 anytxt/deepResearch）；摄取队列 暂停/恢复 + 防启动自动恢复（`c3f66b9`/`2a3747f`/`0e97e22`，`ingest-queue.ts` wholesale + `activity-panel` hand-merge）；Review API（PATCH/批量 resolve）+ 刷新按钮 + 内容稳定 review id（`68800ee`/`d691e41`/`dbf0e72`/`23f21f4`，`api_server.rs`/`review-store.ts` wholesale）；frontmatter 原文 markdown 编辑（`0251863`，保留我方类型选择器+RefreshControls）；CORS 加固（`9a17552`，新增 `cors.rs`）。
> - **稳定性**：取消后停止写入（`006327d`）、PDF 整页扫描图跳过（`00d670b`）、dotfolders 可见（`a126829`/`c70da6a`，但**摄取**仍走 fork 的 `copy_directory` 故仍跳过 dotfiles——保守、与上游 ingest 行为有别）、preset 关闭时清空 llmConfig（`4371975`/`61ece9e`）、自然排序、Firecrawl 对象响应、关系图悬停对比 pill（`e14bbcb`，适配我方 `useIsDarkTheme`）。
> - **范围回退**：上游 wholesale 把 v0.5.3 的 **本地 CLI 隔离特性**（`localCliIsolation`/`codexCliTimeoutMinutes` + `claude_cli_spawn` 新签名）一并带入，但该特性不在本次请求范围、且会破坏未同步的 `claude-cli-transport.ts` 调用契约——故将 `claude_cli.rs`/`preset-resolver.ts`/`llm-provider-section.tsx` 回退到 HEAD，仅重新应用 `4371975`+`61ece9e`（与隔离无关）。连带丢弃纠缠其中的 `8e3d465`（其 MCP 隔离配置 bug 在我方旧版不存在）。
> - **验证**：typecheck ✅ / test:mocks 2126 ✅ / i18n parity ✅ / cargo check ✅ / cargo test --lib 159 ✅。

> **Round 5 同步（2026-06-30，v0.5.3 → v0.6.0）**：`git merge upstream/main`（HEAD `6a5fad0`）。上游本轮对多个核心模块做了**整体重写**（store 层、ingest 管线、theme、lint），按用户既定原则「冲突处优先采用上游、丢弃我方实现」处理，独立不冲突的 fork 功能保留/重新移植。
> - **整体采用上游（wholesale）**：`stores/wiki-store.ts`、`lib/project-store.ts`、`lib/ingest.ts`、`lib/lint.ts`、`lib/theme.ts`、`components/layout/activity-panel.tsx`、`components/chat/chat-panel.tsx`、`llm-providers.ts` 等冲突文件全部采用上游版本。上游新增 **per-project skills 选择**（`ChatPreferences.selectedSkills`/`disabledSkills`）、`activeView` 增加 `"skills"`、lint 链接修复建议、Firecrawl provider。
> - **重新移植的独立 fork 功能**：搜索聚焦导航（`previousView`/`searchFocusRequest`/`requestSearchFocus`）——上游从未触碰、属独立 UX，已重新并入采用上游后的 `wiki-store.ts`（`openPathInPreview`/`openFileInPreview`/`setActiveView` 用 `set((state)=>…)` 追踪 previousView）。
> - **丢弃的 fork 功能（其后端被上游重写导致悬空，按原则丢弃）**：
>   - **Labs 实验特性**（agentIngest / aiLintFix / rawSaveToWiki / indexAnnotations / ingestPreview）——依赖被上游重写的 ingest 管线；删除 `settings/sections/labs-section.tsx`、`components/ingest-preview-dialog.tsx`、`stores/ingest-preview-store.ts`、`lib/raw-from-chat.ts`（`writeBinaryFile` 已从上游 `fs.ts` 移除），并移除 `settings-view.tsx` 的 `labs` 分类与 `App.tsx` 的实验旗标加载块。
>   - **fork lint 增强**（broken-link 去重合并 `affectedPages`、`sources/` 路径排除的 `LintConfig`、`frontmatter-type` 规则、overview 结构页跳过 orphan）——上游 `lint.ts` 重写后丢弃，连带把 `test-helpers/scenarios/lint-scenarios.ts` 回退到上游版本以匹配。
>   - **fork 专属测试**（`ingest-selfheal.test.ts` / `theme.test.ts`（旧 `resolveTheme`/`subscribeToSystemThemeChanges`）/ `activity-panel.format.test.ts`（`formatEta`）/ `raw-from-chat.test.ts`）——测试对象已随上游重写移除，删除。
> - **合并副产物修复**：`graph-view.tsx` 布局辅助函数重复定义（保留 3 参 `graphDataKey`）、`App.tsx` 重复 `applyDocumentZoom`、`settings-view.tsx` 重复 `newMineruConfig`、`settings-types.ts` 重复 `autostart`/`closeBehavior`、`persist.integration.test.ts` 交错重复测试块（统一到 fork 的 `.llm-wiki-local/` 路径 + 上游 skills 字段）、`knowledge-tree.tsx` 未用变量、`file-preview.tsx` 失效的 `"office"` FileCategory、`Cargo.toml` 残留 `<<<<<<< HEAD` 标记、`lib.rs` `start_clip_server(app)` 新签名、`fs.rs` 重复测试函数（采用上游更全面版本）。
> - **保留的惰性 fork 库代码**：`lib/agent-ingest/`、`lib/agent-lint-fix/` 编译通过但已无调用方（Labs UI 已删），暂作 dead code 保留，未扩大删除范围。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2232 ✅（157 文件）/ i18n parity ✅（1026 ↔ 1026 全键对齐）/ cargo check ✅ / cargo test 327 ✅。版本号 `0.6.1` > 上游 `0.6.0`，自动更新降级判定保持有效。
>
> **Round 6 同步（2026-07-14，v0.6.0 → v0.6.3）**：`git merge upstream/main`（HEAD `9b71ade`）。上游本轮 19 个提交，聚焦 agent 检索增强、页内编辑、文件历史与 ingest 修复。
> - **整体采用上游**：新增 `file_history` 模块（`list_file_history`/`restore_file_history`）、`apply_text_selection_edit`/`create_missing_wiki_page` fs 命令、`previewReturnView` + `closePreview` 导航模式、`ChatRetrievalMode` 类型、smart retrieval mode、in-page selection assistant、page links panel、agent file activity、document/media preview expansion。
> - **冲突解决**：15 个冲突文件。
>   - `lib.rs`：合并 fork 的 single-instance guard + 上游的 `apply_linux_webkit_compat_env`；invoke_handler 保留 fork 的 `write_binary_file` + 上游新增 4 个命令。
>   - `fs.rs`：保留 fork 的 `write_binary_file` + 采用上游的 `apply_text_selection_edit`/`create_missing_wiki_page`。
>   - `wiki-store.ts`：合并 fork 的 `previousView`/`searchFocusRequest` + 上游的 `previewReturnView`/`closePreview`。
>   - `persist.ts`：合并 fork 的 `ActivityItem` 导入 + 上游的 `ChatRetrievalMode`。
>   - `changelog.ts`：保留 fork 全部历史，顶部新增 0.6.4 条目（包含上游 v0.6.1 的 highlights）。
>   - `i18n/en.json`/`zh.json`：合并重复的 `editor.refresh` 块到主 `editor` 对象内。
>   - `file-preview.tsx`：合并 fork 的 `useTranslation`/`defaultValue` + 上游的 `useState`；删除重复导入。
>   - `embedding-section.tsx`：移除 fork 的 `setReindex` 调用（上游已内置到 `embedAllPages`）。
>   - README/README_CN/README_JA：采用上游版本。
>   - package-lock.json/Cargo.lock：采用上游版本后重新生成。
>   - `persist.integration.test.ts`：修正路径 `.llm-wiki/chats` → `.llm-wiki-local/chats`。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2274 ✅（160 文件）/ cargo check ✅。版本号 `0.6.4` > 上游 `0.6.3`，自动更新降级判定保持有效。
>
> **Round 7 同步（2026-07-27，v0.6.3 → v0.6.5）**：`git merge upstream/main`（HEAD `4cb17cb`）。上游本轮 68 个提交、125 文件（+7690/−1146），主线是模型配置体系（项目级模型、Chat/Ingest 分路由、多自定义 provider、自定义请求头、流式开关）+ 资料格式扩展（EPUB/MOBI 经新 `ebook.rs`、Org mode、批量 URL 导入）+ 只读原文回答模式 + MCP 会话绑定项目 + embedding 索引加速。
> - **13 个冲突文件，全部 keep-both 或弃我方取上游**：
>   - `Cargo.toml`：版本保留我方线；依赖取上游 `epub 2.1.5`+`mobi`+`html2text`（移入 `[dependencies]` 主表，避免落在 target 段之后），保留我方 single-instance/libc target 段；删除我方旧 `epub = "2"` 注释块。
>   - `fs.rs`：**弃我方自研 epub 提取**（`extract_epub_text`/`xhtml_to_plain_text`/`decode_html_entities` 及 5 个 CJK 回归测试）——上游 `ebook.rs` 用 `html2text` 正确处理 UTF-8，我方实现冗余；采用上游 `EBOOK_EXTS`/`LEGACY_DOC_EXTS`（doc/xls 已上移 OFFICE）与 org 提取；保留上游 org 测试。
>   - `llm-providers.ts`：**保留我方 Azure 双端点修复**（`azureV1`/`azureClassic`/`azureAuthStyle`，v0.6.8–0.6.10 的 404/model/max_completion_tokens 系列），套进上游重构（`mergeLlmRequestHeaders` 自定义请求头 + `buildOpenAiCompatibleBody(..., streaming)` 流式参数）。
>   - `App.tsx`：keep-both——我方 activity 持久化导入 + 上游 `loadCustomLlmPresets`/`loadTaskModelRouting`/`loadProjectLlmOverride`。
>   - `knowledge-tree.tsx`：保留我方 34 类 `TYPE_CONFIG`（labelKey 模式 + dark: 配色），不取上游 `sidebar.typeLabels.*`；删除合并产生的重复 `useTranslation` 导入。
>   - `search-view.tsx`：保留我方 Esc 返回/关闭按钮（搜索聚焦导航），placeholder 改用上游 `search.placeholderWithShortcut`。
>   - `i18n/{en,zh}.json`：keep-both（我方 `editor.refresh`/ingest resume 键 + 上游 `editor.frontmatter`/fileSync 键）；另补上游漏发的 `lint.reconcile*` 5 键（parity 测试抓到）。
>   - `changelog.ts`：弃上游 0.6.4/0.6.1 条目（与我方同号冲突），内容并入我方新 0.6.11 条目。
>   - `package.json`/`tauri.conf.json`/`Cargo.toml`：版本号统一升 `0.6.11` > 上游 `0.6.5`，自动更新降级判定保持有效；`Cargo.lock` 取上游后由 cargo 重新生成。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2368 ✅（165 文件）/ i18n parity ✅ 6/6 / cargo check ✅ / cargo test ✅。

> **Round 8 同步（2026-07-27，v0.6.5 → v0.6.6）**：`git merge upstream/main`（HEAD `98786f6`）。上游本轮仅 1 个发布提交、16 文件（+293/−24）：博查（Bocha）网页搜索 Provider（Agent / Deep Research / API / MCP 均可用）、Ingest 截断定向恢复（自动重新生成缺失 Wiki 文件）、PDF 跨平台预览完善、Windows 计划导入/嵌套路径/盘符与 UNC 路径处理、Clip Server 重试上限 off-by-one 修复。
> - **6 个冲突文件，全部为版本号类**：`package.json`/`package-lock.json`/`Cargo.toml`/`Cargo.lock`/`tauri.conf.json` 保留我方版本线并统一升 `0.6.12` > 上游 `0.6.6`（上游本轮仅 bump 版本号，无依赖变更）；`changelog.ts` 按惯例将上游 0.6.6 条目内容并入我方新 0.6.12 条目，不保留上游同号条目。
> - **自动合并文件语义核查**：`tools.rs`/`ingest.ts`/`web-search.ts`/`clip_server.rs` 合并后与上游完全一致（fork 在这些文件无分歧改动）；fork 的 Azure 修复在 `provider.rs`、搜索聚焦导航在 `wiki-store.ts`，均未受本轮影响、完整保留。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2370 ✅（165 文件）/ cargo check ✅ / cargo test ✅。

> **Round 9 同步（2026-07-28，v0.6.6 → v0.6.7）**：`git merge upstream/main`（HEAD `ad215b5`）。上游本轮 13 个提交、48 文件（+2003/−200）：可恢复摄取队列控制（选择/重启/取消/排序，`ingest-queue.ts` 重写 + activity-panel 批量操作）、有界并发资料解析、可选保留解析后原文 markdown（新 `parsed-source-output.ts`）、reasoning 控制感知 provider（新 `reasoning-capabilities.ts`）、缓冲式 SSE 流错误透出与失败流取消（`llm-client.ts`/`provider.rs`）、归档导出路径穿越加固、GUI 经 login shell 解析 CLI 路径（`cli_resolver.rs`）、研究保存后即可 resolve review。
> - **8 个冲突文件**：5 个版本号类（`package.json`/`package-lock.json`/`Cargo.toml`/`Cargo.lock`/`tauri.conf.json`）保留我方版本线并统一升 `0.6.13` > 上游 `0.6.7`；`fs.rs` 两处冲突均为上游「清理 Rust 警告」的格式性改动（irrefutable-let 包块、删注释），语义相同，取上游；`i18n/{en,zh}.json` keep-both——取上游新的队列控制键（`selectAll`/`restartSelected`/`moveUp` 等）与新文案，保留我方 `resume`/`resuming`/`left`/`resumeTitle`/`reloadWhileRunningConfirm` 5 个断点续传键。
> - **changelog.ts 无冲突**：上游 v0.6.7 发布未写 changelog 条目，按惯例由我方新 0.6.13 条目概括本轮上游内容。
> - **自动合并语义核查**：`llm-providers.ts`（前端）与 `provider.rs`（Rust）均与上游有交叉改动但自动合并成功，fork 的 Azure 双端点修复（`azureV1`/`azureClassic`/`azureAuthStyle`、`is_azure_v1_endpoint`/`include_model` 逻辑）确认完整保留。
> - **合并后修复（cargo 编译错误抓到）**：`fs.rs` 表格块尾部花括号按上游结构调整（`cells.push`/`rows.push` 移入对应内层块）；`provider.rs` 上游新增测试 `generic_custom_gateway_does_not_receive_openai_reasoning_fields` 适配 fork 的 6 参 `openai_like_body`（补 `use_completion_tokens: false`）。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2397 ✅（168 文件）/ cargo check ✅ / cargo test 386 ✅。

> **Round 10 同步（2026-08-12，v0.6.7 → v0.6.8）**：`git merge upstream/main`（HEAD `fa2652e`）。上游本轮 30 个提交、78 文件（+7960/−712）：AnyDoc 文档解析（新 `anydoc = "0.1.6"` 依赖 + `rust-version = "1.88"` 地板）、并发摄取 worker 池（可配置并发数）、流式 Chat API、文件版本历史 opt-in + 上限 + 清理控制、俄语/意大利语界面、设置快捷键（Cmd+,/Ctrl+,）、默认应用打开源文件、原始资料按名称/路径过滤、需认证的本地 MinerU、容忍无效 TLS 证书的受信代理、Linux Search 窗口渲染加固、大型图谱性能。
> - **10 个冲突文件**：
>   - 5 个版本号类保留我方版本线并统一升 `0.6.14` > 上游 `0.6.8`；`Cargo.lock` 冲突块 keep-both（我方 `aes-gcm`/`argon2` + 上游 `anydoc`）。
>   - `changelog.ts`：弃上游 0.6.8 条目（与我方 0.6.13 位置冲突），内容并入我方新 0.6.14 条目。
>   - `App.tsx`：keep-both——上游 `useGlobalShortcut`（Cmd+, 开设置）+ 我方 zoom 注释块。
>   - `search-view.tsx`：保留我方搜索聚焦导航（`inputRef`/Esc 返回/关闭按钮），采用上游删除 `autoFocus` 的 Linux 加固——首屏聚焦改由 `searchFocusRequest` effect 在挂载时兜底。
>   - `i18n/{en,zh}.json`：keep-both（上游 `openExternal*` + 我方 reingest/vision 等键）。
> - **i18n parity 修复**：上游新增 `it.json`/`ru.json` 只覆盖上游键集，我方 321 个 fork 专属键（chat 搜索、find 栏、editor refresh、update banner 等）在两新语言中缺失——以英文值为兜底补齐（未翻译），parity 测试恢复 6/6。
> - **合并后修复**：`provider.rs` 上游 4 个新测试适配 fork 的 6 参 `openai_like_body`（补 `use_completion_tokens: false`）；上游 o-series/GPT-5 的 `max_completion_tokens` 转换由 `adapt_openai_strict_completion_body` 统一处理，与 fork 的 Azure v1 参数共存不冲突。本轮曾因磁盘 99% 满导致 `cargo test` 链接失败，`cargo clean` 释放 37.5G 后重建通过。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2440 ✅（171 文件）/ i18n parity ✅ 6/6 / cargo check ✅ / cargo test 411 ✅。

> **Round 11 同步（2026-08-17，v0.6.8 → v0.6.9）**：`git merge upstream/main`（HEAD `723e259`）。上游本轮 14 个提交：单页 Wiki 向量索引 API + MCP 工具（新 `page_embedding` 命令模块，安全增量更新）、回答上下文详情面板（上下文大小/分类引用/图谱证据）、应用内对话框全面替换系统原生对话框（新 `app-dialog-store`）、结构化 lint 规则、项目对话框操作小窗口可见性、默认 auto 语言下 CJK 页面保留中文文件名、Ingest 保留结构化资料数据（DDL/schema/表格）、定时导入误清理已排除来源修复、页面嵌入修订加固。
> - **12 个冲突文件**：
>   - 5 个版本号类（`package.json`/`package-lock.json`/`Cargo.toml`/`Cargo.lock`/`tauri.conf.json`）保留我方版本线并统一升 `0.6.15` > 上游 `0.6.9`。
>   - `commands/mod.rs`：keep-both（我方 `package` + 上游 `page_embedding`）。
>   - `App.tsx`/`about-section.tsx`：keep-both——我方 `app-repo` 引用 + 就地更新逻辑（`runInPlaceUpdate`/`relaunchApp`/进度状态机），上游 `useAppDialog`。
>   - `knowledge-tree.tsx`：采用上游 `useAppDialog` 导入（`useTranslation` 我方行 2 已有，去重）；body 自动合并已正确带入 `appDialog.alert` 删除失败提示。
>   - `i18n/{it,ru}.json`：keep-both——上游压缩格式的 `common` 键（新增 `ok`/`confirm`/`notice`）+ 我方 `layout`/`errors` 段落。
>   - `changelog.ts`：弃上游 0.6.9 条目（其内容大半为上轮 0.6.8 回顾，我方 0.6.14 已覆盖），仅将本轮新内容并入我方新 0.6.15 条目。
> - **自动合并语义核查**：`wiki-store.ts` 搜索聚焦导航（`searchFocusRequest`）、`llm-providers.ts` 前端 Azure 双端点修复（`azureV1`/`azureClassic`/`azureAuthStyle`）、`provider.rs` Azure 逻辑均完整保留、未受本轮影响。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2456 ✅（174 文件）/ i18n parity ✅ 6/6 / cargo check ✅（2 个 fork 预存 dead-code 警告，非本轮引入）/ cargo test 422 ✅（2 ignored）。

> **Round 12 同步（2026-08-21，v0.6.9 → v0.6.10）**：`git merge upstream/main`（HEAD `889789c`）。上游本轮 20 个提交、45 文件（+1725/−185）：按来源筛选知识（`knowledge-source-filter.ts`）、Review 批量 Deep Research + 已完成/失败研究任务重跑（`research-store.ts` 重构）、MinerU 3.0–3.2 后端名兼容、图片描述遵循输出语言、导入跳过文件详细报告、大规模重复扫描分批、Deep Research wikilink 规范化、Agent 路由 chat 模型进后端、隐藏 agent router 诊断、自定义模型无 temperature 重试、DeepSeek agent 任务关 thinking、德语误判修复。
> - **7 个冲突文件**：5 个版本号类保留我方版本线并统一升 `0.6.16` > 上游 `0.6.10`；`knowledge-tree.tsx` keep-both（上游 `useMemo`/`selectedSource` 来源筛选 + 我方 localStorage 持久化 `expandedTypes`）；`changelog.ts` 弃上游 0.6.10/0.6.9 条目头，内容并入我方新 0.6.16 条目。
> - **合并后修复**：`provider.rs` 上游新测试 `deepseek_v4_structured_tasks_disable_thinking` 适配 fork 的 6 参 `openai_like_body`（补 `use_completion_tokens: false`，同 Round 9/10 模式）。
> - **README 补齐**：外层 `README.md` 功能一览补 v0.6.5–v0.6.10 的 11 行新功能（项目级模型配置 / EPUB+MOBI+Org / 只读原文 / AnyDoc / 摄取队列控制 / MinerU API / 流式 Chat API+MCP / 上下文详情面板 / 批量 Deep Research / 来源筛选），修正 Rust 1.88+、i18n 四语言、测试数 ~2500、网页搜索 provider 列表（含博查）。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2501 ✅（177 文件）/ cargo check ✅ / cargo test 424 ✅（2 ignored）。

> **Round 13 同步（2026-08-25，v0.6.10 → v0.6.11）**：`git merge upstream/main`（HEAD `e808211`）。上游本轮 8 个提交、36 文件（+380/−78）：可配置 Ingest 推理强度（`c99a26d`，替代硬编码关闭）、Claude CLI Provider 测试参数保留、原始资料自然数字排序、切换项目时旧资料条目闪现修复、源码构建文档（protoc + mcp-server 步骤）。
> - **6 个冲突文件**：5 个版本号类保留我方版本线并统一升 `0.6.17` > 上游 `0.6.11`；`changelog.ts` 弃上游 0.6.11/0.6.10 条目头，内容并入我方新 0.6.17 条目。功能代码全部自动合并，无需手工介入。
> - **README 补齐**：外层 `README.md` 功能一览补「可配置 Ingest 推理强度」一行。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2512 ✅（179 文件）/ cargo check ✅ / cargo test ✅。

> **Round 14 同步（2026-09-28，v0.6.11 → v0.6.12+`48fd970`）**：`git merge upstream/main`（HEAD `48fd970`）。上游本轮 36 个提交、106 文件（+5900/−732）：跨最近项目后台资料监控（`c80e802`）、文档处理/Ingest 并发上限提升至 64（`5096807`）、校验的 MCP Wiki 页面写入（`4ffe414`）、独立图片资料摄取（PNG/JPG/JPEG + 多模态描述，`b084062`+`9dacddc`）、Ingest 生成中断恢复（`cbd1717`）、截断检测与队列恢复（`6693da1`/`4d1bae0`）、Deep Research 项目语境查询/来源过滤/实体页面落地（`a799001`/`a5f8581`/`773587d`）、大型图谱性能（`66b0e83`/`ff08988`/`cc81bce`）、macOS 签名/公证验证 CI（`0c70490`/`48fd970`）、Claude CLI OAuth 诊断与慢版本探测容忍、Anthropic 兼容鉴权头加固、向量 ID 冲突/wikilink 规范化/页面合并模板残留/含空格图片路径等修复。
> - **8 个冲突文件**：5 个版本号类（`package.json`/`package-lock.json`/`Cargo.toml`/`Cargo.lock`/`tauri.conf.json`）保留我方版本线并统一升 `0.6.18` > 上游 `0.6.12`；`changelog.ts` 弃上游 0.6.12 条目头，内容（含 it/ru 译文）并入我方新 0.6.18 条目；`App.tsx` keep-both（我方 activity 持久化/GitHub 备份导入 + 上游 `loadSourceWatchAllProjects`）；`.github/workflows/build.yml` **CI 发布段改动不采纳**（`0c70490`/`48fd970`/`fcc9117`）：① macOS 签名/公证验证 `verify-macos-release.sh`（spctl/stapler 强校验）+ `releaseDraft: true` + `publish-release` job 的「验证通过才发布」门禁要求 Apple 公证证书，与我方 ad-hoc 签名（`APPLE_SIGNING_IDENTITY: "-"`、README xattr 流程）零配置出包不兼容——macOS job 必红、Release 永远停在 draft、`latest.json` 不更新、客户端收不到更新——故删验证步骤与 `publish-release` job、`releaseDraft` 改回 `false`、删脚本；② Windows portable zip 打包/上传为上游本轮新引入能力（fork 从未有过），本轮选择不采纳——保持产物线仅 setup.exe/.msi、避免未文档化产物及脚本失败连累 windows job；若日后想要便携版，恢复该步骤 + 文档说明即可，无技术障碍。下轮 sync 若上游再动 build.yml 发布段，默认仍按上述原则处理。
> - **合并后清理**：上游以 `cli_resolver.rs` 取代并删除 `cli_finder.rs`，我方合并后残留该文件成死代码（`find_cli`/`fallback_candidates` never used），已按上游删除文件与 `mod.rs` 声明，cargo 警告清零。
> - **自动合并语义核查**：fork 的 Azure 双端点修复（`llm-providers.ts` `azureV1`/`azureClassic`/`azureAuthStyle`、`provider.rs` `is_azure_v1_endpoint`/`include_model`）与搜索聚焦导航（`wiki-store.ts` `previousView`/`requestSearchFocus`）完整保留；上游重写的全项目资料监控启动块与我方 GitHub 备份调度块在 `App.tsx` 自动合并共存。
> - **README 补齐**：外层 `README.md` 功能一览补 4 行（跨项目资料监控+并发 64 / 图片资料摄取 / Ingest 中断恢复 / 校验 MCP 写入）。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2641 ✅（185 文件，含 i18n parity）/ mcp:test 25 ✅ / cargo check ✅ 0 警告 / cargo test 450 ✅（2 ignored）。

> **Round 15 同步（2026-10-23，v0.6.12+`48fd970` → v0.6.13）**：`git merge upstream/main`（HEAD `e08cfce`）。上游本轮 18 个提交、47 文件（+2267/−122）：MinerU 4 V1 API 支持、文件预览前进/后退导航、路径式 wikilink 跨平台跳转、移除已停止 Ingest 任务、后台扫描与队列开销优化、自定义 OpenAI 兼容 Provider 请求选项扩展（`extra_request_body`）+ 按模型能力适配参数（`6aea0b2`）、Wiki 索引 prompt 上下文上限、概览与 Review 生命周期完善、大文档 Ingest 输出安全边界（`e380374`，review 上限 8192→16384）、长源文件名 UTF-8 字节截断、来源摘要覆盖修复、Codex CLI 超时诊断。
> - **6 个冲突文件**：5 个版本号类保留我方版本线并统一升 `0.6.20` > 上游 `0.6.13`；`changelog.ts` 弃上游 0.6.13/0.6.12 条目头，内容并入我方新 0.6.20 条目（含上游新增的 it/ru 译文——`ChangelogEntry.highlights` 现支持可选 it/ru，UI 缺省回退 en）。
> - **合并后修复**：`provider.rs` 上游 3 个新测试适配 fork 的 6 参 `openai_like_body`（补 `use_completion_tokens: false`，同 Round 9/10/12 模式）；fork 的 `ingest-longsource.test.ts` review 上限断言 8192→16384 跟随上游 `e380374` 的新边界。
> - **README 补齐**：外层 `README.md` 功能一览补「文件预览前进/后退导航」，MinerU 行扩至 4 V1 API，摄取队列行补「移除已停止任务」。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2700 ✅（186 文件）/ cargo check ✅ / cargo test 459 ✅（2 ignored）。

> **Round 16 同步与产品迭代（2026-10-25，v0.6.20 → v0.7.0）**：`git fetch upstream main` 后上游仍为 `e08cfce` / v0.6.13，与 Round 15 相同；compare 为 `identical`、`ahead_by: 0`，因此没有空 merge 或上游覆盖。`origin/main` 同步前与本地基线一致。
> - **编辑与 UI 可靠性**：`8e63ba0`。按路径串行保存、revision 防回写、搜索预读等待、AI 选区写入协调、删除 tombstone 与失败恢复；原生退出等待保存。统一阅读排版、明暗主题、键盘焦点、可调整/收起面板和真实外链。
> - **嵌入与 DeepSeek**：`dfd23be`。单页嵌入使用实际 `batchSize`，新增 1-300 秒超时配置；本地/私有 endpoint 使用保守默认值。批量超时二分且保留所有 chunk。新增 DeepSeek Search & Fetch，Deep Research 可使用有界正文。
> - **内部 Wiki 研究**：`25c577e`。Review 从 `affectedPages` 读取实际内容，沿链接和 Wiki 搜索扩展，最多 12 页且总字符按模型上下文限界。保留路径式引用；`UNRESOLVED` 不写解决页，也不 resolve Review，只有有效内容与保存成功后才 resolve。
> - **性能与用户 bug**：`40cf8f0` 文件快照按批写入并支持失败恢复；`9ac5def` 修复 AnyTXT `limit` 被序列化为字符串导致的 `-32602`，改为数值 JSON。
> - **100 个 open issue 核查**：
>   - 本轮直接修复或交付：#828、#827、#812、#791、#795；#484、#403 的编辑/删除链路与 #370、#379 的面板体验一并覆盖。
>   - 当前已含实现并做回归核查：#824（新模型参数）、#811/#805（长文预算与实体限额，极端样本仍需实测）、#801（路径式链接）、#800（MinerU 4 V1）、#737（overview/Review 生命周期）、#723（Ollama reasoning 参数）、#698（预览返回）、#696/#720（Agent 配置回退，移动项目场景未复现）、#709/#612/#607/#531（资料监控与刷新）、#476/#470/#513（应用维护聚合页，避免整页生成丢失）、#384（项目工作目录校验）、#589（严格 completion token 参数）、#706（Wiki 索引与内部研究上下文限界）、#443/#532（图片提取与内联展示，实际效果依赖解析配置和模型能力）。
>   - 需要文档、配置或设计说明：#807（仅 Auto 表示当前模型/Provider 无兼容推理控制）、#803（来源文件名的稳定身份与 schema 命名建议需区分）、#802（通用 `sources[]` 与类型特有 `source` 字段语义不同）、#785/#776/#502（项目与摄入指南）、#716（无 schema 的 Obsidian vault 与项目导入不同）、#679（配置/状态备份同步）、#662（MCP 连接配置）、#563（按钮用途）、#486（共同遵循 Karpathy 模式，不是复制实现）、#385（可用 purpose/schema 约束，未提供任意系统 prompt 覆盖）、#682（按 schema 分目录与聚合/缓存文件的职责）、#777（架构演进需独立拆分，不以本轮小修补代替）。
>   - 环境、样本或实测不足，未宣称修复：#816、#810、#806、#747、#721、#572、#568、#457、#420、#410、#449、#544、#526、#573、#506、#503、#377、#699、#375、#784、#713（当前仅提供 macOS arm64 包）、#390（CLI 安装与权限配置）。#604/#524/#518/#408 已针对快照和队列热点优化，但大型语料与 LLM 耗时仍需目标环境实测；#743 已有推理与预算适配，具体模型仍需验证。
>   - 独立产品方向，未伪装成本轮小补丁：#818、#819、#820、#821、#822、#823（Pi Harness）、#762（无头部署）、#740（Copilot）、#717（类型化图谱边）、#666（外部 OpenWiki/LangChain 跟进）、#622（移动端）、#616（符号链接资料）、#609（多 Wiki 融合）、#605（3D 图谱）、#602（其他 OCR）、#599（桌面/后端分离）、#552/#551（模板 Harness）、#533（摄取契约）、#527（Zotero）、#466（Copilot CLI）、#455（opencode）、#402（更多自定义搜索）、#400（browser/LAN shell）、#391（内嵌网页模型）、#386（Cursor CLI）、#373（拖拽导入增强）。
>   - 文档专项：#725 的 EN/JA/KO 中文架构图和截图本地化仍未完成；本轮已更新四语言文字 README 与操作手册，不将文字更新冒充截图本地化。
> - **近期 closed issue 回归**：#809（来源摘要覆盖）、#799（分析截断）、#793（长文件名）、#790（UI）、#783-#779（合并模板、实体、研究来源与 wikilink）、#770（同 stem 向量 ID）、#768（图片路径空格）、#765（MiniMax header）、#763（图谱别名性能）、#758（Ingest 恢复）、#756（截断）、#754（校验 MCP 写入）、#736（Excel 日期）、#735（图片摄取）、#734（related 图谱边）、#733（lint stub）。相关上游实现已包含，按现有单元/集成测试复核，不重复 cherry-pick。
> - **安全与运行时**：PDF.js 6.4.299、MCP SDK 1.32.2、KaTeX 0.19.1、Milkdown 7.22.3，CI Node 22（最低 22.13）；主应用与 MCP `npm audit` 均为 0。
> - **验证**：typecheck ✅ 0 错误 / test:mocks 2752 ✅（199 文件）/ cargo check ✅ / cargo test 468 ✅（2 ignored）/ mcp:test 25 ✅ / npm audit 0。真实 DeepSeek/Ollama/AnyTXT 服务、Intel Mac、Windows/Linux 桌面、特定 PDF 与大型语料实测未在本机覆盖；跨平台产物以 CI 为准。
> - **原生构建与 UI 验收边界**：本机无图形会话，Finder AppleScript 返回 `-600`；使用 Tauri 的 `CI=true` 模式进行本地打包（只跳过 Finder 图标排版），更新签名由 GitHub 仓库密钥完成，不在本机生成或替换私钥。浏览器 UI 验收使用 Tauri mock，不代替原生桌面端到端测试。
>
> **Round 17 品牌与可补充功能（2026-10-26，v0.7.0 → v0.8.0）**：上游远程引用仍为 `e08cfce` / v0.6.13，与 Round 16 相同，无新提交需要合并；本轮只承接可独立验证的功能与品牌工作。
> - **Linked Folio 品牌**：`9094bfc`。以分层书页与三节点连接路径表达资料沉淀为关联 Wiki，使用深墨绿、矿物青与暖纸白。保留可编辑 SVG、透明符号和单色版本，通过 Tauri CLI 生成 ICNS、ICO、Windows 磁贴、Android/iOS 资产；统一侧栏、README、favicon 和扩展图标，16px / 32px 已实际检查。
> - **#373 拖放输入与 #563 操作说明**：`63d0615`。来源支持原生文件/文件夹混合拖放，复用现有导入过滤、项目目录保护和结果汇总；同步导入锁防止重复复制。聊天支持原生路径与浏览器图片拖放，先校验类型/大小，串行处理并保持 5MB / 5 张限制。来源 Ingest 按钮明确生成或更新 Wiki，而非再次导入原文件。
> - **剪藏弹窗**：`9094bfc`。统一新图标、深墨绿标题栏和焦点色；预览高度按实际按钮、页脚与 CSS 间距计算，聚焦时保持顶部稳定，修复 500px 弹窗中 Logo 或页脚被裁切的问题。
> - **验证**：typecheck ✅ / test:mocks 2787 ✅（203 文件）/ cargo test 468 ✅（2 ignored）/ mcp:test 25 ✅ / 主应用与 MCP `npm audit` 均为 0 / `npm run build:desktop` ✅ / `node --check extension/popup.js` ✅。
> - **原生打包**：`CI=true npm run tauri build` 已生成 macOS arm64 `.app`、DMG 和 updater `.app.tar.gz`；DMG CRC 校验有效，应用版本为 0.8.0，包内 ICNS 与新矢量图标生成物的 SHA-256 完全一致。最后仅因本机缺少 updater 私钥而退出，签名由 GitHub CI 仓库密钥完成，本机未生成或替换私钥。
> - **浏览器验收**：Chrome + Tauri mock 下检查明暗主题、键盘焦点、窄窗口无横向溢出；来源混合拖放实际复制文件与嵌套目录，单次 drop 只消费一次且原文件保留；原生图片读取和浏览器 `DataTransfer` 均生成可解码 PNG 预览，删除无残留。扩展以模拟 Chrome API 和剪藏响应完成连接、项目加载与剪藏，Logo、页脚和快捷键均完整显示。控制台 Errors 为 0。
> - **验收边界**：Tauri mock 与真实浏览器交互不等同于真实操作系统原生拖放或原生桌面 UI 验证；真实 DeepSeek/Ollama/AnyTXT 与 `test:llm` 未运行，Intel Mac、Windows/Linux 原生 UI、特定 PDF 和超大语料仍未覆盖。
| 工作目录 | `app/`（即原 upstream 的项目根） |

## 仓库布局

两个 git 仓库并存：

- `LLMWiKi/.git/` — **外层工作区仓库**，当前只追踪顶层 `README.md` 与 `.gitignore`，不作为应用发布源
- `LLMWiKi/app/.git/` — `nashsu/llm_wiki` 的克隆与 fork 发布仓库，**应用源码、文档和 `UPSTREAM.md` 都在这里提交并推送**

外层 git 不会递归进入 `app/`（git 视嵌套 `.git` 为不透明）。要追踪应用层改动，请进入 `app/` 目录后再 commit。

> 升级到 submodule 布局（推荐当您 fork 了 nashsu 仓库后）：
> ```bash
> rm -rf app
> git submodule add -b main https://github.com/YOUR-USER/llm_wiki.git app
> ```
> 之后我们的改动落在您的 fork，可向 upstream 发 PR。

## 我们在 upstream 之上新增的功能

| 功能 | 新增 / 修改文件 | 文档 |
|---|---|---|
| `.llmwiki` 导入/导出包 | `app/src-tauri/src/commands/package.rs`<br>`app/src/lib/package.ts`、`package-manifest.ts`<br>`app/src/components/settings/sections/import-export-section.tsx` | [docs/features.md §1](docs/features.md#1-llmwiki-导入导出包) |
| 页面级定时联网刷新 | `app/src/lib/scheduled-refresh.ts`<br>`app/src/lib/refresh-runner.ts`<br>`app/src/lib/refresh-runner.test.ts` (13 cases)<br>`app/src/components/settings/sections/scheduled-refresh-section.tsx`<br>`app/src/components/editor/refresh-controls.tsx` | [docs/features.md §2](docs/features.md#2-页面级定时联网刷新) |
| 本地 vs 共享配置分离（`.llm-wiki-local/`） | `app/src/lib/persist.ts`（修改 + legacy 迁移）<br>`app/src/components/chat/chat-panel.tsx`（小改） | [docs/features.md §3](docs/features.md#3-本地--共享状态分离)<br>[docs/cloud-sharing.md](docs/cloud-sharing.md) |
| **中文 i18n 全模块补全** | `app/src/i18n/{en,zh}.json`（`importExport.*` / `scheduledRefresh.*` / `editor.refresh.*` 全部翻译） | [docs/user-manual.md §2.2](docs/user-manual.md#22-切语言一键可随时切) |
| **一键切语言（无需点 Save）** | `app/src/components/settings/sections/interface-section.tsx`（点击立即 `i18n.changeLanguage` + `saveLanguage`） | [docs/user-manual.md §2.2](docs/user-manual.md#22-切语言一键可随时切) |
| **应用内嵌「用户手册」** | `app/src/components/settings/sections/user-manual-section.tsx`<br>`app/src/content/user-manual.{zh,en}.md`（bundle 源） | [docs/user-manual.md](docs/user-manual.md) |
| **「存储位置」检测（含 NAS）** | `app/src-tauri/src/commands/storage.rs`（statfs/网络挂载识别）<br>`app/src/components/settings/sections/storage-location-section.tsx`（厂商提示卡 + 排除命令复制） | [docs/cloud-sharing.md §6](docs/cloud-sharing.md#六nas-部署群晖--飞牛--qnap--terramaster) |
| **智能拆分 + 综合 schema（34 类，中文优先）** | `app/src/lib/templates.ts`（双语模板 + `getTemplate(id, lang)`）<br>`app/src/lib/ingest.ts`（`buildAnalysisPrompt` + `buildGenerationPrompt` 重写、source summary fallback 放宽）<br>`app/src/components/settings/sections/schema-upgrade-section.tsx`（一键升级按钮）<br>`app/src/components/project/create-project-dialog.tsx`（按 UI 语言选 zh/en） | [docs/features.md §5](docs/features.md#5-智能拆分--splitting-rules综合-schema--单页类型) |
| **自己 GitHub 自动更新（就地）+ 加密配置备份** | `app/src/lib/app-repo.ts`（更新源指向 `chunguangwei/LLMWiKi`）<br>`app/src/lib/updater.ts`（in-place 更新 helper）<br>`app/src/components/layout/update-banner.tsx` + `settings/sections/about-section.tsx`（「立即更新」UI）<br>`app/src-tauri/src/commands/config_crypto.rs`（Argon2id+AES-256-GCM 口令导出/导入）<br>`app/src-tauri/src/commands/config_backup.rs`（keyring 托管自动备份/恢复）<br>`app/src/components/settings/sections/config-backup-section.tsx`<br>`tauri.conf.json`（updater 插件 + pubkey）、`.github/workflows/build.yml`（签名 env）、`Cargo.toml`（updater/process/argon2/aes-gcm/keyring/zeroize/rand 依赖） | [docs/features.md §6](docs/features.md#6-自己-github-自动更新就地更新--加密配置备份) |

辅助修改：
- `app/src/components/settings/settings-view.tsx` — 注册六个新 `CategoryId`（`scheduled-refresh`、`import-export`、`storage-location`、`user-manual`、`schema-upgrade`、`config-backup`）
- `app/src-tauri/src/commands/mod.rs`、`app/src-tauri/src/lib.rs` — 注册 package + storage Tauri 命令
- `app/src-tauri/Cargo.toml` — 新增 `libc`（target-conditional，仅 macOS/Linux，存储检测用）
- `app/src/types/wiki.ts` — 加 `RefreshConfig` 类型
- `app/src/i18n/{en,zh}.json` — 新分类标签 + `scheduledRefresh` / `importExport` / `storageLocation` / `userManual` 子树
- `app/src/test-helpers/fs-temp.ts` — mock 补 `fileExists`
- `app/.gitignore` — 加 `.llm-wiki-local/`

## 命名约定（便于将来与 upstream merge）

新文件使用专属前缀，最大化降低合并冲突：
- `package-*`、`refresh-*`、`scheduled-refresh*`、`import-export-*`、`storage-*`、`user-manual-*`

修改 upstream 文件时尽量只追加，不改原有逻辑。

## Sync with upstream

```bash
cd app
git fetch upstream main
git merge upstream/main
# 合入前先检查 fork 的独立功能与版本线；随后再运行 git fetch origin main 确认远端基线。
# 经常出现冲突的文件（实战已验证 keep-both 策略可行）：
#   src/components/settings/settings-view.tsx     ← CategoryId + CATEGORIES + switch
#   src/i18n/{en,zh}.json                          ← settings.categories + settings.sections
#   src-tauri/src/commands/mod.rs                  ← 模块注册
#   src-tauri/src/lib.rs                           ← invoke_handler 注册
```

## 2026-05-19 sync 记录（0.4.10 → 0.4.12）

上游新增了 6 个 commit，全部 keep-both 合并进来：
- **Add graph search** (`19867a8`) — 新增 `src/lib/graph-search.ts` + test
- **API Server 设置面板** — 新文件 `api-server-section.tsx`（464 行）+ Rust 端 `api_server.rs`
- **search 引擎重构** — `src/lib/search.ts` 从 ~600 行拆为多模块，retrieval 测试套迁移到 RRF
- **fix: SearXNG 不强制要求 API Key**
- Release v0.4.11、v0.4.12

合并过程见 commit `3a74605` 的描述。我们 fork 这次也升级了 `storage-location` 的侧栏图标（`Server` → `HardDrive`）以避免与上游新 `api-server` 分类同 icon。

## 2026-05-25 sync 记录（0.4.12 → 0.4.13）

上游新增 37 个 commit，全部合并进来（branch `sync/upstream-0.4.13`）。上游主要优化点：

- **资料处理加固（与中文路径强相关）** — 新增 `source-identity.ts`、`raw-source-resolver.ts` 重构，修复嵌套资料文件夹、非英文（中文）路径、Windows 兼容；摄入失败可「重试全部」、手动重试重置计数；文件同步启动去重加固；Codex CLI 在 Windows 下的流式完成修复。
- **新 provider / 功能** — Azure OpenAI provider（`azure-openai.ts`）、Ollama 免 API Key 网页搜索、设置里的连接测试（`connection-tests.ts`）、研究型页面类型 finding/thesis/methodology、DeepSeek 预设更新。
- 本地 API 与搜索可靠性、SearXNG 配置等修复。

8 处冲突的解决策略：

| 文件 | 解决方式 |
|---|---|
| `package.json` / `tauri.conf.json` / `Cargo.toml` / `Cargo.lock` | **保留我方版本线**，统一升到 `0.4.16`（绝不能被上游 `0.4.13` 覆盖，否则自动更新判定降级失效）|
| `src/lib/changelog.ts` | 保留我方 0.4.13/0.4.14/0.4.15 条目，丢弃上游与我方同号的 0.4.13 条目，新增 0.4.16 条目记录本次 sync |
| `src/components/graph/graph-view.tsx` | 保留我方按 `NODE_TYPE_COLORS` 动态生成图例的写法（已覆盖全部综合 schema 类型，自然含上游新增的 3 个研究类型）|
| `src/components/layout/knowledge-tree.tsx` | 保留我方综合 `TYPE_CONFIG`（labelKey 模式），**追加** 上游新增的 finding/thesis/methodology 三类（import `TrendingUp`/`Target` 图标 + i18n key）|
| `src/lib/ingest.ts` | 保留我方综合 schema 的生成 prompt 与放宽的 `hasSourceSummary` 检测，但改用上游重构后的 `sourceSummarySlug`/`sourceSummaryPath` 变量（避免重复声明）|

附带处理：
- `src/test-helpers/fs-temp.ts` — 双方都加了 `fileExists` mock，去重保留一份。
- `src/i18n/{en,zh}.json` — 在 `knowledgeTree.types` 子树补 finding/thesis/methodology（我方用 labelKey，上游只加在 `graph.nodeTypeLabels`）。
- `src/lib/ingest-source-path-collision.test.ts`（上游新测试）— 其 mock 用上游 prompt 措辞抓取摘要路径；放宽正则使其也能识别我方 prompt 的 fallback 行（`fall back to: \`wiki/sources/…\``），断言不变。

## 历史验证状态（2026-05-25）

| 检查 | 命令 | 结果（2026-05-25，0.4.16） |
|---|---|---|
| 前端类型检查 | `cd app && npm run typecheck` | ✅ 零错误 |
| 前端单元测试 | `cd app && npm run test:mocks` | ✅ 1156 / 1156 通过 |
| i18n 一致性 | `cd app && npx vitest run src/i18n/i18n-parity.test.ts` | ✅ 5 / 5 通过（en ↔ zh 全键对齐）|
| Rust 编译检查 | `cd app/src-tauri && cargo check` | ✅ 新代码零警告（8 处遗留 upstream warning 不变） |
| Rust 单元测试 | `cd app/src-tauri && cargo test --lib` | ✅ 103 / 103 通过（含 config_crypto 4 例）|

以上为历史记录。当前验证与发布流程见 [运维手册](docs/release-and-update.md) 和 [本次审查记录](docs/code-review-2026-11-16.md)。本 fork 跨平台发布使用 `.github/workflows/build.yml`。

## 致谢

- [nashsu/llm_wiki](https://github.com/nashsu/llm_wiki) — 实现了完整的 Tauri 桌面应用骨架
- [Andrej Karpathy](https://github.com/karpathy) — 提出 LLM Wiki 范式

## v0.9.6 后的上游问题复核

- [#854](https://github.com/nashsu/llm_wiki/issues/854) 在 Tauri HTTP 插件 2.5.9 的响应头转换处复现。Vite 仅对插件响应值恢复 UTF-8 字节，避免重复发起 POST。升级 Tauri 和 HTTP 插件时，检查上游 ByteString 处理并用 `src/lib/http-gateway.test.ts` 验证后移除兼容层。
- [#849](https://github.com/nashsu/llm_wiki/issues/849) MinerU 云端 API 通过插件的空 Origin 约定关闭自动注入。保留本地服务和独立上传地址原有请求策略。
- [#829](https://github.com/nashsu/llm_wiki/issues/829) 固定向量候选窗口和图谱种子数，按排名逐步插入邻接结果。同一索引、查询、向量和外部评分下，增大 topK 保留已有结果的顺序与分数。小 topK 查询会检索更多向量候选。
- [#847](https://github.com/nashsu/llm_wiki/issues/847) Linux 先检查托盘动态库。托盘不可用时，关闭确认中的后台运行选项改为最小化。
- [#848](https://github.com/nashsu/llm_wiki/issues/848) 区分结构修复和人工审阅。语义问题使用 PAGES 指定的文件，审阅中的通用建页或合并操作在已有目标时打开原文。缺失页仍可建页。内容冲突需人工编辑，未引入自动合并。
- [#870](https://github.com/nashsu/llm_wiki/issues/870) 本分支的四种语言 README 与 package.json 已统一要求 Node.js 22.13 或更新版本。

## v0.9.7 后的上游历史问题复核

- [#699](https://github.com/nashsu/llm_wiki/issues/699) 切换项目时按顺序完成状态恢复，等审阅、检查结果和聊天记录加载完毕再启用自动保存。手动刷新审阅前先保存待写入的修改。若审阅文件读取失败，暂停对该文件的覆盖，修复或从备份恢复 `.llm-wiki/review.json` 后重新加载。
- [#185](https://github.com/nashsu/llm_wiki/issues/185) 旧版聊天迁移按会话和消息 ID 合并，冲突时保留本机记录。先原子写入各会话文件，再更新索引，成功后才清理旧文件。中断后可重试。原有每个会话保存最近 100 条消息的策略不变。
- [#837](https://github.com/nashsu/llm_wiki/issues/837) 源内容哈希未变但缓存记录的部分页面缺失时，补页保留仍存在的已记录正文页。索引和日志仍可更新。缓存丢失或源内容变化时走正常导入流程。此修复不判断不同名称是否指向同一概念。
- [#337](https://github.com/nashsu/llm_wiki/issues/337) 结构检查按页面路径识别章节链接、本页锚点和索引、日志目标。修复链接保留章节与别名，建页时排除章节后缀。检查只确认目标页面存在，不验证章节标题。

## v0.9.8 后的历史问题复核

- [#109](https://github.com/nashsu/llm_wiki/issues/109)、[#359](https://github.com/nashsu/llm_wiki/issues/359)、[#683](https://github.com/nashsu/llm_wiki/issues/683) 大库查重已有分批逻辑，但向量预筛只处理前 5,000 页，过大的连通分组还会突破批量限制。改为按标题分段、相邻段重叠 8 页。分批时让每对候选至少同批一次，结合上下文字符数限制提示长度和页数。跨段且不在重叠区的远距离别名仍可能漏检。超过 250 页时预筛失败会提示错误，避免额外发起全库模型扫描。
- [#476](https://github.com/nashsu/llm_wiki/issues/476) 追查输出截断时发现维护工具的合并流程忽略了模型结束原因。收到截断标记、空白正文、缺失有效页头或取消信号时停止合并。无法仅凭格式判断模型是否完整保留了所有事实。
- [#576](https://github.com/nashsu/llm_wiki/issues/576)、[#801](https://github.com/nashsu/llm_wiki/issues/801) 相关的维护合并路径原来只重定向裸名称。现按实际页面路径处理带目录、扩展名和章节的 Wiki 链接，保留别名和代码示例，索引纳入同一批备份。多个页面同名时拒绝自动选择。
- 额外覆盖同时入队、取消后旧任务迟到、生成期间文件被改动、重写索引失败等场景。已写入部分文件后中断需要人工检查，单文件原子写入无法提供跨文件事务。

## v0.9.9 后的历史问题复核

- [#295](https://github.com/nashsu/llm_wiki/issues/295)、[#300](https://github.com/nashsu/llm_wiki/issues/300) 本分支默认复制 PNG、JPG 和 JPEG，但原始笔记的 media/ 路径可能被错误解析到 wiki/media/。现按笔记目录解析本地图片，摄入与视觉描述共用 Markdown 目标解析，支持空格、括号、标题和编码字符。跳过代码示例、远程地址和按路径判断超出项目目录的引用。该检查不解析符号链接。单独选择 Markdown 文件时仍不会自动遍历它所在的外部目录。
- [#221](https://github.com/nashsu/llm_wiki/issues/221) 本分支已区分不同子目录中的同名文件。额外修复从两个位置导入同名顶层目录时覆盖旧资料的情况。手动重复导入会保留独立副本，沿用文件类型、大小及排除规则。
- [#531](https://github.com/nashsu/llm_wiki/issues/531)、[#612](https://github.com/nashsu/llm_wiki/issues/612) 复现了入队抛错后扫描快照仍将文件视为已处理的问题。现在清除相关快照记录以便下次扫描，手动刷新会显示失败。停止监控后丢弃迟到的监听注册和读取结果。外部目录导入仍为一次复制，不会持续同步外部原目录。
- [#223](https://github.com/nashsu/llm_wiki/issues/223)、[#735](https://github.com/nashsu/llm_wiki/issues/735) 现有用例已覆盖启用 XML 后重扫和独立图片导入。本次修复反向操作，避免显式取消图片格式后被当成旧默认配置升级。界面保留至少一个文件类型，避免空列表触发底层的不限类型语义。

## v0.9.10 后的历史问题复核

- [#614](https://github.com/nashsu/llm_wiki/issues/614)、[#637](https://github.com/nashsu/llm_wiki/issues/637)、[#780](https://github.com/nashsu/llm_wiki/issues/780) 已有空输出检查和来源筛选。本轮复现了长参考列表、代码示例里的编号和明确截断的回答仍可能通过校验。改为按正文及其引用检查，截断时不写文件、不解决审阅项。引用校验只验证结构和编号范围，不能判断证据是否支持结论。
- [#409](https://github.com/nashsu/llm_wiki/issues/409)、[#393](https://github.com/nashsu/llm_wiki/issues/393) 已有请求失败状态和稳定审阅 ID。另发现排队任务可能沿用上一批模型和搜索配置，现按任务保留配置。项目重开后，在写入前检查原任务是否仍存在。
- [#306](https://github.com/nashsu/llm_wiki/issues/306) 研究文件已有任务后缀，但聊天和审阅保存仍可能在同秒重名。现在按项目串行分配文件名、更新索引和日志，冲突时追加序号。已有索引或日志读取失败时停止。该锁仅协调同一应用实例内使用项目锁的操作，多文件写入中断后仍需核对已写入的文件。
- [#436](https://github.com/nashsu/llm_wiki/issues/436)、[#497](https://github.com/nashsu/llm_wiki/issues/497) 当前搜索已走 Rust 后端，支持 Firecrawl 的嵌套 data.web 结构，未发现原版直接对对象调用 slice 的路径。

## v0.9.11 后的图谱与检索复核

- [#714](https://github.com/nashsu/llm_wiki/issues/714)、[#734](https://github.com/nashsu/llm_wiki/issues/734) HTTP 接口已有分页。MCP 之前每页只展示前 30 个节点及边数，现按 API 顺序输出节点和连线，支持分段读取边。桌面图谱和聊天按路径区分同名页面，保留 related 路径、章节链接和别名。混合检索不再用最后扫描的页面覆盖重名目标。链接面板识别省略扩展名的路径和章节链接。
- [#732](https://github.com/nashsu/llm_wiki/issues/732)、[#647](https://github.com/nashsu/llm_wiki/issues/647) 复用已有的并发读取及社区分析工作线程。图谱和检索现在共用一次扫描，按节点复用邻居集合。刷新重新读取，同一版本的部分读取结果不写入缓存。4,000 页模拟用例验证读取次数与边数，不代表实际渲染帧率。
- [#731](https://github.com/nashsu/llm_wiki/issues/731) 本分支已有社区内部平均度数判断。修正重复链接和双向引用造成的节点度数虚高，保持显示的连接数与去重后的连线一致。
- 尚未发布。已有同名页面建议使用完整路径，例如 `[[concepts/主题#章节|说明]]`。不会改写用户已有链接或重建向量库。
- 本地验证通过桌面前端构建、2,932 项前端测试、26 项 MCP 测试和 1 项清理测试。macOS Rust 测试通过 497 项，按配置跳过 2 项。
