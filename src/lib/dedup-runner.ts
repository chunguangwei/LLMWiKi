/**
 * I/O wrapper that connects the pure dedup algorithm in dedup.ts
 * to the project's filesystem + LLM. The UI layer calls these
 * functions; everything below is about read/write/spawn-llm so
 * the algorithm core stays testable without mocks of all that.
 */
import { listDirectory, readFile, writeFile, writeFileAtomic, deleteFile } from "@/commands/fs"
import { streamChat } from "@/lib/llm-client"
import {
  candidatePairs,
  clusterByPairs,
  DuplicatePrefilterCancelledError,
  type CandidatePair,
  type Page as DedupEmbeddingPage,
} from "@/lib/dedup_embedding"
import { loadEmbeddingConfig } from "@/lib/project-store"
import { getRelativePath, normalizePath } from "@/lib/path-utils"
import type { EmbeddingConfig, LlmConfig } from "@/stores/wiki-store"
import type { FileNode } from "@/types/wiki"

/**
 * Detection emits a bounded JSON list of duplicate groups — a few tens
 * of tokens per group — so a modest cap covers even a very duplicate-
 * heavy wiki. The cap's real job is a safety net: without it, a model
 * that ignores the reasoning-off lever (an unrecognized reasoning model
 * behind a custom endpoint, e.g. a vLLM Nemotron build) could stream
 * chain-of-thought unbounded until the 30-min backstop fires — which
 * surfaces to the user as a bare "request cancelled". Capping turns a
 * 30-min hang into a fast (truncated) response instead.
 */
const DEDUP_DETECTION_MAX_TOKENS = 8_192
// Conservative defaults: keep enough neighbors for recall while cutting the
// LLM detector prompt into small candidate batches. The threshold is deliberately
// below "near duplicate" territory because this tool must catch cross-language
// aliases, where cosine scores can be weaker on non-multilingual embedders.
const DEDUP_PREFILTER_TOP_K = 8
const DEDUP_PREFILTER_THRESHOLD = 0.68
const DEDUP_PREFILTER_MAX_PAGES = 5_000
const DEDUP_DETECTOR_BATCH_SUMMARIES = 80
const DEDUP_FALLBACK_BATCH_OVERLAP = 8
const DEDUP_EMPTY_PREFILTER_FULL_SCAN_LIMIT = 250

/**
 * Merge rewrites a COMPLETE page that gets written to disk, so it needs
 * a generous cap that won't truncate the canonical content. 16K tokens
 * is ~64KB of text — far beyond any realistic merged entity/concept
 * page — while still bounding a runaway short of the 30-min backstop.
 * Kept local (not the ingest generation ladder) so this module doesn't
 * drag in the heavy ingest dependency graph.
 */
const DEDUP_MERGE_MAX_TOKENS = 16_384
import {
  MergeConflictError,
  detectDuplicateGroups,
  extractEntitySummary,
  mergeDuplicateGroup,
  type DedupLlmCall,
  type DuplicateGroup,
  type EntitySummary,
  type MergeResult,
} from "./dedup"
import { loadNotDuplicates } from "./dedup-storage"
import { resolveIngestReasoning } from "@/lib/reasoning-capabilities"

/**
 * Wrap streamChat into the (system, user, signal) → string shape
 * the dedup module expects. Same pattern page-merge uses — keeps
 * the algorithm modules free of any LlmConfig knowledge.
 *
 * `maxTokens` is required, not defaulted: detection and merge have
 * very different output-size needs (a tiny JSON list vs. a complete
 * rewritten page), and silently sharing one cap risks truncating a
 * merged page on disk. Forcing each caller to state its budget makes
 * that choice explicit.
 */
export function buildDedupLlmCall(
  llmConfig: LlmConfig,
  maxTokens: number,
): DedupLlmCall {
  return async (systemPrompt, userMessage, signal) => {
    let result = ""
    let streamError: Error | null = null
    await new Promise<void>((resolve) => {
      streamChat(
        llmConfig,
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: userMessage },
        ],
        {
          onToken: (t) => {
            result += t
          },
          onDone: completion => {
            if (completion?.truncated) streamError = new MergeConflictError("Duplicate processing stopped: model output truncated")
            resolve()
          },
          onError: (err) => {
            streamError = err
            resolve()
          },
        },
        signal,
        // Dedup detection + merge want compact JSON. Keep the output capped;
        // reasoning defaults off but remains configurable for models that
        // require it.
        { temperature: 0.1, reasoning: resolveIngestReasoning(llmConfig), max_tokens: maxTokens },
      ).catch((err) => {
        streamError = err instanceof Error ? err : new Error(String(err))
        resolve()
      })
    })
    if (signal?.aborted) throw new Error("Duplicate processing cancelled")
    if (streamError) throw streamError
    return result
  }
}

/** Walk a FileNode tree, yielding every .md file under a given prefix. */
function* walkMd(nodes: FileNode[], root: string, prefix: string): Generator<FileNode> {
  for (const node of nodes) {
    if (node.is_dir) {
      if (node.children) yield* walkMd(node.children, root, prefix)
      continue
    }
    if (node.name.endsWith(".md") && getRelativePath(node.path, root).startsWith(`${prefix}/`)) {
      yield node
    }
  }
}

/**
 * Walk wiki/entities/ and wiki/concepts/, build summaries.
 * Pages that fail to parse (no frontmatter, etc.) are skipped
 * silently — they can't participate in dedup anyway.
 */
export async function loadAllEntitySummaries(
  projectPath: string,
  signal?: AbortSignal,
): Promise<EntitySummary[]> {
  const pp = normalizePath(projectPath)
  const tree = await listDirectory(pp)
  const out: EntitySummary[] = []
  for (const prefix of ["wiki/entities", "wiki/concepts"]) {
    for (const node of walkMd(tree, pp, prefix)) {
      if (signal?.aborted) throw new Error("Duplicate scan cancelled")
      try {
        const content = await readFile(node.path)
        const rel = getRelativePath(node.path, pp)
        const summary = extractEntitySummary(rel, content)
        if (summary) out.push(summary)
      } catch {
        // best-effort — skip unreadable pages
      }
    }
  }
  return out
}

/** Read every .md under wiki/ as { path, content }. The path is
 *  the wiki-relative form callers downstream use. */
export async function loadAllWikiPages(
  projectPath: string,
): Promise<{ path: string; content: string }[]> {
  const pp = normalizePath(projectPath)
  const tree = await listDirectory(pp)
  const out: { path: string; content: string }[] = []
  for (const node of walkMd(tree, pp, "wiki")) {
    // A merge cannot safely ignore an unreadable page or its references.
    const content = await readFile(node.path)
    out.push({ path: getRelativePath(node.path, pp), content })
  }
  return out
}

/**
 * Stage 1 + 2 from the user's perspective: scan the project for
 * duplicate-candidate groups. Reads notDuplicates whitelist from
 * disk so previously-confirmed false-positives don't reappear.
 */
export async function runDuplicateDetection(
  projectPath: string,
  llmConfig: LlmConfig,
  options: { signal?: AbortSignal } = {},
): Promise<DuplicateGroup[]> {
  const summaries = await loadAllEntitySummaries(projectPath, options.signal)
  if (summaries.length < 2) return []
  const notDup = await loadNotDuplicates(projectPath)
  const llm = buildDedupLlmCall(llmConfig, DEDUP_DETECTION_MAX_TOKENS)
  const embeddingConfig = await loadEmbeddingConfig()
  const detectorOptions = { signal: options.signal, notDuplicates: notDup, maxContextSize: llmConfig.maxContextSize }
  const batchSize = Math.min(DEDUP_DETECTOR_BATCH_SUMMARIES,
    Math.max(2, Math.floor((llmConfig.maxContextSize || 128000) / 256)))

  const embeddingEndpoint =
    typeof embeddingConfig?.endpoint === "string" ? embeddingConfig.endpoint.trim() : ""
  if (embeddingConfig?.enabled && embeddingEndpoint) {
    let batches: EntitySummary[][] | undefined
    try {
      batches = await embeddingBatches(summaries, embeddingConfig, options.signal, notDup, batchSize)
    } catch (err) {
      if (isAbortError(err) || options.signal?.aborted) throw err
      // Avoid an unexpected full scan when a large prefilter fails.
      if (summaries.length > DEDUP_EMPTY_PREFILTER_FULL_SCAN_LIMIT) throw err
      console.warn("[dedup] embedding prefilter failed; falling back to bounded scan:", err)
    }
    // Detector errors must never trigger a second, potentially much larger scan.
    if (batches) {
      const groups: DuplicateGroup[] = []
      for (const batch of batches) {
        if (options.signal?.aborted) throw new Error("Duplicate scan cancelled")
        groups.push(...await detectDuplicateGroups(batch, llm, detectorOptions))
      }
      return uniqueDuplicateGroups(groups)
    }
  }

  return detectDuplicateGroupsInBoundedBatches(summaries, llm, detectorOptions, batchSize)
}

async function detectDuplicateGroupsInBoundedBatches(
  summaries: EntitySummary[],
  llm: DedupLlmCall,
  options: { signal?: AbortSignal; notDuplicates?: string[][]; maxContextSize?: number },
  batchSize: number,
): Promise<DuplicateGroup[]> {
  if (summaries.length <= batchSize) {
    return detectDuplicateGroups(summaries, llm, options)
  }

  // Keep likely aliases adjacent while bounding every LLM request. A small
  // overlap prevents a duplicate pair at a batch boundary from being split.
  const ordered = [...summaries].sort((left, right) =>
    `${left.title}\u0000${left.slug}`.localeCompare(`${right.title}\u0000${right.slug}`),
  )
  const stride = batchSize - Math.min(DEDUP_FALLBACK_BATCH_OVERLAP, Math.floor(batchSize / 2))
  const groups: DuplicateGroup[] = []
  for (let start = 0; start < ordered.length; start += stride) {
    if (options.signal?.aborted) throw new Error("Duplicate scan cancelled")
    const batch = ordered.slice(start, start + batchSize)
    if (batch.length < 2) break
    groups.push(...await detectDuplicateGroups(batch, llm, options))
    if (start + batch.length === ordered.length) break
  }
  return uniqueDuplicateGroups(groups)
}

async function embeddingBatches(
  summaries: EntitySummary[],
  embeddingConfig: EmbeddingConfig,
  signal: AbortSignal | undefined,
  notDuplicates: string[][],
  batchSize: number,
): Promise<EntitySummary[][] | undefined> {
  const pages = summaries.map(summaryToEmbeddingPage)
  // Keep the quadratic similarity pass local to a window. Sort only when
  // windowing, and overlap nearby titles so boundary aliases stay together.
  if (pages.length > DEDUP_PREFILTER_MAX_PAGES) {
    pages.sort((a, b) => a.title.localeCompare(b.title))
  }
  const pairs: CandidatePair[] = []
  const stride = DEDUP_PREFILTER_MAX_PAGES - DEDUP_FALLBACK_BATCH_OVERLAP
  for (let start = 0; start < pages.length; start += stride) {
    if (signal?.aborted) throw new Error("Duplicate scan cancelled")
    const window = pages.slice(start, start + DEDUP_PREFILTER_MAX_PAGES)
    const candidates = await candidatePairs(window, embeddingConfig, {
      topK: DEDUP_PREFILTER_TOP_K, threshold: DEDUP_PREFILTER_THRESHOLD,
      maxPages: DEDUP_PREFILTER_MAX_PAGES, signal,
    })
    for (const pair of candidates) pairs.push(pair)
    if (start + window.length === pages.length) break
  }
  if (!pairs.length) return summaries.length <= DEDUP_EMPTY_PREFILTER_FULL_SCAN_LIMIT ? undefined : []

  const summaryByPath = new Map(summaries.map(s => [s.path, s]))
  const filtered = filterWhitelistedPairs(pairs, summaryByPath, notDuplicates)
  if (!filtered.length) return []
  const clusters = clusterByPairs(summaries.map(s => s.path), filtered)
  return batchCandidateClusters(clusters, summaryByPath, filtered, batchSize)
}

function summaryToEmbeddingPage(summary: EntitySummary): DedupEmbeddingPage {
  return {
    id: summary.path,
    title: summary.title,
    body: summary.description ?? "",
    tags: summary.tags,
  }
}

function batchCandidateClusters(
  clusters: string[][],
  summaryByPath: Map<string, EntitySummary>,
  pairs: CandidatePair[],
  batchSize: number,
): EntitySummary[][] {
  const batches: EntitySummary[][] = []
  let current: EntitySummary[] = []

  const oversized = new Set<string>()
  for (const cluster of clusters) {
    if (cluster.length > batchSize) {
      for (const id of cluster) oversized.add(id)
      continue
    }
    const summaries = cluster
      .map((pageId) => summaryByPath.get(pageId))
      .filter((summary): summary is EntitySummary => !!summary)
    if (summaries.length < 2) continue

    if (
      current.length > 0
      && current.length + summaries.length > batchSize
    ) {
      batches.push(current)
      current = []
    }

    current.push(...summaries)

    if (current.length >= batchSize) {
      batches.push(current)
      current = []
    }
  }

  if (current.length > 0) batches.push(current)
  // Splitting the node list would lose edges crossing a batch boundary.
  // Instead pack both ends of each candidate pair into the same request.
  const batch = new Set<EntitySummary>()
  for (const [a, b] of pairs) {
    if (!oversized.has(a)) continue
    const left = summaryByPath.get(a)
    const right = summaryByPath.get(b)
    if (!left || !right || left === right) continue
    const extra = Number(!batch.has(left)) + Number(!batch.has(right))
    if (batch.size + extra > batchSize) {
      batches.push([...batch])
      batch.clear()
    }
    batch.add(left).add(right)
  }
  if (batch.size) batches.push([...batch])
  return batches
}

function uniqueDuplicateGroups(groups: DuplicateGroup[]): DuplicateGroup[] {
  const seen = new Set<string>()
  const out: DuplicateGroup[] = []
  for (const group of groups) {
    const key = group.slugs.map((slug) => slug.toLowerCase()).sort().join("\t")
    if (seen.has(key)) continue
    seen.add(key)
    out.push(group)
  }
  return out
}

function filterWhitelistedPairs(
  pairs: CandidatePair[],
  summaryByPath: Map<string, EntitySummary>,
  notDuplicates: string[][],
): CandidatePair[] {
  if (notDuplicates.length === 0) return pairs
  const notDupSet = new Set(notDuplicates.map(normalizeSlugGroupKey))
  return pairs.filter(([a, b]) => {
    const left = summaryByPath.get(a)?.slug
    const right = summaryByPath.get(b)?.slug
    if (!left || !right) return true
    return !notDupSet.has(normalizeSlugGroupKey([left, right]))
  })
}

function normalizeSlugGroupKey(slugs: readonly string[]): string {
  return slugs.map((slug) => slug.toLowerCase()).sort().join("\t")
}

function isAbortError(err: unknown): boolean {
  return err instanceof DuplicatePrefilterCancelledError
    || (err instanceof Error && err.name === "AbortError")
}

/**
 * Stage 3 + persistence: execute one user-confirmed merge.
 *
 * Steps:
 *   1. Load each group page's full content + every other wiki page
 *   2. Run mergeDuplicateGroup (LLM body merge + frontmatter
 *      union + cross-reference rewrites)
 *   3. Snapshot every touched file to .llm-wiki/page-history/
 *      dedup-<timestamp>/
 *   4. Write canonical content
 *   5. Apply cross-reference rewrites
 *   6. Delete merged-away files
 */
export async function executeMerge(
  projectPath: string,
  group: DuplicateGroup,
  canonicalSlug: string,
  llmConfig: LlmConfig,
  options: { signal?: AbortSignal } = {},
): Promise<MergeResult> {
  const pp = normalizePath(projectPath)

  // 1. Resolve each group slug to its actual on-disk path + content
  const allPages = await loadAllWikiPages(pp)
  const pathBySlug = new Map<string, string>()
  for (const p of allPages) {
    const base = p.path.split("/").pop() ?? ""
    if (base.endsWith(".md")) {
      const slug = base.slice(0, -3)
      if (pathBySlug.has(slug) && group.slugs.includes(slug)) {
        throw new MergeConflictError(`Ambiguous page name "${slug}" — rename one of the matching pages before merging`)
      }
      pathBySlug.set(slug, p.path)
    }
  }
  const groupPages: { slug: string; path: string; content: string }[] = []
  for (const slug of group.slugs) {
    const relPath = pathBySlug.get(slug)
    if (!relPath || !/^wiki\/(entities|concepts)\//.test(relPath)) {
      throw new Error(
        `Slug "${slug}" not found on disk — was the page deleted between detection and merge?`,
      )
    }
    const page = allPages.find((p) => p.path === relPath)
    if (!page) {
      throw new Error(`Internal: page lookup miss for ${relPath}`)
    }
    groupPages.push({ slug, path: relPath, content: page.content })
  }

  const groupPaths = new Set(groupPages.map((p) => p.path))
  const otherPages = allPages.filter((p) => !groupPaths.has(p.path))

  // Merge rewrites a COMPLETE page that gets written to disk, so it gets
  // the generous merge budget — never the small detection cap, which
  // would truncate the canonical content.
  const llm = buildDedupLlmCall(llmConfig, DEDUP_MERGE_MAX_TOKENS)
  const result = await mergeDuplicateGroup(
    {
      group: groupPages,
      canonicalSlug,
      otherWikiPages: otherPages,
    },
    llm,
    { signal: options.signal },
  )

  const originals = new Map(result.backup.map(b => [b.path, b.content]))
  async function checkOriginal(path: string) {
    if (options.signal?.aborted) throw new MergeConflictError("Duplicate merge cancelled")
    if (await readFile(`${pp}/${path}`) !== originals.get(path)) {
      throw new MergeConflictError(`Page changed during merge: ${path}`)
    }
  }
  for (const path of originals.keys()) await checkOriginal(path)

  // 2. Snapshot backup before any writes. If a write fails partway
  //    through, the user has the pre-merge state intact in
  //    .llm-wiki/page-history/.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const backupDir = `${pp}/.llm-wiki/page-history/dedup-${stamp}`
  for (const b of result.backup) {
    await writeFile(`${backupDir}/${b.path}`, b.content)
  }

  // Recheck immediately before each mutation. A partial commit requires
  // manual review, never another automatic LLM merge on the changed files.
  try {
    await checkOriginal(result.canonicalPath)
    await writeFileAtomic(`${pp}/${result.canonicalPath}`, result.canonicalContent)
    for (const r of result.rewrites) {
      await checkOriginal(r.path)
      await writeFileAtomic(`${pp}/${r.path}`, r.newContent)
    }
    for (const dead of result.pagesToDelete) {
      await checkOriginal(dead)
      await deleteFile(`${pp}/${dead}`)
    }
  } catch (error) {
    throw new MergeConflictError(`Merge stopped. Check backup ${backupDir}. ${String(error)}`)
  }

  return result
}
