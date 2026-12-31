/**
 * wiki-graph.test.ts — regression tests for frontmatter-scoped title/type extraction
 *
 * extractTitle/extractType previously searched for `title:`/`type:` anywhere in the
 * whole file content, not just inside the `---...---` frontmatter block, because the
 * lazy `[\s\S]*?` in their regexes was never required to stop at the closing `---`.
 * A body line that merely starts with `title:` or `type:` (plain prose, not YAML)
 * could be misread as the frontmatter value.
 */
import { describe, it, expect, vi } from "vitest"
import type { FileNode } from "@/types/wiki"

const mockListDirectory = vi.fn()
const mockReadFile = vi.fn()

vi.mock("@/commands/fs", () => ({
  listDirectory: (...args: unknown[]) => mockListDirectory(...args),
  readFile: (...args: unknown[]) => mockReadFile(...args),
}))

async function loadBuildWikiGraph() {
  const mod = await import("../wiki-graph")
  return mod.buildWikiGraph
}

function mdFile(name: string): FileNode {
  return { name, path: `/project/wiki/${name}`, is_dir: false }
}

describe("buildWikiGraph frontmatter extraction", () => {
  it("does not read a title: line from the document body as the frontmatter title", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([mdFile("page.md")])
    mockReadFile.mockResolvedValue(
      "---\ntype: entity\n---\n# Real Heading\n\nSome text.\ntitle: not-frontmatter-at-all\n",
    )

    const graph = await buildWikiGraph("/project")

    expect(graph.nodes).toHaveLength(1)
    expect(graph.nodes[0].label).toBe("Real Heading")
  })

  it("does not read a type: line from the document body as the frontmatter type", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([mdFile("page.md")])
    mockReadFile.mockResolvedValue(
      "---\ntitle: Real Page\n---\n# Real Page\n\nSome text.\ntype: query\nMore text.\n",
    )

    const graph = await buildWikiGraph("/project")

    // A misread type of "query" would match HIDDEN_TYPES and silently drop the page.
    expect(graph.nodes).toHaveLength(1)
    expect(graph.nodes[0].type).toBe("other")
  })

  it("parses CRLF frontmatter consistently with the rest of the application", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([mdFile("page.md")])
    mockReadFile.mockResolvedValue(
      "---\r\ntitle: CRLF Page\r\ntype: entity\r\n---\r\n# Fallback Heading\r\n",
    )

    const graph = await buildWikiGraph("/project")

    expect(graph.nodes).toHaveLength(1)
    expect(graph.nodes[0]).toMatchObject({ label: "CRLF Page", type: "entity" })
  })

  it("uses YAML parsing for quoted values that contain a colon", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([mdFile("page.md")])
    mockReadFile.mockResolvedValue(
      '---\ntitle: "Attention: Architecture"\ntype: "Concept"\n---\n# Fallback Heading\n',
    )

    const graph = await buildWikiGraph("/project")

    expect(graph.nodes).toHaveLength(1)
    expect(graph.nodes[0]).toMatchObject({ label: "Attention: Architecture", type: "concept" })
  })

  it("resolves case and space variants without dropping links", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([
      mdFile("Source.md"),
      mdFile("target-page.md"),
    ])
    mockReadFile.mockImplementation(async (path: string) =>
      path.endsWith("Source.md")
        ? "# Source\n\n[[Target Page]]"
        : "# Target",
    )

    const graph = await buildWikiGraph("/project")

    expect(graph.edges).toEqual([
      expect.objectContaining({ source: "Source", target: "target-page" }),
    ])
  })

  it("includes frontmatter related entries as graph edges", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([
      mdFile("source.md"),
      { ...mdFile("target.md"), path: "/related-project/wiki/concepts/target.md" },
    ])
    mockReadFile.mockImplementation(async (path: string) =>
      path.endsWith("source.md")
        ? "---\nrelated: [wiki/concepts/target.md]\n---\n# Source"
        : "# Target",
    )

    const graph = await buildWikiGraph("/related-project")

    expect(graph.edges).toEqual([
      expect.objectContaining({ source: "source", target: "target" }),
    ])
  })

  it("prefers an exact page id when case-folded aliases collide", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockResolvedValue([
      mdFile("source.md"),
      mdFile("Foo.md"),
      mdFile("foo.md"),
    ])
    mockReadFile.mockImplementation(async (path: string) =>
      path.endsWith("source.md") ? "# Source\n\n[[foo]]" : "# Target",
    )

    const graph = await buildWikiGraph("/case-project")

    expect(graph.edges).toEqual([
      expect.objectContaining({ source: "source", target: "foo" }),
    ])
  })

  it("reuses an unchanged graph by project data version", async () => {
    const buildWikiGraph = await loadBuildWikiGraph()
    mockListDirectory.mockClear()
    mockReadFile.mockClear()
    mockListDirectory.mockResolvedValue([mdFile("cached.md")])
    mockReadFile.mockResolvedValue("# Cached")

    const first = await buildWikiGraph("/cached-project", 42)
    const second = await buildWikiGraph("/cached-project", 42)

    expect(second).toBe(first)
    // Topology and relevance now share one disk snapshot.
    expect(mockListDirectory).toHaveBeenCalledTimes(1)
    expect(mockReadFile).toHaveBeenCalledTimes(1)
  })
})

it("keeps same-name nodes distinct, excludes queries and counts each visible pair once", async () => {
  const build = await loadBuildWikiGraph()
  const pages: Record<string, string> = {
    "source.md": "---\nrelated: [entities/topic.md]\n---\n[[wiki/concepts/Topic.md#Intro|A]] [[concepts/topic]]",
    "concepts/topic.md": "[[source]]",
    "entities/topic.md": "",
    "queries/topic.md": "---\ntype: query\n---\n",
    "other.md": "[[topic]] [[wrong/topic]]",
  }
  mockListDirectory.mockResolvedValue(Object.keys(pages).map(path => ({
    name: path.split("/").pop(), path: "/graph/wiki/" + path, is_dir: false,
  })))
  mockReadFile.mockImplementation(async (path: string) => pages[path.slice("/graph/wiki/".length)])
  const graph = await build("/graph")
  expect(graph.nodes.map(n => n.id)).toEqual(["source", "concepts/topic", "entities/topic", "other"])
  expect(graph.nodes.map(n => n.linkCount)).toEqual([2, 1, 1, 0])
  expect(graph.edges).toHaveLength(2)
})

it("retries a failed directory scan without requiring a new version", async () => {
  const build = await loadBuildWikiGraph()
  mockListDirectory.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([mdFile("back.md")])
  mockReadFile.mockResolvedValue("# Back")
  await expect(build("/retry", 5)).rejects.toThrow("offline")
  expect((await build("/retry", 5)).nodes).toHaveLength(1)
})

it("refreshes both layout and retrieval data on demand at the same version", async () => {
  const build = await loadBuildWikiGraph()
  const { buildRetrievalGraph, clearGraphCache } = await import("../graph-relevance")
  mockListDirectory.mockResolvedValue([mdFile("entry.md")])
  mockReadFile.mockResolvedValue("# Initial")
  expect((await build("/project", 8)).nodes[0].label).toBe("Initial")
  mockReadFile.mockResolvedValue("# Edited")
  expect((await build("/project", 8, true)).nodes[0].label).toBe("Edited")
  expect((await buildRetrievalGraph("/project", 8)).nodes.get("entry")?.title).toBe("Edited")
  clearGraphCache()
  mockReadFile.mockResolvedValue("# Reopened")
  expect((await build("/project", 8)).nodes[0].label).toBe("Reopened")
})

it("builds a 4,000-page hub with one read per page and unique links", async () => {
  const build = await loadBuildWikiGraph()
  const pages = Array.from({ length: 4000 }, (_, i) => mdFile("page-" + i + ".md"))
  mockListDirectory.mockResolvedValue(pages)
  mockReadFile.mockClear()
  mockReadFile.mockImplementation(async (path: string) =>
    path.endsWith("/page-0.md") ? "# Hub" : "[[page-0]] [[wiki/page-0.md#Heading]]")
  const result = await build("/project", 4000)
  expect(result.nodes).toHaveLength(4000)
  expect(result.edges).toHaveLength(3999)
  expect(result.nodes[0].linkCount).toBe(3999)
  expect(mockReadFile).toHaveBeenCalledTimes(4000)
})
