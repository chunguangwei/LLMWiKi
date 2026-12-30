/**
 * dedup_embedding.ts
 *
 * Vector-embedding candidate generation for duplicate-page scan.
 * Pre-filters pages by cosine similarity so the downstream LLM detector
 * only sees a small candidate set (issue #359).
 *
 * Uses real fetchEmbedding() from ./embedding (raw text → vector API).
 */
import { fetchEmbedding } from "./embedding"
import type { EmbeddingConfig } from "@/stores/wiki-store"

export interface Page {
  id: string
  title: string
  body?: string
  tags?: string[]
}

export interface CandidateOptions {
  topK?: number
  threshold?: number
  maxPages?: number
  signal?: AbortSignal
  /**
   * If too many embeddings fail, callers should fall back to the old full scan
   * instead of silently missing most pages. Default: 0.8.
   */
  minSuccessRatio?: number
  /**
   * Per-page character budget for the embedding input text.
   * Real pages can be megabytes; we cap to stay within embedding context windows.
   * Default 1500 chars (matches chunker default).
   */
  textBudgetChars?: number
}

export type CandidatePair = readonly [string, string]

export class DuplicatePrefilterCancelledError extends Error {
  name = "AbortError"
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DuplicatePrefilterCancelledError("Duplicate scan cancelled")
}

/**
 * Cosine similarity between two equal-length vectors. Returns 0 if either is
 * zero, vectors differ in length, or either is null/undefined (embedding failed).
 */
export function cosineSimilarity(a: number[] | null | undefined, b: number[] | null | undefined): number {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom === 0 ? 0 : dot / denom
}

/**
 * Build the embedding input text from a page.
 * Mirrors embedPage's chunker input but keeps it short for similarity comparison.
 */
export function pageToEmbeddingText(page: Page, budget = 1500): string {
  const tagPart = (page.tags ?? []).join(" ")
  const idPart = page.id.split("/").pop()?.replace(/\.md$/i, "") ?? page.id
  const parts = [
    idPart,
    page.title,
    tagPart,
    (page.body ?? "").slice(0, budget),
  ]
  return parts.filter(Boolean).join("\n")
}

/**
 * Embed pages sequentially via fetchEmbedding.
 * Returns pageId → vector (or null if embedding failed for that page).
 */
export async function embedPages(
  pages: Page[],
  cfg: EmbeddingConfig,
  opts: { signal?: AbortSignal; textBudgetChars?: number } = {},
): Promise<Map<string, number[] | null>> {
  const out = new Map<string, number[] | null>()
  const budget = opts.textBudgetChars ?? 1500
  for (const p of pages) {
    throwIfAborted(opts.signal)
    const text = pageToEmbeddingText(p, budget)
    const vec = await fetchEmbedding(text, cfg)
    throwIfAborted(opts.signal)
    out.set(p.id, vec)
  }
  return out
}

/**
 * Generate candidate duplicate pairs: each page's top-K nearest neighbors
 * above threshold, self-excluded, symmetric deduplicated.
 *
 * Pages whose embedding failed (null) are silently skipped on the source
 * side; they may still appear as the TARGET of a pair from another page.
 */
export async function candidatePairs(
  pages: Page[],
  cfg: EmbeddingConfig,
  opts: CandidateOptions = {},
): Promise<CandidatePair[]> {
  const topK = opts.topK ?? 8
  const threshold = opts.threshold ?? 0.82
  const maxPages = opts.maxPages ?? 5000
  const minSuccessRatio = opts.minSuccessRatio ?? 0.8

  if (pages.length === 0) return []
  const subset = pages.slice(0, maxPages)
  if (pages.length > subset.length) {
    console.warn(
      `[dedup] embedding prefilter limited scan to ${subset.length}/${pages.length} pages`,
    )
  }

  const embeddings = await embedPages(subset, cfg, {
    signal: opts.signal,
    textBudgetChars: opts.textBudgetChars,
  })

  const embeddedCount = [...embeddings.values()].filter((v) => v && v.length > 0).length
  if (subset.length >= 2 && embeddedCount < 2) {
    throw new Error("Duplicate prefilter could not embed enough pages")
  }
  if (subset.length > 0 && embeddedCount / subset.length < minSuccessRatio) {
    throw new Error(
      `Duplicate prefilter embedded only ${embeddedCount}/${subset.length} pages`,
    )
  }

  const pairSet = new Set<string>()
  const pairs: CandidatePair[] = []

  // A pair has the same cosine in both directions. Keep only the best K
  // neighbours per page instead of sorting every full row of the matrix.
  const vectors = subset.map(page => embeddings.get(page.id))
  const best = subset.map(() => [] as { j: number; sim: number }[])
  function offer(i: number, j: number, sim: number) {
    const row = best[i]
    if (topK <= 0 || (row.length >= topK && sim <= row[row.length - 1].sim)) return
    let at = row.length
    while (at && row[at - 1].sim < sim) at--
    row.splice(at, 0, { j, sim })
    if (row.length > topK) row.pop()
  }
  let lastYield = Date.now()
  for (let i = 0; i < subset.length; i++) {
    if (Date.now() - lastYield >= 32) {
      await new Promise(resolve => setTimeout(resolve, 0))
      lastYield = Date.now()
    }
    throwIfAborted(opts.signal)
    const vi = vectors[i]
    if (!vi) continue
    for (let j = i + 1; j < subset.length; j++) {
      if (!vectors[j]) continue
      const sim = cosineSimilarity(vi, vectors[j])
      if (sim >= threshold) {
        offer(i, j, sim)
        offer(j, i, sim)
      }
    }
    for (const { j } of best[i]) {
      const a = subset[i].id
      const b = subset[j].id
      const key = a < b ? `${a}\t${b}` : `${b}\t${a}`
      if (!pairSet.has(key)) {
        pairSet.add(key)
        pairs.push([a, b] as const)
      }
    }
  }

  return pairs
}

/**
 * Union-find clustering of candidate pairs into groups.
 * ITERATIVE find() with path compression to avoid stack overflow on large inputs.
 */
export function clusterByPairs(
  pageIds: string[],
  pairs: CandidatePair[],
): string[][] {
  const parent = new Map<string, string>()
  for (const id of pageIds) parent.set(id, id)

  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    // path compression
    let cur = x
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!
      parent.set(cur, root)
      cur = next
    }
    return root
  }

  for (const [a, b] of pairs) {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(ra, rb)
  }

  const groups = new Map<string, string[]>()
  for (const id of pageIds) {
    const root = find(id)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root)!.push(id)
  }

  return [...groups.values()].filter((g) => g.length > 1)
}
