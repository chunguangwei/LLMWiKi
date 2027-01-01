import { readFile, listDirectory } from "@/commands/fs"
import type { FileNode } from "@/types/wiki"
import { mapMarkdownProse } from "./markdown-prose"
import { getRelativePath, normalizePath } from "@/lib/path-utils"
import { parseFrontmatter } from "@/lib/frontmatter"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RetrievalNode {
  readonly id: string
  readonly title: string
  readonly type: string
  readonly path: string
  readonly sources: readonly string[]
  readonly outLinks: ReadonlySet<string>
  readonly inLinks: ReadonlySet<string>
}

export interface RetrievalGraph {
  readonly nodes: ReadonlyMap<string, RetrievalNode>
  readonly dataVersion: number
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WIKILINK_REGEX = /\[\[([^\]|]+?)(?:\|[^\]]+?)?\]\]/g
const GRAPH_FILE_READ_CONCURRENCY = 16
const MAX_CACHED_RETRIEVAL_GRAPHS = 2

const WEIGHTS = {
  directLink: 3.0,
  sourceOverlap: 4.0,
  commonNeighbor: 1.5,
  typeAffinity: 1.0,
} as const

const TYPE_AFFINITY: Record<string, Record<string, number>> = {
  entity: { concept: 1.2, entity: 0.8, source: 1.0, synthesis: 1.0, query: 0.8 },
  concept: { entity: 1.2, concept: 0.8, source: 1.0, synthesis: 1.2, query: 1.0 },
  source: { entity: 1.0, concept: 1.0, source: 0.5, query: 0.8, synthesis: 1.0 },
  query: { concept: 1.0, entity: 0.8, synthesis: 1.0, source: 0.8, query: 0.5 },
  synthesis: { concept: 1.2, entity: 1.0, source: 1.0, query: 1.0, synthesis: 0.8 },
}

// ---------------------------------------------------------------------------
// Module-level cache
// ---------------------------------------------------------------------------

const cachedGraphs = new Map<string, RetrievalGraph>()

// ---------------------------------------------------------------------------
// Helpers (pure)
// ---------------------------------------------------------------------------

function flattenMdFiles(nodes: readonly FileNode[]): FileNode[] {
  const files: FileNode[] = []
  for (const node of nodes) {
    if (node.is_dir && node.children) {
      files.push(...flattenMdFiles(node.children))
    } else if (!node.is_dir && /\.md$/i.test(node.name)) {
      files.push(node)
    }
  }
  return files
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  limit: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++
      results[index] = await mapper(values[index])
    }
  })
  await Promise.all(workers)
  return results
}

function extractWikilinks(body: string): string[] {
  const links: string[] = []
  mapMarkdownProse(body, text => {
    for (const match of text.matchAll(WIKILINK_REGEX)) links.push(match[1].trim())
    return text
  })
  return links
}

function normalizeLinkKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "-")
}

// Only collisions need a path-based ID. Keep paths as lookup keys even when
// the public node ID is a short stem, so explicit links never lose context.
function indexTargets(pages: { id: string; path: string; type: string }[], root: string) {
  const counts = new Map<string, number>()
  for (const page of pages) counts.set(page.id, (counts.get(page.id) ?? 0) + 1)
  const exact = new Map<string, string>()
  const aliases = new Map<string, string | null>()
  const visible = new Map<string, string | null>()
  for (const page of pages) {
    const stem = page.id
    const path = getRelativePath(page.path, root).replace(/\.md$/i, "")
    if (counts.get(stem)! > 1) page.id = path
    for (const key of [page.id, path]) {
      exact.set(key, page.id)
      const alias = normalizeLinkKey(key)
      const existing = aliases.get(alias)
      if (existing === undefined) aliases.set(alias, page.id)
      else if (existing && existing !== page.id && existing.toLowerCase() === page.id.toLowerCase()) {
        // Exact spelling still wins, but a folded lookup must not depend on scan order.
        aliases.set(alias, null)
      }
    }
    if (page.type !== "query") {
      const key = normalizeLinkKey(stem)
      visible.set(key, visible.has(key) ? null : page.id)
    }
  }
  return (raw: string) => {
    const key = normalizePath(raw.trim().replace(/^\[\[|\]\]$/g, "").split(/[|#]/, 1)[0].trim())
      .replace(/^\.\//, "").replace(/^wiki\//i, "").replace(/\.md$/i, "")
    if (!key) return null
    return exact.get(key) ?? aliases.get(normalizeLinkKey(key)) ??
      (key.includes("/") ? null : visible.get(normalizeLinkKey(key)) ?? null)
  }
}

// Reuse the same neighbor set for every edge incident to a hub.
const neighborCache = new WeakMap<RetrievalNode, ReadonlySet<string>>()

function getNeighbors(node: RetrievalNode): ReadonlySet<string> {
  const cached = neighborCache.get(node)
  if (cached) return cached
  const neighbors = new Set<string>()
  for (const id of node.outLinks) neighbors.add(id)
  for (const id of node.inLinks) neighbors.add(id)
  neighborCache.set(node, neighbors)
  return neighbors
}

function getNodeDegree(node: RetrievalNode): number {
  return node.outLinks.size + node.inLinks.size
}

// ---------------------------------------------------------------------------
// Core API
// ---------------------------------------------------------------------------

const pendingGraphs = new Map<string, Promise<RetrievalGraph>>()

export async function buildRetrievalGraph(
  projectPath: string,
  dataVersion = 0,
  mode: "cached" | "refresh" | "uncached" = "cached",
): Promise<RetrievalGraph> {
  const root = normalizePath(projectPath)
  const cache = mode !== "uncached"
  if (mode === "refresh") {
    cachedGraphs.delete(root)
    pendingGraphs.delete(JSON.stringify([root, dataVersion]))
  }
  const cached = cachedGraphs.get(root)
  if (cache && cached?.dataVersion === dataVersion) return cached
  const key = JSON.stringify([root, cache ? dataVersion : null])
  const pending = pendingGraphs.get(key)
  if (pending) return pending
  const build = readGraph(root, dataVersion)
  pendingGraphs.set(key, build)
  try {
    const graph = await build
    if (cache && pendingGraphs.get(key) === build && !graph.incomplete &&
        (cachedGraphs.get(root)?.dataVersion ?? -Infinity) <= dataVersion) {
      cacheRetrievalGraph(root, graph)
    }
    return graph
  } finally {
    if (pendingGraphs.get(key) === build) pendingGraphs.delete(key)
  }
}

async function readGraph(normalizedProjectPath: string, dataVersion: number) {
  const wikiRoot = `${normalizedProjectPath}/wiki`
  const tree = await listDirectory(wikiRoot)
  const mdFiles = flattenMdFiles(tree)

  // First pass: read all files and build raw node data
  type RawNode = {
    id: string
    title: string
    type: string
    path: string
    sources: string[]
    rawLinks: string[]
  }

  const parsedFiles = await mapWithConcurrency<FileNode, RawNode | null>(
    mdFiles,
    GRAPH_FILE_READ_CONCURRENCY,
    async (file) => {
      try {
        const content = await readFile(file.path)
        const { frontmatter: fm, body } = parseFrontmatter(content)
        const title = typeof fm?.title === "string" ? fm.title.trim() : ""
        const type = typeof fm?.type === "string" ? fm.type.trim().toLowerCase() : ""
        const id = file.name.replace(/\.md$/i, "")
        const related = Array.isArray(fm?.related) ? fm.related : fm?.related ? [fm.related] : []
        return {
          id,
          title: title || body.match(/^#\s+(.+)$/m)?.[1].trim() || id.replace(/-/g, " "),
          type: type || "other",
          path: file.path,
          sources: Array.isArray(fm?.sources) ? fm.sources : fm?.sources ? [fm.sources] : [],
          rawLinks: [...extractWikilinks(body), ...related],
        }
      } catch {
        return null
      }
    },
  )
  const rawNodes = parsedFiles.filter((node): node is RawNode => node !== null)

  const resolveTarget = indexTargets(rawNodes, wikiRoot)
  const nodeIds = new Set(rawNodes.map((n) => n.id))

  // Second pass: resolve links and build graph nodes
  const outLinksMap = new Map<string, Set<string>>()
  const inLinksMap = new Map<string, Set<string>>()

  for (const id of nodeIds) {
    outLinksMap.set(id, new Set())
    inLinksMap.set(id, new Set())
  }

  for (const raw of rawNodes) {
    for (const linkTarget of raw.rawLinks) {
      const resolvedId = resolveTarget(linkTarget)
      if (resolvedId === null || resolvedId === raw.id) continue
      outLinksMap.get(raw.id)!.add(resolvedId)
      inLinksMap.get(resolvedId)!.add(raw.id)
    }
  }

  // Build immutable nodes map
  const nodes = new Map<string, RetrievalNode>()
  for (const raw of rawNodes) {
    nodes.set(raw.id, {
      id: raw.id,
      title: raw.title,
      type: raw.type,
      path: raw.path,
      sources: Object.freeze([...raw.sources]),
      outLinks: Object.freeze(outLinksMap.get(raw.id) ?? new Set<string>()),
      inLinks: Object.freeze(inLinksMap.get(raw.id) ?? new Set<string>()),
    })
  }

  return { nodes, dataVersion, incomplete: rawNodes.length !== mdFiles.length }
}

function cacheRetrievalGraph(projectPath: string, graph: RetrievalGraph): void {
  cachedGraphs.delete(projectPath)
  if (cachedGraphs.size >= MAX_CACHED_RETRIEVAL_GRAPHS) {
    const oldest = cachedGraphs.keys().next().value
    if (oldest) cachedGraphs.delete(oldest)
  }
  cachedGraphs.set(projectPath, graph)
}

export function calculateRelevance(
  nodeA: RetrievalNode,
  nodeB: RetrievalNode,
  graph: RetrievalGraph,
): number {
  if (nodeA.id === nodeB.id) return 0

  // Signal 1: Direct links (weight 3.0)
  const forwardLinks = nodeA.outLinks.has(nodeB.id) ? 1 : 0
  const backwardLinks = nodeB.outLinks.has(nodeA.id) ? 1 : 0
  const directLinkScore = (forwardLinks + backwardLinks) * WEIGHTS.directLink

  // Signal 2: Source overlap (weight 4.0)
  const sourcesA = new Set(nodeA.sources)
  let sharedSourceCount = 0
  for (const src of nodeB.sources) {
    if (sourcesA.has(src)) sharedSourceCount += 1
  }
  const sourceOverlapScore = sharedSourceCount * WEIGHTS.sourceOverlap

  // Signal 3: Common neighbors - Adamic-Adar (weight 1.5)
  const neighborsA = getNeighbors(nodeA)
  const neighborsB = getNeighbors(nodeB)
  const [small, large] = neighborsA.size <= neighborsB.size ? [neighborsA, neighborsB] : [neighborsB, neighborsA]
  let adamicAdar = 0
  for (const neighborId of small) {
    if (large.has(neighborId)) {
      const neighbor = graph.nodes.get(neighborId)
      if (neighbor) {
        const degree = getNodeDegree(neighbor)
        adamicAdar += 1 / Math.log(Math.max(degree, 2))
      }
    }
  }
  const commonNeighborScore = adamicAdar * WEIGHTS.commonNeighbor

  // Signal 4: Type affinity (weight 1.0)
  const affinityMap = TYPE_AFFINITY[nodeA.type]
  const typeAffinityScore = (affinityMap?.[nodeB.type] ?? 0.5) * WEIGHTS.typeAffinity

  return directLinkScore + sourceOverlapScore + commonNeighborScore + typeAffinityScore
}

export function getRelatedNodes(
  nodeId: string,
  graph: RetrievalGraph,
  limit: number = 5,
): ReadonlyArray<{ node: RetrievalNode; relevance: number }> {
  const sourceNode = graph.nodes.get(nodeId)
  if (!sourceNode) return []

  const scored: Array<{ node: RetrievalNode; relevance: number }> = []
  for (const [id, node] of graph.nodes) {
    if (id === nodeId) continue
    const relevance = calculateRelevance(sourceNode, node, graph)
    if (relevance > 0) {
      scored.push({ node, relevance })
    }
  }

  scored.sort((a, b) => b.relevance - a.relevance)
  return scored.slice(0, limit)
}

export function clearGraphCache(): void {
  pendingGraphs.clear()
  cachedGraphs.clear()
}
