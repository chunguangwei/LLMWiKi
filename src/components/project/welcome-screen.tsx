import { useEffect, useState } from "react"
import { Folder, FolderOpen, FolderX, LoaderCircle, Plus, RefreshCw, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { fileExists } from "@/commands/fs"
import { getRecentProjects, removeFromRecentProjects } from "@/lib/project-store"
import { useAppDialog } from "@/stores/app-dialog-store"
import logo from "@/assets/brand/llm-wiki-icon.svg"
import type { WikiProject } from "@/types/wiki"

interface WelcomeScreenProps {
  onCreateProject: () => void
  onOpenProject: () => Promise<void>
  onSelectProject: (project: WikiProject) => Promise<void>
}

export function WelcomeScreen({ onCreateProject, onOpenProject, onSelectProject }: WelcomeScreenProps) {
  const { t } = useTranslation()
  const dialog = useAppDialog()
  const [projects, setProjects] = useState<WikiProject[]>([])
  const [missing, setMissing] = useState<Set<string>>(new Set())
  const [revision, refresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    setMissing(new Set())
    getRecentProjects().then((items) => {
      if (!active) return
      setProjects(items)
      // A disconnected volume must not block other projects or look like a deletion.
      for (const item of items) {
        void fileExists(item.path, { strict: true }).then((exists) => {
          if (active && !exists) setMissing((prev) => new Set(prev).add(item.path))
        }).catch(() => {}) // Unknown permissions: keep Open available.
      }
    }).catch(() => { if (active) setFailed(true) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [revision])

  async function runAction(key: string, action: () => Promise<void>) {
    if (busy !== null) return
    setBusy(key)
    try {
      await action()
    } catch (err) {
      await dialog.alert({ title: t("errors.generic"), message: String(err) })
    } finally {
      setBusy(null)
    }
  }

  async function remove(project: WikiProject) {
    // A removal can happen before the background existence check finishes.
    let forget = false
    try {
      forget = Boolean(project.id) && !await fileExists(project.path, { strict: true })
    } catch {
      // An inaccessible location is not proof that the project is gone.
    }
    if (forget) {
      if (!await dialog.confirm({
        title: t("welcome.forget", { name: project.name }),
        message: t("welcome.forgetDetail", { path: project.path }),
        confirmLabel: t("common.remove"), variant: "destructive",
      })) return
      // Recheck after confirmation in case an external drive was reconnected.
      if (await fileExists(project.path, { strict: true })) {
        refresh((n) => n + 1)
        return
      }
    }
    await removeFromRecentProjects(project.path, forget ? project.id : undefined)
    refresh((n) => n + 1)
  }

  return (
    <main className="flex min-h-0 flex-1 overflow-y-auto bg-background px-5 py-10">
      <div className="m-auto w-full min-w-0 max-w-lg">
        <header className="flex flex-col items-center text-center">
          <img src={logo} alt="" className="mb-5 size-20 drop-shadow-sm" />
          <h1 className="text-3xl font-semibold tracking-tight">{t("app.title")}</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("app.subtitle")}</p>
        </header>
        <div className="mt-7 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
          <Button className="h-auto min-h-11 whitespace-normal py-2" disabled={busy !== null} onClick={onCreateProject}>
            <Plus aria-hidden />{t("welcome.newProject")}
          </Button>
          <Button className="h-auto min-h-11 whitespace-normal py-2" variant="outline" disabled={busy !== null}
            onClick={() => runAction("open", onOpenProject)}>
            <FolderOpen aria-hidden />{t("welcome.openProject")}
          </Button>
        </div>
        {(projects.length > 0 || loading || failed) && (
          <section className="mt-9" aria-busy={loading} aria-labelledby="recent-heading">
            <div className="mb-2 flex items-center justify-between">
              <h2 id="recent-heading" className="text-sm font-semibold">{t("welcome.recentProjects")}</h2>
              <Button variant="ghost" size="icon" disabled={loading || busy !== null} onClick={() => refresh((n) => n + 1)}
                aria-label={t("welcome.refresh")} title={t("welcome.refresh")}>
                <RefreshCw aria-hidden className={loading ? "animate-spin" : ""} />
              </Button>
            </div>
            {failed && <p role="alert" className="mb-2 text-sm text-destructive">{t("welcome.loadFailed")}</p>}
            <ul className="divide-y rounded-xl border bg-card empty:hidden">
              {projects.map((project) => {
                const absent = missing.has(project.path)
                const Icon = busy === project.path ? LoaderCircle : absent ? FolderX : Folder
                const label = t("welcome.remove", { name: project.name })
                return (
                  <li key={project.path} className="group flex items-center gap-1 px-2 first:rounded-t-xl last:rounded-b-xl focus-within:bg-muted/60 hover:bg-muted/60">
                    <button type="button" disabled={busy !== null || absent} title={project.path}
                      onClick={() => runAction(project.path, () => onSelectProject(project))}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 text-left">
                      <Icon aria-hidden className={`size-5 shrink-0 ${busy === project.path ? "animate-spin" : ""} ${absent ? "text-muted-foreground" : "text-sidebar-primary"}`} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{project.name}</span>
                        <span className="block truncate text-xs leading-5 text-muted-foreground" dir="auto">{project.path}</span>
                        {absent && <span className="block text-xs text-amber-800 dark:text-amber-300">{t("welcome.missing")}</span>}
                      </span>
                    </button>
                    <Button variant="ghost" size="icon-lg" aria-label={label} title={label} disabled={loading || busy !== null}
                      className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => runAction("remove", () => remove(project))}><X aria-hidden /></Button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
    </main>
  )
}
