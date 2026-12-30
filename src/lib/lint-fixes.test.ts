import { beforeEach, describe, expect, it, vi } from "vitest"

const fsMocks = vi.hoisted(() => ({
  createDirectory: vi.fn(),
  fileExists: vi.fn(),
  writeFile: vi.fn(),
}))

vi.mock("@/commands/fs", () => fsMocks)

import {
  appendWikilink,
  canAutoFix,
  lintTarget,
  ensureBrokenLinkStub,
  rewriteWikilinkTarget,
  stubRelativePathFromBrokenTarget,
} from "./lint-fixes"

beforeEach(() => {
  fsMocks.createDirectory.mockReset()
  fsMocks.fileExists.mockReset()
  fsMocks.writeFile.mockReset()
})

describe("rewriteWikilinkTarget", () => {
  it("keeps the heading and display alias when correcting a page path", () => {
    expect(rewriteWikilinkTarget("[[old#Intro|start]] [[old#End]]", "old#Intro", "new.md")).toBe("[[new#Intro|start]] [[old#End]]")
    expect(stubRelativePathFromBrokenTarget("entities/topic#Intro")).toBe("entities/topic.md")
  })

  it("rewrites a matching wikilink and preserves aliases", () => {
    const out = rewriteWikilinkTarget(
      "See [[transfomer|the Transformer page]] and [[attention]].",
      "transfomer",
      "entities/transformer.md",
    )

    expect(out).toBe("See [[entities/transformer|the Transformer page]] and [[attention]].")
  })

  it("leaves non-matching wikilinks byte-identical", () => {
    const input = "See [[attention|Attention]] only."
    expect(rewriteWikilinkTarget(input, "transformer", "entities/transformer.md")).toBe(input)
  })
})

describe("appendWikilink", () => {
  it("does not duplicate an existing aliased wikilink", () => {
    const input = "See [[entities/transformer|Transformer]]."
    expect(appendWikilink(input, "entities/transformer.md")).toBe(input)
  })

  it("appends a related section when the target is absent", () => {
    expect(appendWikilink("# Page\nBody", "entities/transformer.md")).toBe(
      "# Page\nBody\n\n## Related\n- [[entities/transformer]]\n",
    )
  })

  it("adds to an existing related section without duplicating the heading", () => {
    const out = appendWikilink(
      "# Page\n\n## Related\n- [[entities/attention]]\n",
      "entities/transformer.md",
    )

    expect(out.match(/^## Related$/gm)).toHaveLength(1)
    expect(out).toContain("## Related\n- [[entities/transformer]]\n- [[entities/attention]]")
  })
})

describe("ensureBrokenLinkStub", () => {
  it("reuses an existing slugified target instead of overwriting it", async () => {
    fsMocks.fileExists.mockResolvedValue(true)

    const result = await ensureBrokenLinkStub("/project", "Foo Bar")

    expect(result).toEqual({
      fullPath: "/project/wiki/queries/foo-bar.md",
      relativePath: "queries/foo-bar.md",
      created: false,
    })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
  })

  it("creates a safe stub path when no target exists", async () => {
    fsMocks.fileExists.mockResolvedValue(false)

    const result = await ensureBrokenLinkStub("/project", "Foo Bar")

    expect(result.relativePath).toBe("queries/foo-bar.md")
    expect(fsMocks.createDirectory).toHaveBeenCalledWith("/project/wiki/queries")
    expect(fsMocks.writeFile).toHaveBeenCalledWith(
      "/project/wiki/queries/foo-bar.md",
      expect.stringContaining("type: query\ntitle: \"Foo Bar\""),
    )
  })

  it("uses the destination folder type for explicit knowledge paths", async () => {
    fsMocks.fileExists.mockResolvedValue(false)

    await ensureBrokenLinkStub("/project", "concepts/Clash Detection")

    expect(fsMocks.writeFile).toHaveBeenCalledWith(
      "/project/wiki/concepts/clash-detection.md",
      expect.stringContaining("type: concept\ntitle: \"Clash Detection\""),
    )
  })

  it("singularizes known schema folders when creating stubs", async () => {
    fsMocks.fileExists.mockResolvedValue(false)

    await ensureBrokenLinkStub("/project", "standards/Release Gate")

    expect(fsMocks.writeFile).toHaveBeenCalledWith(
      "/project/wiki/standards/release-gate.md",
      expect.stringContaining("type: standard\ntitle: \"Release Gate\""),
    )
  })

  it("keeps explicit wiki subdirectories when building stub paths", () => {
    expect(stubRelativePathFromBrokenTarget("concepts/Foo Bar")).toBe("concepts/foo-bar.md")
  })
})

it("uses affected files for semantic findings and reserves auto-fix for actionable links", () => {
  const item = { type: "semantic" as const, page: "Merge both arguments", affectedPages: ["comparisons/a.md"] }
  expect(lintTarget(item)).toBe("comparisons/a.md")
  expect(lintTarget({ ...item, affectedPages: [] })).toBeUndefined()
  expect(canAutoFix(item)).toBe(false)
  expect(canAutoFix({ type: "broken-link", brokenTarget: "abc" })).toBe(true)
  expect(canAutoFix({ type: "orphan" })).toBe(false)
})
