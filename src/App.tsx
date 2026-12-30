import { useState, useEffect, useRef } from "react"
import { open } from "@tauri-apps/plugin-dialog"
import { invoke } from "@tauri-apps/api/core"
import { disable as disableAutostart, enable as enableAutostart, isEnabled as isAutostartEnabled } from "@tauri-apps/plugin-autostart"
import i18n from "@/i18n"
import { useWikiStore } from "@/stores/wiki-store"
import { useReviewStore } from "@/stores/review-store"
import { useLintStore } from "@/stores/lint-store"
import { useChatStore } from "@/stores/chat-store"
import { useActivityStore } from "@/stores/activity-store"
import { listDirectory, openProject, readFile } from "@/commands/fs"
import { getLastProject, getRecentProjects, saveLastProject, loadLlmConfig, loadLanguage, loadSearchApiConfig, loadEmbeddingConfig, loadJevConfig, loadMineruConfig, loadMultimodalConfig, loadOutputLanguage, loadProviderConfigs, loadCustomLlmPresets, loadActivePresetId, loadTaskModelRouting, loadProjectLlmOverride, loadProxyConfig, loadScheduledImportConfig, saveScheduledImportConfig, loadSourceWatchAllProjects, loadSourceWatchConfig, loadApiConfig, loadGeneralConfig, loadZoomLevel } from "@/lib/project-store"
import { BASE_FONT_SIZE_PX, useZoomStore } from "@/stores/zoom-store"
import { loadReviewItems, loadLintItems, loadChatHistory, loadChatPreferences, loadActivityItems, hydrateActivityItems } from "@/lib/persist"
import { setupAutoSave } from "@/lib/auto-save"
import { installMarkdownSaveExitHandler } from "@/lib/markdown-save-exit"
import { startClipWatcher } from "@/lib/clip-watcher"
import { DEFAULT_SOURCE_WATCH_CONFIG } from "@/lib/source-watch-config"
import { useGlobalShortcut } from "@/hooks/use-global-shortcut"
import { AppLayout, AppShell } from "@/components/layout/app-layout"
import { WelcomeScreen } from "@/components/project/welcome-screen"
import { CreateProjectDialog } from "@/components/project/create-project-dialog"
import type { WikiProject } from "@/types/wiki"
import { APP_REPO, APP_RELEASES_URL } from "@/lib/app-repo"
import { useAppDialog } from "@/stores/app-dialog-store"

// Apply interface zoom globally by scaling the rem base (root font-size)
// rather than transform: scale(). Scaling the document keeps layout and
// pointer coordinates native — transform: scale() shifts every element's
// hit-box away from its painted position, which broke clicks at non-100%
// zoom. Fixed-pixel panels (sidebar / research) keep their own px caps.
function applyDocumentZoom(level: number) {
  document.documentElement.style.fontSize = `${BASE_FONT_SIZE_PX * level}px`
}

/**
 * Refresh the UI after a GitHub backup/pull/restore brought files in from
 * another device. Reuses the EXACT same refresh path the app runs on
 * project-open and after external changes: rebuild the top-level file
 * tree (listDirectory → setFileTree), bump the data version so cached
 * graphs/views invalidate, and — if the currently-open file was among the
 * changed/restored set — reload its content from disk.
 *
 * `touched` is the changed/deleted/restored file list returned by the
 * backend so we only reload the open file when it's actually relevant.
 */
async function refreshAfterGithubSync(proj: WikiProject, touched: string[]): Promise<void> {
  try {
    const tree = await listDirectory(proj.path)
    useWikiStore.getState().setFileTree(tree)
  } catch (err) {
    console.error("[github-backup] file-tree rebuild failed:", err)
  }
  useWikiStore.getState().bumpDataVersion()
  const selected = useWikiStore.getState().selectedFile
  // Backend paths may be repo-relative while selectedFile is absolute —
  // match on equality OR suffix so either form triggers the reload.
  if (selected && touched.some((p) => p === selected || selected.endsWith(p))) {
    try {
      const content = await readFile(selected)
      useWikiStore.getState().setFileContent(content)
    } catch (err) {
      console.error("[github-backup] reload of open file failed:", err)
    }
  }
}

function App() {
  const appDialog = useAppDialog()
  const project = useWikiStore((s) => s.project)
  const setProject = useWikiStore((s) => s.setProject)
  const setFileTree = useWikiStore((s) => s.setFileTree)
  const setSelectedFile = useWikiStore((s) => s.setSelectedFile)
  const setActiveView = useWikiStore((s) => s.setActiveView)
  const zoomLevel = useZoomStore((s) => s.level)
  const [showCreateDialog, setShowCreateDialog] = useState(false)
  const [loading, setLoading] = useState(true)

  function isCurrentProject(proj: WikiProject): boolean {
    const current = useWikiStore.getState().project
    return current?.id === proj.id && current.path === proj.path
  }

  async function hydrateProjectChatStore(proj: WikiProject): Promise<void> {
    try {
      const activeBeforeLoad = useChatStore.getState().activeConversationId
      const savedChat = await loadChatHistory(proj.path)
      if (!isCurrentProject(proj)) return
      const stateAfterLoad = useChatStore.getState()
      const activeChangedDuringLoad = stateAfterLoad.activeConversationId !== activeBeforeLoad
      if (savedChat.conversations.length > 0) {
        const existingConversations = activeChangedDuringLoad ? stateAfterLoad.conversations : []
        const existingMessages = activeChangedDuringLoad ? stateAfterLoad.messages : []
        const mergedConversations = [
          ...existingConversations,
          ...savedChat.conversations.filter(
            (conversation) => !existingConversations.some((existing) => existing.id === conversation.id)
          ),
        ]
        const mergedMessages = [
          ...existingMessages,
          ...savedChat.messages.filter(
            (message) => !existingMessages.some((existing) => existing.id === message.id)
          ),
        ]
        useChatStore.getState().setConversations(mergedConversations)
        useChatStore.getState().setMessages(mergedMessages)
        const sorted = [...savedChat.conversations].sort((a, b) => b.updatedAt - a.updatedAt)
        if (!activeChangedDuringLoad && sorted[0]) {
          useChatStore.getState().setActiveConversation(sorted[0].id)
        }
      }
    } catch (err) {
      console.warn("[startup] failed to load chat history:", err)
    }
  }

  async function hydrateProjectSideStores(proj: WikiProject): Promise<void> {
    try {
      const savedReview = await loadReviewItems(proj.path)
      if (savedReview.length > 0 && isCurrentProject(proj)) {
        // Background tasks may have queued reviews while the file was loading.
        const review = useReviewStore.getState()
        review.setItems([...savedReview, ...review.items])
      }
    } catch (err) {
      console.warn("[startup] failed to load review items:", err)
      if (isCurrentProject(proj)) void appDialog.alert({ message: i18n.t("review.loadError") })
    }

    try {
      const savedLint = await loadLintItems(proj.path)
      if (savedLint.length > 0 && isCurrentProject(proj)) {
        useLintStore.getState().setItems(savedLint)
      }
    } catch (err) {
      console.warn("[startup] failed to load lint items:", err)
    }
  }

  async function hydrateScheduledImportAfterOpen(proj: WikiProject): Promise<void> {
    try {
      let savedScheduledImport = null
      try {
        savedScheduledImport = await loadScheduledImportConfig(proj.path)
      } catch (err) {
        // A damaged config for the active project must not disable monitors
        // belonging to every other recent project.
        console.warn("[startup] failed to load current scheduled import config:", err)
      }
      if (!isCurrentProject(proj)) return
      if (savedScheduledImport) {
        // Migrate relative path to absolute (backward compatibility)
        let path = savedScheduledImport.path
        if (path && !path.startsWith("/") && !path.match(/^[a-zA-Z]:[/\\]/)) {
          path = `${proj.path}/${path}`
        }
        useWikiStore.getState().setScheduledImportConfig({
          ...savedScheduledImport,
          path,
        })
      } else {
        useWikiStore.getState().setScheduledImportConfig({
          enabled: false,
          path: "",
          interval: 60,
          lastScan: null,
        })
      }

      const scheduledImportConfig = useWikiStore.getState().scheduledImportConfig
      if (!isCurrentProject(proj)) return
      const { startScheduledImport } = await import("@/lib/scheduled-import")
      if (!isCurrentProject(proj)) return
      // Start the global sweep even when this project's own schedule is off;
      // recently opened projects may still have active folder monitors.
      startScheduledImport(proj, scheduledImportConfig)
    } catch (err) {
      console.warn("[startup] failed to hydrate scheduled import:", err)
    }
  }

  // Set up auto-save and clip watcher once on mount
  useEffect(() => {
    setupAutoSave()
    startClipWatcher()
  }, [])

  useEffect(() => {
    let active = true
    let unlisten: (() => void) | undefined
    void installMarkdownSaveExitHandler(async (failures) => {
      const details = failures.map((failure) => {
        const error = failure.error instanceof Error ? failure.error.message : String(failure.error)
        return failure.path ? `${failure.path}: ${error}` : error
      }).join("\n")
      await appDialog.alert({
        title: i18n.t("editor.saveExitTitle", { defaultValue: "Some changes could not be saved" }),
        message: i18n.t("editor.saveExitMessage", {
          defaultValue: "The app will stay open so you can retry saving. Your drafts have not been discarded.\n\n{{details}}",
          details,
        }),
      })
    }).then((dispose) => {
      if (active) unlisten = dispose
      else dispose()
    }).catch((error) => console.error("Failed to install Markdown exit handler", error))
    return () => {
      active = false
      unlisten?.()
    }
  }, [appDialog])

  // Register global keyboard shortcuts
  // Cmd+, on macOS or Ctrl+, on Windows/Linux opens settings
  useGlobalShortcut({
    ",": {
      callback: () => setActiveView("settings"),
      allowInTextInput: true,
    },
  })

  // Apply interface zoom globally, including welcome/settings screens.
  // Re-runs whenever the zoom store level changes (Settings → Interface
  // updates it live + on Save). The startup init effect below also calls
  // applyDocumentZoom directly so the persisted level is painted before
  // the store has hydrated, avoiding a one-frame flash at 100%.
  useEffect(() => {
    applyDocumentZoom(zoomLevel)
  }, [zoomLevel])

  // Cmd+R / Ctrl+R — reload the webview. Tauri's webview does NOT
  // bind this by default (the OS chrome that normally hosts reload
  // doesn't exist in a Tauri window), so users get stuck whenever a
  // markdown link or an external nav takes the webview away from the
  // app shell. We intercept the keystroke at the document level and
  // call window.location.reload(). preventDefault stops any focus-
  // dependent default that the underlying webview might still emit.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey
      if (isMeta && (e.key === "r" || e.key === "R")) {
        e.preventDefault()
        // A reload tears down the webview and kills any in-flight task
        // (ingest, lint, query) — those run as frontend JS, not a
        // background process. A long-source ingest can be hundreds of
        // sequential LLM calls; an accidental Cmd/Ctrl+R would wipe it.
        // Guard the keystroke when something is running so the user has
        // to confirm. (Progress is checkpointed, so a confirmed reload
        // is recoverable via the activity panel's Resume — but the
        // confirm stops the *accidental* case, which is the common one.)
        const running = useActivityStore.getState().items.some((i) => i.status === "running")
        if (running && !window.confirm(i18n.t("activity.reloadWhileRunningConfirm"))) {
          return
        }
        window.location.reload()
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])

  // Cmd/Ctrl+F — smart find. When a wiki page is open, find-in-page
  // (preview-panel) intercepts the keystroke FIRST in the capture phase
  // and stops propagation, so this bubble-phase handler never runs. When
  // there's no page to search over (graph/lint/sources/review/search
  // views, or the wiki view with nothing selected), find-in-page isn't
  // mounted, so the keystroke bubbles up to here and we jump to the global
  // search instead — the natural "locate a wiki page by name" entry point.
  // `requestSearchFocus()` re-focuses the input even when the search view
  // is already showing (where the input's autoFocus wouldn't re-fire).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey
      if (isMeta && (e.key === "f" || e.key === "F") && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        const store = useWikiStore.getState()
        store.setActiveView("search")
        store.requestSearchFocus()
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])

  // Window-focus → opportunistic GitHub pull. When the user tabs back
  // into the app, pull anything other devices pushed while we were away,
  // then refresh the UI. Debounced so the burst of focus events some
  // platforms fire (e.g. clicking through to a child window and back)
  // doesn't spam the backend. Only runs when backup is enabled + a token
  // and repo are configured; everything is best-effort and silent.
  useEffect(() => {
    if (!project) return
    let debounce: ReturnType<typeof setTimeout> | null = null
    let inFlight = false
    const onFocus = () => {
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(async () => {
        if (inFlight) return
        inFlight = true
        try {
          const { loadGithubBackupConfig, githubTokenStatus, pullAndApply } = await import(
            "@/lib/github-backup"
          )
          const cfg = await loadGithubBackupConfig(project.path)
          if (!cfg.enabled || !cfg.owner || !cfg.repo) return
          const status = await githubTokenStatus().catch(() => ({ hasToken: false }))
          if (!status.hasToken) return
          const res = await pullAndApply(project, cfg)
          await refreshAfterGithubSync(project, [...res.changedFiles, ...res.deletedFiles])
        } catch (err) {
          console.error("[github-backup] focus pull failed:", err)
        } finally {
          inFlight = false
        }
      }, 1500)
    }
    window.addEventListener("focus", onFocus)
    return () => {
      if (debounce) clearTimeout(debounce)
      window.removeEventListener("focus", onFocus)
    }
  }, [project])

  // Dev-only helper for visually testing the update-banner UX.
  // Open dev tools and run:
  //   __llmwiki_testUpdateBanner()
  // to inject a fake "available" result into the update store —
  // banner appears at the top + red dot lights up the gear icon.
  // Run again with arg `false` (or call setDismissed via the store)
  // to clear. Gated on `import.meta.env.DEV` so the helper never
  // ships in production builds.
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(async () => {
      const storeMod = await import("@/stores/update-store")
      const { useUpdateStore } = storeMod
      // Expose the live store getter on window so you can inspect
      // state from devtools when debugging banner behavior.
      ;(window as unknown as { __llmwiki_updateStore?: typeof useUpdateStore }).__llmwiki_updateStore = useUpdateStore
      ;(window as unknown as { __llmwiki_testUpdateBanner?: (clear?: boolean) => void }).__llmwiki_testUpdateBanner = (clear = false) => {
        if (clear) {
          useUpdateStore.getState().setResult(
            { kind: "up-to-date", local: __APP_VERSION__, remote: __APP_VERSION__ },
            Date.now(),
          )
          useUpdateStore.getState().setDismissed(null)
          console.log("[test] update banner cleared")
          return
        }
        useUpdateStore.getState().setResult(
          {
            kind: "available",
            local: __APP_VERSION__,
            remote: "v999.0.0",
            release: {
              name: "v999.0.0 (test)",
              tag_name: "v999.0.0",
              body:
                "Test release for banner-UX verification.\n\n" +
                "- Bigger red dot on the Settings icon\n" +
                "- Top banner with one-click dismiss\n" +
                "- Once dismissed, won't reappear for this version",
              html_url: APP_RELEASES_URL,
              published_at: new Date().toISOString(),
            },
          },
          Date.now(),
        )
        useUpdateStore.getState().setDismissed(null)
        console.log(
          "[test] update banner injected. Run __llmwiki_testUpdateBanner(true) to clear.",
        )
      }
    })()
  }, [])

  // Background update check — hydrate persisted user preferences, then
  // hit GitHub at most once every UPDATE_CHECK_CACHE_MS. Runs 1.5 s
  // after mount so it doesn't contend with the heaviest startup work
  // (project load, file tree, vector store init) but still surfaces
  // a new release in time for the user to notice it during their
  // first interaction. Silent on failure; the UI in Settings → About
  // lets the user retry manually.
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      if (cancelled) return
      try {
        const { loadUpdateCheckState, saveUpdateCheckState } = await import(
          "@/lib/project-store"
        )
        const { useUpdateStore } = await import("@/stores/update-store")
        const { checkForUpdates, UPDATE_CHECK_CACHE_MS } = await import(
          "@/lib/update-check"
        )

        const persisted = await loadUpdateCheckState()
        if (persisted) useUpdateStore.getState().hydrate(persisted)

        const state = useUpdateStore.getState()
        if (!state.enabled) {
          console.log("[update-check] skipped: user disabled auto-check in settings")
          return
        }

        const now = Date.now()
        // Cache hit requires BOTH the timestamp AND the in-memory
        // result to be present. `lastCheckedAt` is persisted to
        // disk but `lastResult` deliberately is not — keeping the
        // GitHub payload out of the persisted store keeps disk
        // size + privacy footprint small. The downside: a fresh
        // cold start has `lastResult === null` even when
        // `lastCheckedAt` is recent, in which case we MUST refetch
        // — otherwise we'd skip the check AND have no result to
        // display, leaving the banner permanently stuck off.
        // (This was the user-reported bug: "kind=none, no banner".)
        const fresh =
          state.lastCheckedAt !== null &&
          state.lastResult !== null &&
          now - state.lastCheckedAt < UPDATE_CHECK_CACHE_MS
        if (fresh) {
          const ageMin = Math.round((now - (state.lastCheckedAt ?? 0)) / 60_000)
          console.log(
            `[update-check] skipped: cache hit (last check ${ageMin} min ago, ` +
              `cache window ${UPDATE_CHECK_CACHE_MS / 60_000} min). ` +
              `Last result: kind=${state.lastResult?.kind ?? "none"}`,
          )
          return
        }

        useUpdateStore.getState().setChecking(true)
        console.log(
          `[update-check] fetching GitHub releases (local=${__APP_VERSION__})`,
        )
        const result = await checkForUpdates({
          currentVersion: __APP_VERSION__,
          repo: APP_REPO,
        })
        if (cancelled) return
        useUpdateStore.getState().setResult(result, Date.now())
        if (result.kind === "available") {
          console.log(
            `[update-check] update available: local=${result.local} → remote=${result.remote}`,
          )
        } else if (result.kind === "up-to-date") {
          console.log(
            `[update-check] up to date: local=${result.local}, remote latest=${result.remote}`,
          )
        } else {
          console.log(`[update-check] error: ${result.message}`)
        }
        await saveUpdateCheckState({
          enabled: useUpdateStore.getState().enabled,
          lastCheckedAt: Date.now(),
          dismissedVersion: useUpdateStore.getState().dismissedVersion,
        })
      } catch {
        // Silent — Settings → About lets the user retry manually.
      }
    }, 1500)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])

  // Auto-open last project on startup
  useEffect(() => {
    async function init() {
      try {
        const savedZoom = await loadZoomLevel()
        applyDocumentZoom(savedZoom)
        useZoomStore.getState().setLevel(savedZoom)

        const savedConfig = await loadLlmConfig()
        if (savedConfig) {
          useWikiStore.getState().setLlmConfig(savedConfig)
          useWikiStore.getState().setGlobalLlmConfig(savedConfig)
        }
        const savedProviderConfigs = await loadProviderConfigs()
        if (savedProviderConfigs) {
          useWikiStore.getState().setProviderConfigs(savedProviderConfigs)
        }
        const savedCustomLlmPresets = await loadCustomLlmPresets()
        useWikiStore.getState().setCustomLlmPresets(savedCustomLlmPresets)
        const savedActivePreset = await loadActivePresetId()
        if (savedActivePreset) {
          useWikiStore.getState().setActivePresetId(savedActivePreset)
          // Re-resolve the active preset's LlmConfig from (preset defaults
          // + saved overrides). Without this, preset default updates
          // (e.g. a corrected Anthropic model ID shipped in a release)
          // never reach users who are relying on defaults — their stored
          // `llmConfig` snapshot from a previous launch would keep the
          // old value. Overrides still win, so an explicit user choice
          // is preserved.
          const { findLlmPreset } = await import("@/components/settings/llm-presets")
          const { resolveConfig } = await import("@/components/settings/preset-resolver")
          const preset = findLlmPreset(savedActivePreset, savedCustomLlmPresets)
          if (preset) {
            const currentFallback = useWikiStore.getState().llmConfig
            const override = (savedProviderConfigs ?? {})[savedActivePreset]
            const resolved = resolveConfig(preset, override, currentFallback)
            useWikiStore.getState().setLlmConfig(resolved)
            useWikiStore.getState().setGlobalLlmConfig(resolved)
            const { saveLlmConfig } = await import("@/lib/project-store")
            await saveLlmConfig(resolved)
          }
        }
        const savedTaskModelRouting = await loadTaskModelRouting()
        if (savedTaskModelRouting) {
          useWikiStore.getState().setTaskModelRouting(savedTaskModelRouting)
        }
        const savedSearchConfig = await loadSearchApiConfig()
        if (savedSearchConfig) {
          useWikiStore.getState().setSearchApiConfig(savedSearchConfig)
        }
        const savedEmbeddingConfig = await loadEmbeddingConfig()
        if (savedEmbeddingConfig) {
          useWikiStore.getState().setEmbeddingConfig(savedEmbeddingConfig)
        }
        const savedJevConfig = await loadJevConfig()
        if (savedJevConfig) {
          useWikiStore.getState().setJevConfig(savedJevConfig)
        }
        const savedMultimodalConfig = await loadMultimodalConfig()
        if (savedMultimodalConfig) {
          useWikiStore.getState().setMultimodalConfig(savedMultimodalConfig)
        }

        const savedMineruConfig = await loadMineruConfig()
        if (savedMineruConfig) {
          useWikiStore.getState().setMineruConfig(savedMineruConfig)
        }
        const savedProxy = await loadProxyConfig()
        if (savedProxy) {
          useWikiStore.getState().setProxyConfig(savedProxy)
        }
        // Local HTTP API server config — global (single token + enable
        // flag for the whole install, not per-project). The Rust side
        // reads `apiConfig.{enabled,token,mcpEnabled,allowLanAccess}` from `app-state.json`
        // directly; this only hydrates the Zustand store so the
        // Settings UI reflects the persisted values.
        const savedApi = await loadApiConfig()
        if (savedApi) {
          useWikiStore.getState().setApiConfig({
            enabled: typeof savedApi.enabled === "boolean" ? savedApi.enabled : true,
            allowUnauthenticated:
              typeof savedApi.allowUnauthenticated === "boolean"
                ? savedApi.allowUnauthenticated
                : false,
            allowLanAccess:
              typeof savedApi.allowLanAccess === "boolean" ? savedApi.allowLanAccess : false,
            mcpEnabled:
              typeof savedApi.mcpEnabled === "boolean"
                ? savedApi.mcpEnabled
                : false,
            token: typeof savedApi.token === "string" ? savedApi.token : "",
          })
        }
        // General app behavior (tray/startup, ported from upstream
        // 0e292ee). Hydrate the store so Settings → General reflects
        // the persisted choice, push the close behavior into Rust's
        // CloseBehaviorState, then reconcile the OS autostart entry with
        // the saved preference (the user may have toggled the login item
        // outside the app). All best-effort: a headless / unsupported
        // environment must never block startup.
        const savedGeneral = await loadGeneralConfig()
        useWikiStore.getState().setGeneralConfig(savedGeneral)
        try {
          await invoke<string>("set_close_behavior", { value: savedGeneral.closeBehavior })
        } catch (err) {
          console.warn("[general] failed to hydrate close behavior:", err)
        }
        try {
          const currentAutostart = await isAutostartEnabled()
          if (savedGeneral.autostart && !currentAutostart) {
            await enableAutostart()
          } else if (!savedGeneral.autostart && currentAutostart) {
            await disableAutostart()
          }
        } catch (err) {
          console.warn("[general] failed to sync autostart:", err)
        }
        const savedLang = await loadLanguage()
        if (savedLang) {
          await i18n.changeLanguage(savedLang)
        }
        const lastProject = await getLastProject()
        if (lastProject) {
          try {
            const proj = await openProject(lastProject.path)
            await handleProjectOpened(proj)
          } catch {
            // Last project no longer valid
          }
        }
      } catch {
        // ignore init errors
      } finally {
        setLoading(false)
      }
    }
    init()
  }, [])

  // A second switch must not flush the reset stores of a half-open project.
  const transition = useRef<Promise<void>>(Promise.resolve())
  function queueTransition(action: () => Promise<void>) {
    const next = transition.current.then(action)
    transition.current = next.catch(() => {})
    return next
  }

  function handleProjectOpened(proj: WikiProject) {
    return queueTransition(() => openProjectStores(proj))
  }

  async function openProjectStores(proj: WikiProject) {
    // Flush the OUTGOING project's review/lint/chat state to disk and suspend
    // auto-save before reset empties the stores — otherwise the debounced
    // writers would persist empty arrays back over the old project's pending
    // review / deep-research items.
    const { runWithSuspendedAutoSave } = await import("@/lib/auto-save")
    await runWithSuspendedAutoSave(async () => {
      // Clear all per-project state BEFORE loading new project data
      // to prevent cross-project contamination. MUST be awaited so the
      // ingest queue / graph cache are actually cleared before the new
      // project's state is populated.
      const { resetProjectState } = await import("@/lib/reset-project-state")
      await resetProjectState()

      setProject(proj)
      const projectLlmOverride = await loadProjectLlmOverride(proj.id)
      const llmState = useWikiStore.getState()
      const { resolveProjectLlmConfig } = await import("@/lib/llm-task-routing")
      llmState.setProjectLlmOverride(projectLlmOverride)
      llmState.setLlmConfig(resolveProjectLlmConfig(
        llmState.globalLlmConfig,
        llmState.providerConfigs,
        projectLlmOverride,
        llmState.customLlmPresets,
      ))
      const [projectOutputLang, globalOutputLang] = await Promise.all([
        loadOutputLanguage(proj.id),
        loadOutputLanguage(),
      ])
      useWikiStore.getState().setOutputLanguage(projectOutputLang ?? globalOutputLang ?? "auto")
      setSelectedFile(null)
      setFileTree([])
      setActiveView("wiki")
      useWikiStore.getState().setScheduledImportConfig({
        enabled: false,
        path: `${proj.path}/raw/sources`,
        interval: 60,
        lastScan: null,
      })
      // Bump data version so any cached graphs/views invalidate
      useWikiStore.getState().bumpDataVersion()
      await saveLastProject(proj)

      // Apply the project-specific worker limit before restoring its queue so
      // newly enqueued tasks never start with another project's concurrency.
      const { setIngestWorkerLimit } = await import("@/lib/ingest-queue")
      try {
        const config = await loadSourceWatchConfig(proj.id)
        if (!isCurrentProject(proj)) return
        useWikiStore.getState().setSourceWatchConfig(config)
        setIngestWorkerLimit(config.ingestConcurrency)
      } catch (err) {
        console.error("Failed to load ingest concurrency:", err)
        if (!isCurrentProject(proj)) return
        useWikiStore.getState().setSourceWatchConfig(DEFAULT_SOURCE_WATCH_CONFIG)
        setIngestWorkerLimit(DEFAULT_SOURCE_WATCH_CONFIG.ingestConcurrency)
      }

      // Restore ingest queue (resume interrupted tasks). Keyed by the
      // project's stable UUID so the queue still finds the right project
      // even if the filesystem path changed since the task was enqueued.
      // Await this before starting file sync: watcher events for raw/sources
      // may enqueue ingest tasks and require an active project queue.
      try {
        const { restoreQueue } = await import("@/lib/ingest-queue")
        await restoreQueue(proj.id, proj.path)
      } catch (err) {
        console.error("Failed to restore ingest queue:", err)
      }
      // Same handshake for the dedup-merge queue.
      import("@/lib/dedup-queue").then(({ restoreQueue }) => {
        restoreQueue(proj.id, proj.path).catch((err) =>
          console.error("Failed to restore dedup queue:", err)
        )
      })

      // Start GitHub backup/sync scheduler if enabled + a token exists.
      // Loaded per-device from .llm-wiki-local/github-backup.json. The
      // scheduler does an immediate catch-up pull then periodic backups;
      // onSynced reuses the same refresh path as project-open.
      import("@/lib/github-backup").then(async ({ loadGithubBackupConfig, githubTokenStatus, startGithubBackup, stopGithubBackup }) => {
        const ghCfg = await loadGithubBackupConfig(proj.path)
        if (!ghCfg.enabled) {
          stopGithubBackup()
          return
        }
        const status = await githubTokenStatus().catch(() => ({ hasToken: false }))
        if (status.hasToken && ghCfg.owner && ghCfg.repo) {
          startGithubBackup(proj, ghCfg, (res) => {
            void refreshAfterGithubSync(proj, res.pushedFiles)
          })
        } else {
          stopGithubBackup()
        }
      }).catch((err) => console.error("Failed to start GitHub backup:", err))

      // Start project source watch if enabled
      import("@/lib/project-file-sync").then(async ({
        startAllProjectFileSync,
        startProjectFileSync,
        stopAllProjectFileSync,
        stopProjectFileSync,
      }) => {
        const [configResult, allProjectsResult] = await Promise.allSettled([
          loadSourceWatchConfig(proj.id),
          loadSourceWatchAllProjects(),
        ])
        const config = configResult.status === "fulfilled"
          ? configResult.value
          : DEFAULT_SOURCE_WATCH_CONFIG
        const allProjects = allProjectsResult.status === "fulfilled"
          ? allProjectsResult.value
          : false
        if (configResult.status === "rejected") {
          console.error("Failed to load project source watch config:", configResult.reason)
        }
        if (allProjectsResult.status === "rejected") {
          console.error("Failed to load all-project source watch setting:", allProjectsResult.reason)
        }
        if (!isCurrentProject(proj)) return
        useWikiStore.getState().setSourceWatchConfig(config)
        useWikiStore.getState().setSourceWatchAllProjects(allProjects)
        if (config.enabled) {
          startProjectFileSync(proj, config).catch((err) =>
            console.error("Failed to start project file sync:", err)
          )
        } else {
          stopProjectFileSync().catch(() => {})
        }
        if (allProjects) {
          startAllProjectFileSync(proj)
        } else {
          stopAllProjectFileSync()
        }
      }).catch((err) => console.error("Failed to configure project file sync:", err))
      // Notify local clip server of the current project + all recent projects
      fetch("http://127.0.0.1:19827/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: proj.path }),
      }).catch(() => {})

      // Send all recent projects to clip server for extension project picker
      getRecentProjects().then((recents) => {
        const projects = recents.map((p) => ({ name: p.name, path: p.path }))
        fetch("http://127.0.0.1:19827/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projects }),
        }).catch(() => {})
      }).catch(() => {})
      // Load file tree
      try {
        const tree = await listDirectory(proj.path)
        setFileTree(tree)
      } catch (err) {
        console.error("Failed to load file tree:", err)
      }
      // Load chat preferences before restoring the conversations below.
      try {
        const savedChatPreferences = await loadChatPreferences(proj.path)
        useChatStore.getState().setUseWebSearch(savedChatPreferences.useWebSearch)
        useChatStore.getState().setUseAnyTxtSearch(savedChatPreferences.useAnyTxtSearch)
        useChatStore.getState().setAgentMode(savedChatPreferences.agentMode)
        useChatStore.getState().setRetrievalMode(savedChatPreferences.retrievalMode)
        useChatStore.getState().setDisabledSkills(savedChatPreferences.disabledSkills)
      } catch {
        // ignore, start fresh
      }
      // Load persisted activity items + flip any stale "running" status
      // to error (the previous webview died with those tasks still
      // in-flight, so the user shouldn't see a ghost spinner).
      try {
        const savedActivity = await loadActivityItems(proj.path)
        const hydrated = hydrateActivityItems(savedActivity)
        useActivityStore.getState().setItems(hydrated)
      } catch {
        // ignore, start fresh
      }
      // Never arm auto-save or allow another transition until all three
      // persisted stores have finished loading, including large review lists.
      await Promise.all([hydrateProjectChatStore(proj), hydrateProjectSideStores(proj)])
    }, () => {
      // If project loading fails after resetProjectState() and before persisted
      // review/lint/chat state has been restored, do not leave auto-save armed
      // against a half-loaded project with empty stores.
      setProject(null)
      setFileTree([])
      setSelectedFile(null)
    })
    void hydrateScheduledImportAfterOpen(proj)
  }

  async function handleSelectRecent(proj: WikiProject) {
    try {
      const validated = await openProject(proj.path)
      await handleProjectOpened(validated)
    } catch (err) {
      await appDialog.alert({ message: `Failed to open project: ${err}` })
    }
  }

  async function handleOpenProject() {
    const selected = await open({
      directory: true,
      multiple: false,
      title: i18n.t("welcome.openProject"),
    })
    if (!selected) return
    try {
      const proj = await openProject(selected)
      await handleProjectOpened(proj)
    } catch (err) {
      await appDialog.alert({ message: `Failed to open project: ${err}` })
    }
  }

  function handleSwitchProject() {
    return queueTransition(closeProjectStores)
  }

  async function closeProjectStores() {
    import("@/lib/project-file-sync").then(({ stopAllProjectFileSync }) => {
      stopAllProjectFileSync()
    }).catch(() => {})
    // Stop scheduled import before switching projects
    import("@/lib/scheduled-import").then(({ stopScheduledImport }) => {
      stopScheduledImport()
    }).catch(() => {})

    // Stop the GitHub backup scheduler too — the new project (if any)
    // re-evaluates and restarts it in handleProjectOpened.
    import("@/lib/github-backup").then(({ stopGithubBackup }) => {
      stopGithubBackup()
    }).catch(() => {})

    // Save current project's scheduled import config before clearing
    const currentProject = useWikiStore.getState().project
    if (currentProject) {
      const currentConfig = useWikiStore.getState().scheduledImportConfig
      saveScheduledImportConfig(currentProject.path, currentConfig).catch(() => {})
    }

    // Flush outgoing project's review/lint/chat to disk and suspend auto-save
    // before reset empties the stores. resumeAutoSave() runs when the next
    // project opens via handleProjectOpened.
    const { flushAndSuspendAutoSave } = await import("@/lib/auto-save")
    await flushAndSuspendAutoSave()

    // Clear all per-project state BEFORE flipping back to the welcome screen
    // so old data cannot leak in via any async render pass.
    const { resetProjectState } = await import("@/lib/reset-project-state")
    await resetProjectState()
    setProject(null)
    setFileTree([])
    setSelectedFile(null)
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-background text-muted-foreground">
        {i18n.t("common.loading")}
      </div>
    )
  }

  return (
    <AppShell>
      {project ? (
        <AppLayout onSwitchProject={handleSwitchProject} />
      ) : (
        <WelcomeScreen
          onCreateProject={() => setShowCreateDialog(true)}
          onOpenProject={handleOpenProject}
          onSelectProject={handleSelectRecent}
        />
      )}
      <CreateProjectDialog
        open={showCreateDialog}
        onOpenChange={setShowCreateDialog}
        onCreated={handleProjectOpened}
      />
    </AppShell>
  )
}

export default App
