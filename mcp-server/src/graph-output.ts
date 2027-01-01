import type { ApiGraphResponse } from "./api-client.js"

// Keep the API's stable order and identifiers. Ranking just the top nodes here
// would silently skip the rest of every page when advancing the offset.
export function formatGraph(graph: ApiGraphResponse, edgeOffset = 0): string {
  const { nodes, edges, offset, totalCount, hasMore } = graph
  if (!Number.isSafeInteger(edgeOffset) || edgeOffset < 0 || (edgeOffset > 0 && edgeOffset >= edges.length)) {
    throw new RangeError("Invalid edge_offset for this page. Restart at edge_offset=0.")
  }
  const pageEdges = edges.slice(edgeOffset, edgeOffset + 500)
  const nextEdge = edgeOffset + pageEdges.length
  return [
    "# Knowledge graph",
    `Nodes: ${nodes.length}`,
    `Edges: ${edges.length}`,
    `Page: offset ${offset}, ${nodes.length} of ${totalCount}`,
    ...(nextEdge < edges.length
      ? [`More edges for this page: repeat the same request with edge_offset=${nextEdge}.`]
      : hasMore && nodes.length ? [`Next page: offset=${offset + nodes.length}, edge_offset=0.`] : []),
    "## Nodes",
    ...nodes.map(node => JSON.stringify(node)),
    `## Edges (offset ${edgeOffset}, showing ${pageEdges.length})`,
    ...pageEdges.map(edge => JSON.stringify(edge)),
  ].join("\n")
}
