// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import "@/i18n"
import { WelcomeScreen } from "./welcome-screen"

const mocks = vi.hoisted(() => ({
  exists: vi.fn(), remove: vi.fn(), confirm: vi.fn(), select: vi.fn(),
}))
vi.mock("@/commands/fs", () => ({ fileExists: mocks.exists }))
vi.mock("@/stores/app-dialog-store", () => ({ useAppDialog: () => ({ confirm: mocks.confirm }) }))
vi.mock("@/lib/project-store", () => ({
  getRecentProjects: async () => [{ name: "Archive", id: "a", path: "/Archive" }],
  removeFromRecentProjects: mocks.remove,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.resetAllMocks())

it.each(["cancel", "reconnect", "confirm"])("protects missing project settings on removal (%s)", async (mode) => {
  mocks.exists.mockResolvedValue(false)
  mocks.confirm.mockImplementation(async () => {
    if (mode === "reconnect") mocks.exists.mockResolvedValue(true)
    return mode !== "cancel"
  })
  const container = document.createElement("div")
  const root = createRoot(container)
  try {
    await act(async () => root.render(<WelcomeScreen onCreateProject={vi.fn()} onOpenProject={vi.fn()} onSelectProject={mocks.select} />))
    const [open, remove] = container.querySelectorAll<HTMLButtonElement>("li button")
    expect(open.disabled).toBe(true)
    await act(async () => remove.click())
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.confirm).toHaveBeenCalledOnce()
    if (mode === "confirm") expect(mocks.remove).toHaveBeenCalledWith("/Archive", "a")
    else expect(mocks.remove).not.toHaveBeenCalled()
    if (mode === "reconnect") expect(open.disabled).toBe(false)
  } finally {
    await act(async () => root.unmount())
  }
})
