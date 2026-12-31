import { beforeEach, describe, expect, it, vi } from "vitest"

const storage = vi.hoisted(() => new Map<string, unknown>())
const save = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({
    get: async <T>(key: string) => storage.get(key) as T | undefined,
    set: async (key: string, value: unknown) => {
      storage.set(key, value)
    },
    save,
  })),
}))

describe("source watch all-projects persistence", () => {
  beforeEach(() => {
    storage.clear()
    save.mockClear()
  })

  it("respects explicitly deselected image types after reopening", async () => {
    const { loadSourceWatchConfig, saveSourceWatchConfig } = await import("./project-store")
    const { DEFAULT_SOURCE_WATCH_CONFIG } = await import("./source-watch-config")
    const includeExtensions = DEFAULT_SOURCE_WATCH_CONFIG.includeExtensions.filter(ext => !["jpg", "jpeg", "png"].includes(ext))
    await saveSourceWatchConfig({ ...DEFAULT_SOURCE_WATCH_CONFIG, includeExtensions }, "A")
    expect((await loadSourceWatchConfig("A")).includeExtensions).toEqual(includeExtensions)
  })

  it("defaults off and round-trips the global option", async () => {
    const {
      loadSourceWatchAllProjects,
      saveSourceWatchAllProjects,
    } = await import("./project-store")

    expect(await loadSourceWatchAllProjects()).toBe(false)
    await saveSourceWatchAllProjects(true)
    expect(await loadSourceWatchAllProjects()).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)

    await saveSourceWatchAllProjects(false)
    expect(await loadSourceWatchAllProjects()).toBe(false)
  })
})
