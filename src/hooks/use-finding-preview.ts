import { useCallback, useEffect, useRef } from "react"
import { readFile } from "@/commands/fs"
import { getRelativePath, isAbsolutePath, normalizePath } from "@/lib/path-utils"
import { useWikiStore } from "@/stores/wiki-store"

export function findingPaths(root: string, page: string): string[] {
  const base = normalizePath(root).replace(/\/$/, "")
  const relative = getRelativePath(page.trim(), base)
  if (!relative || isAbsolutePath(relative) || relative.split("/").includes("..")) return []
  const path = /^(wiki|raw)\//.test(relative) ? `${base}/${relative}` : `${base}/wiki/${relative}`
  return /\.md$/i.test(path) || relative.startsWith("raw/") ? [path] : [path, path + ".md"]
}

export function useFindingPreview(view: "lint" | "review") {
  const request = useRef(0)
  const project = useWikiStore(s => s.project)
  useEffect(() => () => { request.current++ }, [project?.id, project?.path, view])

  return useCallback(async (page: string, failed: () => void) => {
    if (!project) return
    const token = ++request.current
    function current() {
      const state = useWikiStore.getState()
      return token === request.current && state.activeView === view &&
        state.project?.id === project?.id && state.project?.path === project?.path
    }
    for (const path of findingPaths(project.path, page)) {
      if (!current()) return
      let content: string
      try {
        content = await readFile(path)
      } catch {
        continue
      }
      if (current()) useWikiStore.getState().openFileInPreview(path, content)
      return
    }
    if (current()) failed()
  }, [project, view])
}
