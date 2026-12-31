/**
 * Discover every `![](path)` reference in markdown content.
 * Returns the LITERAL strings (so we can string-replace later)
 * along with the captured path.
 *
 * Scope:
 *   - Standard markdown image syntax: `![alt](url)` — alt is
 *     captured but ignored when deciding whether to caption (we
 *     re-caption even non-empty alt because user-typed alt text
 *     usually says "Figure 3" — useless to retrieval).
 *   - HTML `<img src="...">`: NOT captured by this parser; we
 *     don't generate those, and re-captioning hand-typed HTML
 *     would surprise the user.
 *   - Reference-style images (`![alt][ref]` + `[ref]: url`): NOT
 *     handled — we don't generate them either. Add support if
 *     it matters.
 */
const TRAILING_IMAGE_TITLE_RE = /\s+(?:"[^"]*"|'[^']*')\s*$/

export function rawImageDestination(destination: string): string {
  let value = destination.trim()
  if (value.startsWith("<")) {
    const close = value.indexOf(">")
    if (close < 0) return ""
    value = value.slice(1, close).trim()
  } else {
    value = value.replace(TRAILING_IMAGE_TITLE_RE, "").trim()
  }
  if (!value) return ""
  value = value.replace(/\\([\\() ])/g, "$1")
  return value
}

function normalizeImageDestination(destination: string): string {
  const value = rawImageDestination(destination)
  try {
    // decodeURI resolves normal Markdown URL encoding such as %20 while
    // deliberately preserving encoded path separators such as %2F.
    // A local file may contain a literal # or ?. Decode their escapes
    // before decodeURI, so a literal "%23" encoded as "%2523" stays intact.
    const local = !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)
    return decodeURI(local ? value.replace(/%23/g, "#").replace(/%3f/gi, "?") : value)
  } catch {
    return value
  }
}

export interface ImageRef {
  full: string // the entire `![alt](url)` substring
  alt: string
  url: string
  /** Destination exactly as written between parentheses, including a title. */
  destination: string
  /** 0-based offset of the match in the source markdown — used to
   *  slice the surrounding text for context-aware captioning. */
  index: number
  /** Length of the entire match including `!`, brackets, parens. */
  length: number
}

export function findImageReferences(markdown: string): ImageRef[] {
  const out: ImageRef[] = []
  let cursor = 0
  while (cursor < markdown.length) {
    const start = markdown.indexOf("![", cursor)
    if (start < 0) break
    let altEnd = start + 2
    let escapedAlt = false
    for (; altEnd < markdown.length; altEnd++) {
      const char = markdown[altEnd]
      if (char === "\r" || char === "\n") break
      if (escapedAlt) {
        escapedAlt = false
        continue
      }
      if (char === "\\") {
        escapedAlt = true
        continue
      }
      if (char === "]") break
    }
    if (!markdown.startsWith("](", altEnd)) {
      cursor = Math.max(start + 2, altEnd + 1)
      continue
    }
    const destinationStart = altEnd + 2
    let end = destinationStart
    if (markdown[destinationStart] === "<") {
      let angleEnd = destinationStart + 1
      while (
        angleEnd < markdown.length &&
        markdown[angleEnd] !== ">" &&
        markdown[angleEnd] !== "\r" &&
        markdown[angleEnd] !== "\n"
      ) angleEnd++
      if (markdown[angleEnd] !== ">") {
        cursor = Math.max(destinationStart, angleEnd + 1)
        continue
      }
      end = angleEnd + 1
      while (end < markdown.length && markdown[end] !== ")" && !/[\r\n]/.test(markdown[end])) end++
    } else {
      let depth = 0
      let escaped = false
      for (; end < markdown.length; end++) {
        const char = markdown[end]
        if (char === "\r" || char === "\n") break
        if (escaped) {
          escaped = false
          continue
        }
        if (char === "\\") {
          escaped = true
          continue
        }
        if (char === "(") depth++
        else if (char === ")") {
          if (depth === 0) break
          depth--
        }
      }
    }
    if (markdown[end] !== ")") {
      cursor = Math.max(destinationStart, end + 1)
      continue
    }
    const destination = markdown.slice(destinationStart, end)
    const url = normalizeImageDestination(destination)
    if (!url) {
      cursor = end + 1
      continue
    }
    const full = markdown.slice(start, end + 1)
    out.push({
      full,
      alt: markdown.slice(start + 2, altEnd),
      url,
      destination,
      index: start,
      length: full.length,
    })
    cursor = end + 1
  }
  return out
}

/** Keep readable Unicode while escaping Markdown delimiters and URL syntax. */
export function imagePathForMarkdown(path: string): string {
  return path.replace(/[\s%#?()<>]/gu, char => char === "(" ? "%28" : char === ")" ? "%29" : encodeURIComponent(char))
}
