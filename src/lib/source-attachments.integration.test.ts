import { afterEach, beforeEach, expect, it, vi } from "vitest"
import fs from "node:fs/promises"
import { createTempProject, realFs, writeFileRaw, readFileRaw } from "@/test-helpers/fs-temp"
import { importSourceFolder } from "./source-lifecycle"
import { extractAndSaveMarkdownImages, buildImageMarkdownSection, findLocalMarkdownImageRefs } from "./extract-source-images"
import { resolveMarkdownImageSrc } from "./markdown-image-resolver"

vi.mock("@/commands/fs", () => ({
  ...realFs,
  readFileAsBase64: async (path: string) => ({ base64: await fs.readFile(path, "base64") }),
}))
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path, invoke: vi.fn() }))
vi.mock("@/lib/ingest-queue", () => ({ enqueueBatch: vi.fn() }))

let tmp: Awaited<ReturnType<typeof createTempProject>>
beforeEach(async () => { tmp = await createTempProject() })
afterEach(async () => { await tmp.cleanup() })

async function importNotes(folder: string) {
  return importSourceFolder({ id: "test", name: "test", path: tmp.path + "/project" },
    tmp.path + "/" + folder, { provider: "openai", apiKey: "" } as never)
}

it("retains relative media previews after importing a folder", async () => {
  await writeFileRaw(tmp.path + "/Notes/media/图 1.png", "photo")
  await writeFileRaw(tmp.path + "/Notes/note.md", "![](media/图%201.png)")
  await importNotes("Notes")
  const root = tmp.path + "/project"
  const url = resolveMarkdownImageSrc("./media/图%201.png", root, "raw/sources/Notes")
  expect(await readFileRaw(url)).toBe("photo")
  expect(resolveMarkdownImageSrc("../media/图%201.png", root, root + "/raw/sources/Notes/chapter")).toBe(url)
})

it("does not reserve a directory if all files are excluded", async () => {
  await writeFileRaw(tmp.path + "/Notes/draft-private.md", "excluded")
  expect((await importNotes("Notes")).imported).toEqual([])
  expect(await realFs.fileExists(tmp.path + "/project/raw/sources/Notes")).toBe(false)
})

it("preserves both same-name folder trees, including their attachments", async () => {
  for (const owner of ["a", "b"]) {
    await writeFileRaw(tmp.path + "/" + owner + "/Notes/media/chart.png", owner)
    await writeFileRaw(tmp.path + "/" + owner + "/Notes/note.md", "![](media/chart.png)")
    await importNotes(owner + "/Notes")
  }
  const root = tmp.path + "/project/raw/sources"
  const folders = await fs.readdir(root)
  expect(folders).toHaveLength(2)
  expect(await readFileRaw(root + "/Notes/media/chart.png")).toBe("a")
  expect(await readFileRaw(root + "/Notes-2/media/chart.png")).toBe("b")
})

it("copies real local images with spaces and parentheses and emits valid summary links", async () => {
  const dir = tmp.path + "/raw/sources"
  await writeFileRaw(dir + "/图 (1).png", "a")
  await writeFileRaw(dir + "/图 (2).png", "b")
  const md = '![a](<图 (1).png> "test") ![b](图%20(2).png) ![[./图 (1).png|300]]'
  const images = await extractAndSaveMarkdownImages(tmp.path, dir + "/note.md", md)
  expect(images).toHaveLength(2)
  expect(await readFileRaw(images[1].absPath)).toBe("b")
  const section = buildImageMarkdownSection(images)
  expect(section).not.toContain("图 (1).png")
  expect(findLocalMarkdownImageRefs(section)).toEqual(images.map(i => i.relPath))
})

it("ignores code examples, remote embeds and references outside the project", async () => {
  await writeFileRaw(tmp.path + "/outside.png", "unrelated")
  const root = tmp.path + "/project"
  await writeFileRaw(root + "/raw/sources/inside.png", "inside")
  const md = ["`![](inside.png)`", "~~~", "![[inside.png]]", "~~~", "![](../../../outside.png)", "![](//host/a.png)"].join("\n")
  expect(await extractAndSaveMarkdownImages(root, root + "/raw/sources/a.md", md)).toEqual([])
})

it("decodes once and accepts query strings without losing escaped filename characters", () => {
  expect(findLocalMarkdownImageRefs("![](a%23b.png?v=2#top) ![](a%2520.png)")).toEqual(["a#b.png", "a%20.png"])
})
