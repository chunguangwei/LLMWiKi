import { readFile, writeFile, fileExists } from "@/commands/fs"
import { normalizePath, isAbsolutePath, getRelativePath } from "@/lib/path-utils"

/**
 * SHA256-based ingest cache.
 * Stores hash of source file content → skips re-ingest if unchanged.
 * Cache file: .llm-wiki/ingest-cache.json
 */

interface CacheEntry {
  hash: string
  timestamp: number
  filesWritten: string[]
}

interface CacheData {
  entries: Record<string, CacheEntry> // keyed by source filename
}

async function sha256(content: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(content)
  const hashBuffer = await crypto.subtle.digest("SHA-256", data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("")
}

function cachePath(projectPath: string): string {
  return `${normalizePath(projectPath)}/.llm-wiki/ingest-cache.json`
}

async function loadCache(projectPath: string): Promise<CacheData> {
  try {
    const raw = await readFile(cachePath(projectPath))
    return JSON.parse(raw) as CacheData
  } catch {
    return { entries: {} }
  }
}

/** Source identities with a recorded successful ingest result. */
export async function listIngestedSourceIdentities(projectPath: string): Promise<string[]> {
  const path = cachePath(projectPath)
  // A new project has no cache yet. Existing but unreadable/malformed state
  // must not enable a batch that treats every source as new.
  if (!await fileExists(path, { strict: true })) return []
  const cache = JSON.parse(await readFile(path)) as CacheData
  if (!cache || typeof cache.entries !== "object" || !cache.entries || Array.isArray(cache.entries) ||
      Object.values(cache.entries).some((entry) =>
        !entry || typeof entry.hash !== "string" || typeof entry.timestamp !== "number" ||
        !Array.isArray(entry.filesWritten) || entry.filesWritten.some((file) => typeof file !== "string")
      )) {
    throw new Error("Invalid ingest cache")
  }
  return Object.keys(cache.entries)
}

async function saveCache(projectPath: string, cache: CacheData): Promise<void> {
  try {
    await writeFile(cachePath(projectPath), JSON.stringify(cache, null, 2))
  } catch {
    // non-critical
  }
}

/**
 * Check if a source file has already been ingested with the same content.
 * Returns the list of previously written files if cached, or null if ingest
 * is needed.
 *
 * IMPORTANT: a cache hit is only returned if every previously-written file
 * still exists on disk. Otherwise we treat the cache as stale and fall
 * through to a full re-ingest. Historically we returned the cached list
 * blindly, which surfaced ghost entries in the activity panel — clicking
 * them gave the preview panel a missing file, and the auto-save path then
 * materialized a `[Binary file: ...]` stub at the now-empty location.
 */
export async function checkIngestCache(
  projectPath: string,
  sourceFileName: string,
  sourceContent: string,
): Promise<string[] | null> {
  return (await inspectIngestCache(projectPath, sourceFileName, sourceContent)).files
}

// An output missing on disk invalidates a cache hit, not the source hash.
// In that case rebuild missing pages without regenerating surviving copies.
export async function inspectIngestCache(
  projectPath: string,
  sourceFileName: string,
  sourceContent: string,
): Promise<{ files: string[] | null; previousOutputs?: ReadonlySet<string> }> {
  const cache = await loadCache(projectPath)
  const entry = cache?.entries?.[sourceFileName]
  if (!entry || !Array.isArray(entry.filesWritten) || entry.filesWritten.some(path => typeof path !== "string")
      || entry.hash !== await sha256(sourceContent)) {
    return { files: null }
  }
  const pp = normalizePath(projectPath)
  for (const filePath of entry.filesWritten) {
    const fullPath = isAbsolutePath(filePath) ? normalizePath(filePath) : `${pp}/${filePath}`
    if (!await fileExists(fullPath, { strict: true }).catch(() => false)) {
      return { files: null, previousOutputs: new Set(entry.filesWritten.map(path => getRelativePath(path, pp))) }
    }
  }
  return { files: entry.filesWritten }
}

/**
 * Save ingest result to cache after successful ingest.
 */
export async function saveIngestCache(
  projectPath: string,
  sourceFileName: string,
  sourceContent: string,
  filesWritten: string[],
): Promise<void> {
  const cache = await loadCache(projectPath)
  const hash = await sha256(sourceContent)
  const newEntries = { ...cache.entries }
  newEntries[sourceFileName] = {
    hash,
    timestamp: Date.now(),
    filesWritten,
  }
  await saveCache(projectPath, { entries: newEntries })
}

/**
 * Remove a source file entry from cache (e.g., when source is deleted).
 */
export async function removeFromIngestCache(
  projectPath: string,
  sourceFileName: string,
): Promise<void> {
  const cache = await loadCache(projectPath)
  const newEntries = { ...cache.entries }
  delete newEntries[sourceFileName]
  await saveCache(projectPath, { entries: newEntries })
}

/** Move a cache entry when an unchanged source is renamed inside raw/sources. */
export async function moveIngestCacheEntry(
  projectPath: string,
  oldSourceIdentity: string,
  newSourceIdentity: string,
  movedFiles: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  const cache = await loadCache(projectPath)
  const entry = cache.entries[oldSourceIdentity]
  if (!entry || oldSourceIdentity === newSourceIdentity) return
  const migratedEntry: CacheEntry = {
    ...entry,
    filesWritten: entry.filesWritten.map((path) => movedFiles.get(path) ?? path),
  }
  const newEntries = { ...cache.entries, [newSourceIdentity]: migratedEntry }
  delete newEntries[oldSourceIdentity]
  await saveCache(projectPath, { entries: newEntries })
}
