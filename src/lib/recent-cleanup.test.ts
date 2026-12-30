import { expect, it, vi } from "vitest"
import { removeFromRecentProjects } from "./project-store"

const data = new Map<string, unknown>()
vi.mock("@tauri-apps/plugin-store", () => ({ load: async () => ({
  get: (key: string) => data.get(key),
  set: (key: string, value: unknown) => data.set(key, value),
  delete: (key: string) => data.delete(key),
  save: async () => {},
}) }))

it.each(["missing", "moved", "available"])("removes only the intended recent project records (%s)", async (mode) => {
  data.clear()
  const project = { id: "a", path: "C:\\Old", name: "A" }
  const other = { id: "b", path: "/keep", name: "B" }
  const registry = { a: { ...project, path: mode === "moved" ? "C:/New" : "C:/Old" }, b: other }
  data.set("recentProjects", [project, other])
  data.set("lastProject", project)
  data.set("projectRegistry", registry)
  data.set("scheduledImportConfig:C:/Old", { enabled: true })
  const keys = ["projectLlmOverrides", "projectOutputLanguages", "projectFileSyncEnabled", "sourceWatchConfig"]
  for (const key of keys) data.set(key, { a: true, b: true, default: false })
  await removeFromRecentProjects(project.path, mode === "available" ? undefined : project.id)
  expect(data.get("recentProjects")).toEqual([other])
  expect(data.has("lastProject")).toBe(false)
  expect(data.has("scheduledImportConfig:C:/Old")).toBe(mode === "available")
  expect(data.get("projectRegistry")).toEqual(mode === "missing" ? { b: other } : registry)
  for (const key of keys) expect(data.get(key)).toEqual(mode === "missing"
    ? { b: true, default: false } : { a: true, b: true, default: false })
})

it("retains a scheduled import when another registered project owns the same path", async () => {
  data.clear()
  const stale = { id: "old", path: "/archive", name: "Old" }
  const replacement = { ...stale, id: "new" }
  data.set("recentProjects", [stale])
  data.set("projectRegistry", { new: replacement })
  data.set("scheduledImportConfig:/archive", { enabled: true })
  await removeFromRecentProjects(stale.path, stale.id)
  expect(data.get("scheduledImportConfig:/archive")).toEqual({ enabled: true })
  expect(data.get("projectRegistry")).toEqual({ new: replacement })
})
