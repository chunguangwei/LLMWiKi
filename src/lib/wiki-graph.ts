import { buildRetrievalGraph, calculateRelevance, type RetrievalGraph } from "./graph-relevance"
import { detectCommunities } from "./wiki-graph-analysis"

export interface GraphNode {
  id: string
  label: string
  type: string
  path: string
  linkCount: number // inbound + outbound
  community: number // community id from Louvain detection
}

export interface GraphEdge {
  source: string
  target: string
  weight: number // relevance score between source and target
}

export interface CommunityInfo {
  id: number
  nodeCount: number
  cohesion: number // intra-community edge density
  meanIntraDegree: number // average internal links per page; scale-independent
  topNodes: string[] // top nodes by linkCount (labels)
}

export interface WikiGraphResult {
  nodes: GraphNode[]
  edges: GraphEdge[]
  communities: CommunityInfo[]
}

const COMMUNITY_WORKER_THRESHOLD = 500
// Layout and relevance share a single snapshot. Dropping the retrieval cache
// also releases its layout, including when a project is closed and reopened.
const layouts = new WeakMap<RetrievalGraph, Promise<WikiGraphResult>>()

async function analyzeCommunities(
  nodes: { id: string; label: string; linkCount: number }[],
  edges: GraphEdge[],
): Promise<{ assignments: Map<string, number>; communities: CommunityInfo[] }> {
  if (nodes.length < COMMUNITY_WORKER_THRESHOLD || typeof Worker === "undefined") {
    return detectCommunities(nodes, edges)
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./wiki-graph-analysis.worker.ts", import.meta.url),
      { type: "module" },
    )
    worker.onmessage = (event: MessageEvent<{
      assignments: [string, number][]
      communities: CommunityInfo[]
    }>) => {
      worker.terminate()
      resolve({
        assignments: new Map(event.data.assignments),
        communities: event.data.communities,
      })
    }
    worker.onerror = (event) => {
      worker.terminate()
      reject(new Error(event.message || "Knowledge graph analysis worker failed"))
    }
    worker.postMessage({ nodes, edges })
  })
}

export async function buildWikiGraph(
  projectPath: string,
  dataVersion?: number,
  refresh = false,
): Promise<WikiGraphResult> {
  const graph = await buildRetrievalGraph(projectPath, dataVersion,
    dataVersion === undefined ? "uncached" : refresh ? "refresh" : "cached")
  const cached = layouts.get(graph)
  if (cached) return cached
  const layout = buildLayout(graph)
  layouts.set(graph, layout)
  try {
    return await layout
  } catch (error) {
    layouts.delete(graph)
    throw error
  }
}

async function buildLayout(graph: RetrievalGraph): Promise<WikiGraphResult> {
  const visible = [...graph.nodes.values()].filter(node => node.type !== "query")
  const linkCounts = new Map(visible.map(node => [node.id, 0]))
  const edges: GraphEdge[] = []
  for (const source of visible) {
    for (const id of source.outLinks) {
      const target = graph.nodes.get(id)
      if (!target || target.type === "query") continue
      // Outgoing links are sets. Emit reciprocal links just once.
      if (target.outLinks.has(source.id) && source.id > id) continue
      edges.push({ source: source.id, target: id, weight: calculateRelevance(source, target, graph) })
      linkCounts.set(source.id, linkCounts.get(source.id)! + 1)
      linkCounts.set(id, linkCounts.get(id)! + 1)
    }
  }

  const prelimNodes = visible.map(node => ({
    id: node.id, label: node.title, linkCount: linkCounts.get(node.id)!,
  }))
  const { assignments, communities } = await analyzeCommunities(prelimNodes, edges).catch(
    () => detectCommunities(prelimNodes, edges),
  )
  const nodes = visible.map((node, index) => ({
    ...prelimNodes[index],
    type: node.type,
    path: node.path,
    community: assignments.get(node.id) ?? 0,
  }))
  return { nodes, edges, communities }
}
