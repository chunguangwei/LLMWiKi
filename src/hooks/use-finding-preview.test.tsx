// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { useWikiStore } from "@/stores/wiki-store"
import { readFile } from "@/commands/fs"
import { findingPaths, useFindingPreview } from "./use-finding-preview"

vi.mock("@/commands/fs", () => ({ readFile: vi.fn() }))

it("resolves project paths without a second wiki prefix or Markdown extension", () => {
  expect(findingPaths("C:\\Notes", "c:\\notes\\wiki\\a.md")).toEqual(["C:/Notes/wiki/a.md"])
  expect(findingPaths("/kb/", "wiki/a")).toEqual(["/kb/wiki/a", "/kb/wiki/a.md"])
  expect(findingPaths("/kb", "raw/a.pdf")).toEqual(["/kb/raw/a.pdf"])
  expect(findingPaths("/kb", "../a.md")).toEqual([])
  expect(findingPaths("/kb", "/kb-other/wiki/a.md")).toEqual([])
})

it.each(["lint", "review"] as const)("ignores stale %s reads and errors", async view => {
  const initial = useWikiStore.getState()
  const open = vi.fn()
  const fail = vi.fn()
  const root = createRoot(document.createElement("div"))
  let preview!: ReturnType<typeof useFindingPreview>
  function Test() {
    preview = useFindingPreview(view)
    return null
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  try {
    useWikiStore.setState({ activeView: view, project: { id: "a", name: "A", path: "/kb" }, openFileInPreview: open })
    act(() => root.render(<Test />))
    let finish!: (value: string) => void
    const first = new Promise<string>(resolve => { finish = resolve })
    vi.mocked(readFile).mockReturnValueOnce(first).mockResolvedValueOnce("second")
    const pending = preview("a.md", fail)
    await preview("b.md", fail)
    finish("first")
    await pending
    expect(open.mock.calls).toEqual([["/kb/wiki/b.md", "second"]])
    let rejectLate!: (error: Error) => void
    const late = new Promise<string>((_, reject) => { rejectLate = reject })
    vi.mocked(readFile).mockReturnValueOnce(late)
    const leaving = preview("c", fail)
    useWikiStore.setState({ activeView: "chat" })
    rejectLate(new Error("not found"))
    await leaving
    expect(fail).not.toHaveBeenCalled()
    expect(readFile).toHaveBeenCalledTimes(3)
  } finally {
    act(() => root.unmount())
    useWikiStore.setState(initial, true)
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  }
})
