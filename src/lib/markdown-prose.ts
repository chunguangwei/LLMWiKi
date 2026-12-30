/** Transform prose while preserving fenced, indented and inline code. */
export function mapMarkdownProse(body: string, transform: (text: string) => string, wholeLinesOnly = false): string {
  let fence: { marker: "`" | "~"; length: number } | null = null

  return body.replace(/.*(?:\r?\n|$)/g, (line) => {
    const content = line.replace(/\r?\n$/, "")
    const markerMatch = content.match(/^ {0,3}(`{3,}|~{3,})/)
    if (markerMatch) {
      const marker = markerMatch[1][0] as "`" | "~"
      const length = markerMatch[1].length
      if (!fence) fence = { marker, length }
      else if (
        marker === fence.marker &&
        length >= fence.length &&
        content.slice(markerMatch[0].length).trim() === ""
      ) {
        fence = null
      }
      return line
    }
    if (fence || /^(?: {4}|\t)/.test(content)) return line

    if (wholeLinesOnly) return line.includes('`') ? line : transform(line)
    return replaceOutsideInlineCode(line, transform)
  })
}

function replaceOutsideInlineCode(text: string, transform: (text: string) => string): string {
  let output = ""
  let cursor = 0

  while (cursor < text.length) {
    const opening = text.indexOf("`", cursor)
    if (opening < 0) return output + transform(text.slice(cursor))

    output += transform(text.slice(cursor, opening))
    let runEnd = opening + 1
    while (text[runEnd] === "`") runEnd += 1
    const delimiter = text.slice(opening, runEnd)
    const closing = text.indexOf(delimiter, runEnd)
    if (closing < 0) {
      // An unmatched run is ordinary Markdown text, not an inline code span.
      output += transform(text.slice(opening, runEnd))
      cursor = runEnd
      continue
    }

    output += text.slice(opening, closing + delimiter.length)
    cursor = closing + delimiter.length
  }

  return output
}
