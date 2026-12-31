import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createTempProject, realFs, writeFileRaw, readFileRaw } from "@/test-helpers/fs-temp"
import { saveQueryPage, saveReviewPages } from "./save-wiki-pages"
import { readFile } from "@/commands/fs"

vi.mock("@/commands/fs", () => ({ ...realFs, readFile: vi.fn(realFs.readFile) }))

let tmp: Awaited<ReturnType<typeof createTempProject>>
beforeEach(async () => {
  tmp = await createTempProject()
  vi.useFakeTimers({ toFake: ["Date"] })
})
afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(readFile).mockReset()
  await tmp.cleanup()
})

it("keeps same-second saves distinct and preserves concurrent index and log updates", async () => {
  const pp = tmp.path
  const initial = "# Wiki Index\r\n~~~md\r\n## Queries\r\n~~~\r\n## Queries Archive\r\n## Queries"
  await writeFileRaw(pp + "/wiki/index.md", initial)
  await writeFileRaw(pp + "/wiki/log.md", "# Existing log")
  const [first, second, [review]] = await Promise.all([
    saveQueryPage(pp, "# Report $&\nfirst"),
    saveQueryPage(pp, "# Report $&\nsecond"),
    saveReviewPages(pp, [{ title: "Alpha", dir: "concepts", pageType: "concept" }], "review body"),
  ])
  expect(second.fileName).toBe(first.fileName.replace(/\.md$/, "-2.md"))
  expect(await readFileRaw(first.filePath)).toContain("first")
  expect(await readFileRaw(second.filePath)).toContain("second")
  const index = await readFileRaw(pp + "/wiki/index.md")
  const log = await readFileRaw(pp + "/wiki/log.md")
  expect(index.startsWith(initial + "\r\n")).toBe(true)
  expect(index).toContain("|Report $&]]")
  expect(log).toContain("# Existing log")
  for (const page of [first, second, review]) {
    expect(index).toContain(`[[${page.dir}/${page.fileName.slice(0, -3)}|`)
    expect(log).toContain(page.fileName)
  }
})

it.each(["index", "log"])("stops before any write when the existing %s cannot be read", async name => {
  const pp = tmp.path
  await writeFileRaw(pp + "/wiki/" + name + ".md", "keep this")
  vi.mocked(readFile).mockRejectedValueOnce(new Error("read failed"))
  await expect(saveQueryPage(pp, "New answer")).rejects.toThrow("read failed")
  expect(await readFileRaw(pp + "/wiki/" + name + ".md")).toBe("keep this")
  expect(await realFs.listDirectory(pp + "/wiki/queries")).toEqual([])
})

it("does not create empty pages from reasoning-only answers", async () => {
  await expect(saveQueryPage(tmp.path, "<think>only</think>")).rejects.toThrow("No answer")
})

it("leaves index metadata intact when it contains a heading-like comment", async () => {
  const metadata = "---\ntitle: Home\n## Queries\ntags: []\n---\n"
  await writeFileRaw(tmp.path + "/wiki/index.md", metadata + "# Home\n## Queries\n")
  const page = await saveQueryPage(tmp.path, "New answer")
  const index = await readFileRaw(tmp.path + "/wiki/index.md")
  expect(index).toContain(metadata + "# Home\n## Queries\n- [[queries/" + page.fileName.slice(0, -3))
})
