import assert from "node:assert/strict"
import { test } from "node:test"
import { formatGraph } from "../src/graph-output.js"

test("graph pages expose every node and cross-page edges with resumable offsets", () => {
  const graph = {
    nodes: Array.from({ length: 40 }, (_, i) => ({ id: "n" + i, label: "Same", type: "concept" })),
    edges: Array.from({ length: 501 }, (_, i) => ({ source: "n39", target: "other-" + i, weight: 1 })),
    offset: 40, limit: 40, totalCount: 1000, hasMore: true,
  }
  const first = formatGraph(graph)
  assert.equal(first.match(/"id":/g)?.length, 40)
  assert.match(first, /"id":"n39"/)
  assert.match(first, /edge_offset=500/)
  assert.doesNotMatch(first, /other-500/)
  const last = formatGraph(graph, 500)
  assert.match(last, /"target":"other-500"/)
  assert.match(last, /Next page: offset=80, edge_offset=0/)
})

test("rejects invalid edge offsets rather than skipping edges or repeating a page", () => {
  const graph = { nodes: [], edges: [], offset: 0, limit: 40, totalCount: 0, hasMore: false }
  for (const offset of [-1, 0.5, 1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => formatGraph(graph, offset), /edge_offset/)
  }
})
