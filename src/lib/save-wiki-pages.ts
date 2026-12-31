import { fileExists, readFile, writeFileAtomic } from "@/commands/fs"
import { cleanAssistantContentForWikiSave, titleFromCleanAssistantContent } from "./chat-save-to-wiki"
import { mapMarkdownProse } from "./markdown-prose"
import { withProjectLock } from "./project-mutex"
import { availableReviewPageFileName, type ReviewPageDraft } from "./review-create-page"

async function readOrInitialize(path: string, heading: string) {
  return await fileExists(path, { strict: true }) ? readFile(path) : heading + "\n"
}

function addIndexEntry(index: string, dir: string, fileName: string, title: string) {
  const heading = "## " + dir.charAt(0).toUpperCase() + dir.slice(1)
  const newline = index.includes("\r\n") ? "\r\n" : "\n"
  const label = title.replace(/[\[\]|\r\n]+/g, " ").trim()
  const entry = `- [[${dir}/${fileName.slice(0, -3)}|${label}]]`
  let inserted = false
  const metadata = index.match(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/)?.[0] ?? ""
  const updated = metadata + mapMarkdownProse(index.slice(metadata.length), line => {
    if (inserted || line.trimEnd() !== heading) return line
    inserted = true
    return line.trimEnd() + newline + entry + newline
  }, true)
  return inserted ? updated : index.trimEnd() + newline + newline + heading + newline + entry + newline
}

export async function saveQueryPage(pp: string, content: string) {
  const body = cleanAssistantContentForWikiSave(content)
  if (!body) throw new Error("No answer to save")
  const title = titleFromCleanAssistantContent(body)
  const [page] = await savePages(pp, [{ title, dir: "queries", pageType: "query" }], body, true)
  return page
}

export function saveReviewPages(pp: string, drafts: ReviewPageDraft[], description: string) {
  return savePages(pp, drafts, description, false)
}

function savePages(pp: string, drafts: ReviewPageDraft[], body: string, query: boolean) {
  return withProjectLock(pp, async () => {
    if (!drafts.length) throw new Error("No pages to create")
    // Read both before writing anything. A failed read must never reset an existing file.
    const indexPath = pp + "/wiki/index.md"
    const logPath = pp + "/wiki/log.md"
    let index = await readOrInitialize(indexPath, "# Wiki Index")
    const log = await readOrInitialize(logPath, "# Wiki Log")
    const created = []
    const now = new Date()
    for (const { title, dir, pageType } of drafts) {
      const root = `${pp}/wiki/${dir}/`
      const { date, fileName } = await availableReviewPageFileName(
        title, name => fileExists(root + name, { strict: true }), now, query,
      )
      const pageContent = [
        "---", `type: ${pageType}`, `title: ${JSON.stringify(title)}`, `created: ${date}`, "tags: []",
        ...(query ? [] : ["related: []"]), "---", "", ...(query ? [body] : [`# ${title}`, "", body, ""]),
      ].join("\n")
      const filePath = root + fileName
      await writeFileAtomic(filePath, pageContent)
      created.push({ fileName, filePath, pageContent, dir, date })
      index = addIndexEntry(index, dir, fileName, title)
    }
    await writeFileAtomic(indexPath, index)
    const names = created.map(page => "`" + page.fileName + "`").join(", ")
    const message = query ? `Saved query page ${names}`
      : `Created ${created.length} page${created.length === 1 ? "" : "s"} from review: ${names}`
    await writeFileAtomic(logPath, log.trimEnd() + `\n- ${created[0].date}: ${message}\n`)
    return created
  })
}
