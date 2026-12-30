/**
 * Unit coverage for `buildDedupLlmCall`. Mocks streamChat so we can
 * pin the request overrides it forwards — specifically that dedup
 * (like every other structured-output caller) disables thinking. A
 * reasoning-capable model left thinking-on burns its whole budget on
 * chain-of-thought and ends the stream with empty content, which on
 * the scan path runs silently to the 30-min backstop and surfaces as
 * a bare "Request cancelled".
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// vi.mock is hoisted above imports; vi.hoisted keeps the fn out of the TDZ.
const {
  mockCandidatePairs,
  mockClusterByPairs,
  mockListDirectory,
  mockLoadEmbeddingConfig,
  mockLoadNotDuplicates,
  mockReadFile,
  mockStreamChat,
} = vi.hoisted(() => ({
  mockCandidatePairs: vi.fn(),
  mockClusterByPairs: vi.fn(),
  mockListDirectory: vi.fn(),
  mockLoadEmbeddingConfig: vi.fn(),
  mockLoadNotDuplicates: vi.fn(),
  mockReadFile: vi.fn(),
  mockStreamChat: vi.fn(),
}))
vi.mock("./llm-client", async () => {
  const actual = await vi.importActual<typeof import("./llm-client")>("./llm-client")
  return { ...actual, streamChat: mockStreamChat }
})
vi.mock("@/commands/fs", () => ({
  listDirectory: mockListDirectory,
  readFile: mockReadFile,
  writeFile: vi.fn(),
  writeFileAtomic: vi.fn(),
  deleteFile: vi.fn(),
}))
vi.mock("@/lib/project-store", () => ({
  loadEmbeddingConfig: mockLoadEmbeddingConfig,
}))
vi.mock("./dedup-storage", () => ({
  loadNotDuplicates: mockLoadNotDuplicates,
}))
vi.mock("@/lib/dedup_embedding", () => ({
  candidatePairs: mockCandidatePairs,
  clusterByPairs: mockClusterByPairs,
  DuplicatePrefilterCancelledError: class DuplicatePrefilterCancelledError extends Error {
    name = "AbortError"
  },
}))

import { writeFile, writeFileAtomic, deleteFile } from "@/commands/fs"
import { buildDedupLlmCall, runDuplicateDetection, executeMerge, loadAllWikiPages } from "./dedup-runner"
import type { LlmConfig } from "@/stores/wiki-store"

const cfg: LlmConfig = {
  provider: "ollama",
  apiKey: "",
  model: "qwen3:8b",
  ollamaUrl: "http://localhost:11434",
  customEndpoint: "",
  apiMode: "chat_completions",
  maxContextSize: 8192,
}

const FOO_PATH = "/project/wiki/entities/foo.md"
const BAR_PATH = "/project/wiki/entities/bar.md"
const BAZ_PATH = "/project/wiki/entities/baz.md"
const FOO_REL = "wiki/entities/foo.md"
const BAR_REL = "wiki/entities/bar.md"

beforeEach(() => {
  mockCandidatePairs.mockReset()
  mockClusterByPairs.mockReset()
  mockListDirectory.mockReset()
  mockLoadEmbeddingConfig.mockReset()
  mockLoadNotDuplicates.mockReset()
  mockReadFile.mockReset()
  mockStreamChat.mockReset()
})

function setupThreePageProject() {
  mockListDirectory.mockResolvedValue([
    {
      name: "wiki",
      path: "/project/wiki",
      is_dir: true,
      children: [
        {
          name: "entities",
          path: "/project/wiki/entities",
          is_dir: true,
          children: [
            { name: "foo.md", path: FOO_PATH, is_dir: false },
            { name: "bar.md", path: BAR_PATH, is_dir: false },
            { name: "baz.md", path: BAZ_PATH, is_dir: false },
          ],
        },
      ],
    },
  ])
  mockReadFile.mockImplementation(async (path: string) => {
    const slug = path.split("/").pop()?.replace(/\.md$/, "") ?? "unknown"
    return `---\ntype: entity\ntitle: ${slug}\ntags: []\n---\n${slug} body`
  })
}

function setupEmbeddingConfig(enabled = true) {
  mockLoadEmbeddingConfig.mockResolvedValue({
    enabled,
    endpoint: "http://localhost:1234/v1/embeddings",
    apiKey: "",
    model: "mock",
  })
}

function setupLargeProject(count = 251) {
  const children = Array.from({ length: count }, (_, i) => ({
    name: `p${i}.md`,
    path: `/project/wiki/entities/p${i}.md`,
    is_dir: false,
  }))
  mockListDirectory.mockResolvedValue([
    {
      name: "wiki",
      path: "/project/wiki",
      is_dir: true,
      children: [
        { name: "entities", path: "/project/wiki/entities", is_dir: true, children },
      ],
    },
  ])
  mockReadFile.mockImplementation(async (path: string) => {
    const slug = path.split("/").pop()?.replace(/\.md$/, "") ?? "unknown"
    return `---\ntype: entity\ntitle: ${slug}\ntags: []\n---\n${slug} body`
  })
}

function mockDetectorGroup(slugs: string[] = ["foo", "bar"]) {
  mockStreamChat.mockImplementation(async (_c, _m, cb) => {
    cb.onToken(JSON.stringify({
      groups: [{ slugs, reason: "same topic", confidence: "high" }],
    }))
    cb.onDone()
  })
}

describe("buildDedupLlmCall", () => {
  it("disables thinking and caps output so reasoning models answer instead of streaming chain-of-thought to the backstop", async () => {
    mockStreamChat.mockImplementation(async (_c, _m, cb) => {
      cb.onToken('{"groups": []}')
      cb.onDone()
    })

    const call = buildDedupLlmCall(cfg, 8192)
    const out = await call("system prompt", "user message", undefined)
    expect(out).toBe('{"groups": []}')

    const overrides = mockStreamChat.mock.calls[0][4]
    expect(overrides).toMatchObject({
      temperature: 0.1,
      reasoning: { mode: "off" },
      max_tokens: 8192,
    })
  })

  it("forwards the caller's max_tokens budget (detection small, merge generous)", async () => {
    mockStreamChat.mockImplementation(async (_c, _m, cb) => cb.onDone())

    await buildDedupLlmCall(cfg, 32768)("s", "u", undefined)
    expect(mockStreamChat.mock.calls[0][4]).toMatchObject({ max_tokens: 32768 })
  })

  it("forces reasoning off even when the config requests a thinking mode", async () => {
    mockStreamChat.mockImplementation(async (_c, _m, cb) => cb.onDone())

    const reasoningCfg: LlmConfig = { ...cfg, reasoning: { mode: "high" } }
    await buildDedupLlmCall(reasoningCfg, 8192)("s", "u", undefined)

    expect(mockStreamChat.mock.calls[0][4]).toMatchObject({
      reasoning: { mode: "off" },
    })
  })

  it("forwards the abort signal through to streamChat", async () => {
    mockStreamChat.mockImplementation(async (_c, _m, cb) => cb.onDone())
    const controller = new AbortController()

    await buildDedupLlmCall(cfg, 8192)("s", "u", controller.signal)

    expect(mockStreamChat.mock.calls[0][3]).toBe(controller.signal)
  })

  it("rethrows when streamChat reports an error (no silent empty result)", async () => {
    mockStreamChat.mockImplementation(async (_c, _m, cb) => {
      cb.onError(new Error("HTTP 500: model unavailable"))
    })

    await expect(buildDedupLlmCall(cfg, 8192)("s", "u", undefined)).rejects.toThrow(
      /HTTP 500: model unavailable/,
    )
  })
})

describe("runDuplicateDetection embedding prefilter", () => {
  it("sends only embedding candidate summaries to the LLM detector", async () => {
    setupThreePageProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig()
    mockCandidatePairs.mockResolvedValue([[FOO_REL, BAR_REL]])
    mockClusterByPairs.mockReturnValue([[FOO_REL, BAR_REL]])
    mockDetectorGroup()

    const result = await runDuplicateDetection("/project", cfg)

    expect(result).toEqual([
      { slugs: ["foo", "bar"], reason: "same topic", confidence: "high" },
    ])
    expect(mockCandidatePairs).toHaveBeenCalledOnce()
    const detectorUserMessage = mockStreamChat.mock.calls[0][1][1].content
    expect(detectorUserMessage).toContain("slug=foo")
    expect(detectorUserMessage).toContain("slug=bar")
    expect(detectorUserMessage).not.toContain("slug=baz")
  })

  it("falls back to the full LLM scan when the embedding prefilter fails", async () => {
    setupThreePageProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig()
    mockCandidatePairs.mockRejectedValue(new Error("embedding endpoint unavailable"))
    mockDetectorGroup()

    await runDuplicateDetection("/project", cfg)

    const detectorUserMessage = mockStreamChat.mock.calls[0][1][1].content
    expect(detectorUserMessage).toContain("slug=foo")
    expect(detectorUserMessage).toContain("slug=bar")
    expect(detectorUserMessage).toContain("slug=baz")
  })

  it("falls back to the full LLM scan when persisted embedding config is malformed", async () => {
    setupThreePageProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    mockLoadEmbeddingConfig.mockResolvedValue({
      enabled: true,
      apiKey: "",
      model: "mock",
    })
    mockDetectorGroup()

    await runDuplicateDetection("/project", cfg)

    expect(mockCandidatePairs).not.toHaveBeenCalled()
    const detectorUserMessage = mockStreamChat.mock.calls[0][1][1].content
    expect(detectorUserMessage).toContain("slug=baz")
  })

  it("falls back to the full LLM scan for small wikis when the prefilter returns no candidates", async () => {
    setupThreePageProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig()
    mockCandidatePairs.mockResolvedValue([])
    mockDetectorGroup()

    const result = await runDuplicateDetection("/project", cfg)

    expect(result).toEqual([
      { slugs: ["foo", "bar"], reason: "same topic", confidence: "high" },
    ])
    const detectorUserMessage = mockStreamChat.mock.calls[0][1][1].content
    expect(detectorUserMessage).toContain("slug=foo")
    expect(detectorUserMessage).toContain("slug=bar")
    expect(detectorUserMessage).toContain("slug=baz")
    expect(mockClusterByPairs).not.toHaveBeenCalled()
  })

  it("short-circuits large wiki scans when the prefilter returns no candidates", async () => {
    setupLargeProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig()
    mockCandidatePairs.mockResolvedValue([])

    const result = await runDuplicateDetection("/project", cfg)

    expect(result).toEqual([])
    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(mockClusterByPairs).not.toHaveBeenCalled()
  })

  it("does not fall back to the full LLM scan for large wikis when embedding coverage is too low", async () => {
    setupLargeProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig()
    mockCandidatePairs.mockRejectedValue(new Error("Duplicate prefilter embedded only 2/251 pages"))

    await expect(runDuplicateDetection("/project", cfg)).rejects.toThrow(/embedded only/)
    expect(mockStreamChat).not.toHaveBeenCalled()
  })

  it("bounds every LLM request when a large wiki has no embedding prefilter", async () => {
    setupLargeProject(170)
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig(false)
    mockStreamChat.mockImplementation(async (_c, _m, cb) => {
      cb.onToken('{"groups": []}')
      cb.onDone()
    })

    await runDuplicateDetection("/project", cfg)

    expect(mockStreamChat.mock.calls.length).toBeGreaterThan(1)
    for (const call of mockStreamChat.mock.calls) {
      const prompt = call[1][1].content as string
      const count = Number(prompt.match(/Wiki pages to scan \((\d+) entries\)/)?.[1])
      expect(count).toBeGreaterThanOrEqual(2)
      expect(count).toBeLessThanOrEqual(80)
    }
  })

  it("keeps the not-duplicates whitelist active on the prefiltered path", async () => {
    setupThreePageProject()
    mockLoadNotDuplicates.mockResolvedValue([["foo", "bar"]])
    setupEmbeddingConfig()
    mockCandidatePairs.mockResolvedValue([[FOO_REL, BAR_REL]])
    mockClusterByPairs.mockReturnValue([[FOO_REL, BAR_REL]])

    const result = await runDuplicateDetection("/project", cfg)

    expect(result).toEqual([])
    expect(mockStreamChat).not.toHaveBeenCalled()
  })

  it("propagates cancellation instead of falling back to a full scan", async () => {
    setupThreePageProject()
    mockLoadNotDuplicates.mockResolvedValue([])
    setupEmbeddingConfig()
    const controller = new AbortController()
    controller.abort()
    mockCandidatePairs.mockRejectedValue(new Error("Duplicate scan cancelled"))

    await expect(runDuplicateDetection("/project", cfg, { signal: controller.signal }))
      .rejects.toThrow(/cancelled/i)
    expect(mockStreamChat).not.toHaveBeenCalled()
  })
})

describe("large and failed scans", () => {
  it("respects small context budgets even for long titles and tags", async () => {
    setupLargeProject(81)
    setupEmbeddingConfig(false)
    mockLoadNotDuplicates.mockResolvedValue([])
    mockReadFile.mockResolvedValue("---\ntype: entity\ntitle: " + "a".repeat(1500) + "\ntags: [" + "b".repeat(900) + "]\n---\nbody")
    mockDetectorGroup()
    await runDuplicateDetection("/project", cfg)
    for (const [, messages] of mockStreamChat.mock.calls) {
      expect(messages[0].content.length + messages[1].content.length).toBeLessThan(cfg.maxContextSize)
    }
  })

  it("bounds dense clusters without splitting candidate pairs", async () => {
    setupLargeProject(163)
    setupEmbeddingConfig()
    mockLoadNotDuplicates.mockResolvedValue([])
    const paths = Array.from({ length: 163 }, (_, i) => "wiki/entities/p" + i + ".md")
    mockCandidatePairs.mockResolvedValue(paths.slice(1).map(path => [paths[0], path]))
    mockClusterByPairs.mockReturnValue([paths])
    mockDetectorGroup()
    await runDuplicateDetection("/project", cfg)
    const covered = new Set()
    for (const call of mockStreamChat.mock.calls) {
      const slugs = Array.from((call[1][1].content as string).matchAll(/slug=(p\d+),/g), match => match[1])
      expect(slugs.length).toBeLessThanOrEqual(80)
      expect(slugs).toContain("p0")
      slugs.forEach(slug => covered.add(slug))
    }
    expect(covered.size).toBe(163)
  })

  it("includes the tail beyond 5000 in overlapping embedding windows", async () => {
    setupLargeProject(5001)
    setupEmbeddingConfig()
    mockLoadNotDuplicates.mockResolvedValue([])
    mockCandidatePairs.mockResolvedValue([])
    await runDuplicateDetection("/project", cfg)
    const windows = mockCandidatePairs.mock.calls.map(([pages]) => pages.map((p: { id: string }) => p.id))
    expect(windows.every(ids => ids.length <= 5000)).toBe(true)
    expect(new Set(windows.flat()).size).toBe(5001)
    expect(windows.flat().length).toBeGreaterThan(5001)
  })

  it("does not repeat paid detector calls as a full scan on model errors", async () => {
    setupThreePageProject()
    setupEmbeddingConfig()
    mockLoadNotDuplicates.mockResolvedValue([])
    mockCandidatePairs.mockResolvedValue([[FOO_REL, BAR_REL]])
    mockClusterByPairs.mockReturnValue([[FOO_REL, BAR_REL]])
    mockStreamChat.mockImplementation(async (_c, _m, cb) => cb.onError(new Error("rate limit")))
    await expect(runDuplicateDetection("/project", cfg)).rejects.toThrow("rate limit")
    expect(mockStreamChat).toHaveBeenCalledTimes(1)
  })
})

describe("safe duplicate merges", () => {
  const group = { slugs: ["foo", "bar"], confidence: "high" as const, reason: "" }
  beforeEach(() => {
    vi.mocked(writeFile).mockReset()
    vi.mocked(writeFileAtomic).mockReset()
    vi.mocked(deleteFile).mockReset()
    setupThreePageProject()
  })

  it("stops if a page changes during generation", async () => {
    mockStreamChat.mockImplementation(async (_c, _m, cb) => {
      mockReadFile.mockResolvedValue("manual edit")
      cb.onToken("---\ntype: entity\n---\nmerged")
      cb.onDone()
    })
    await expect(executeMerge("/project", group, "foo", cfg)).rejects.toThrow(/changed/)
    expect(writeFileAtomic).not.toHaveBeenCalled()
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it("backs up the index once and keeps originals when rewriting it fails", async () => {
    mockListDirectory.mockResolvedValue([FOO_REL, BAR_REL, "wiki/index.md"].map(path =>
      ({ name: path.split("/").pop(), path: "/project/" + path, is_dir: false })))
    mockReadFile.mockImplementation(async path => path.endsWith("index.md") ? "- [[entities/bar]]\n- [[foo]]" : "original")
    mockStreamChat.mockImplementation(async (_c, _m, cb) => {
      cb.onToken("---\ntype: entity\n---\nmerged")
      cb.onDone()
    })
    vi.mocked(writeFileAtomic).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("disk full"))
    await expect(executeMerge("/project", group, "foo", cfg)).rejects.toThrow(/disk full/)
    expect(writeFile).toHaveBeenCalledWith(expect.stringContaining("/wiki/index.md"), "- [[entities/bar]]\n- [[foo]]")
    expect(writeFileAtomic).toHaveBeenCalledWith("/project/wiki/index.md", "- [[foo]]")
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it.each(["truncated", "empty", "invalid", "cancelled"])("rejects %s output before writing", async mode => {
    const controller = new AbortController()
    mockStreamChat.mockImplementation(async (_c, _m, cb) => {
      if (mode === "cancelled") controller.abort()
      cb.onToken(mode === "empty" ? "" : mode === "invalid" ? "error" : "---\ntype: entity\n---\npartial")
      cb.onDone({ truncated: mode === "truncated" })
    })
    await expect(executeMerge("/project", group, "foo", cfg, { signal: controller.signal })).rejects.toThrow()
    expect(writeFile).not.toHaveBeenCalled()
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it("excludes raw wiki folders even in a project named wiki", async () => {
    mockListDirectory.mockResolvedValue(["raw/sources/wiki/entities/foo.md", "wiki/entities/foo.md"].map(path =>
      ({ name: "foo.md", path: "/wiki/" + path, is_dir: false })))
    expect((await loadAllWikiPages("/wiki")).map(page => page.path)).toEqual([FOO_REL])
  })

  it("rejects ambiguous page names before invoking the model", async () => {
    mockListDirectory.mockResolvedValue([FOO_REL, BAR_REL, "wiki/concepts/foo.md"].map(path =>
      ({ name: path.split("/").pop(), path: "/project/" + path, is_dir: false })))
    mockDetectorGroup()
    await expect(executeMerge("/project", group, "foo", cfg)).rejects.toThrow(/ambiguous/i)
    expect(mockStreamChat).not.toHaveBeenCalled()
    expect(deleteFile).not.toHaveBeenCalled()
  })
})
